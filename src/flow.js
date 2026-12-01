import fs from 'node:fs';
import path from 'node:path';
import { createListenSupervisor } from './line.js';
import { runScriptAgent, DEFAULT_GROQ_MODEL, validateGroqModel } from './ai.js';
import { cfg } from './config.js';
import { db } from './db.js';
import { getChat, listChats, logs, midStr, readValue } from './oc.js';
import { ui } from './ui.js';

const MAX_SOURCE_BYTES = 64_000;
const MAX_STEPS_PER_EVENT = 1_000;
const MAX_LOOP_COUNT = 100;
const MAX_ARRAY_LENGTH = 200;
const MAX_WATCHERS = 10;
const MAX_EVENT_QUEUE = 20;
const MAX_AI_CALLS_PER_EVENT = 5;
const MAX_AI_CALLS_PER_MINUTE = 10;
const MAX_SENDS_PER_EVENT = 3;
const MAX_SENDS_PER_MINUTE = 5;
const MIN_SEND_INTERVAL_MS = 3_000;
const FLOW_TOOLS = new Set(['list_chats', 'chat_info', 'recent_messages', 'send_message']);
const BUILTINS = new Set(['openchats', 'count', 'history', 'sleep', 'ai']);
const FLOW_LISTENERS = new WeakMap();
const FLOW_RATE_LIMITS = new WeakMap();
const PRECEDENCE = new Map([
  ['or', 1],
  ['and', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 3],
  ['<=', 3],
  ['>', 3],
  ['>=', 3],
  ['contains', 3],
  ['+', 4],
  ['-', 4],
  ['*', 5],
  ['/', 5],
  ['%', 5],
]);

export class FlowError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FlowError';
  }
}

function location(token) {
  return `${token.line}:${token.column}`;
}

function syntaxError(token, message) {
  throw new FlowError(`行${location(token)}: ${message}`);
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;
  let column = 1;
  const push = (type, value, startLine = line, startColumn = column) =>
    tokens.push({ type, value, line: startLine, column: startColumn });

  while (index < source.length) {
    const character = source[index];
    if (character === ' ' || character === '\t' || character === '\r') {
      index++;
      column++;
      continue;
    }
    if (character === '\n') {
      push('newline', '\n');
      index++;
      line++;
      column = 1;
      continue;
    }
    if (character === '#') {
      while (index < source.length && source[index] !== '\n') {
        index++;
        column++;
      }
      continue;
    }
    if (character === '"') {
      const startLine = line;
      const startColumn = column;
      let raw = '';
      index++;
      column++;
      let closed = false;
      while (index < source.length) {
        const current = source[index++];
        column++;
        if (current === '"') {
          closed = true;
          break;
        }
        if (current === '\n') syntaxError({ line, column }, '文字列の途中で改行できません');
        if (current === '\\') {
          if (index >= source.length) break;
          const escaped = source[index++];
          column++;
          raw += `\\${escaped}`;
        } else {
          raw += current;
        }
      }
      if (!closed) syntaxError({ line: startLine, column: startColumn }, '文字列が閉じられていません');
      let value;
      try {
        value = JSON.parse(`"${raw}"`);
      } catch {
        syntaxError({ line: startLine, column: startColumn }, '文字列のエスケープが不正です');
      }
      push('string', value, startLine, startColumn);
      continue;
    }
    if (/[0-9]/.test(character)) {
      const startLine = line;
      const startColumn = column;
      const match = source.slice(index).match(/^\d+(?:\.\d+)?/);
      const value = Number(match[0]);
      if (!Number.isFinite(value)) syntaxError({ line: startLine, column: startColumn }, '数値が大きすぎます');
      push('number', value, startLine, startColumn);
      index += match[0].length;
      column += match[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(character)) {
      const startLine = line;
      const startColumn = column;
      const match = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      push('identifier', match[0], startLine, startColumn);
      index += match[0].length;
      column += match[0].length;
      continue;
    }
    const startLine = line;
    const startColumn = column;
    const pair = source.slice(index, index + 2);
    if (['==', '!=', '<=', '>='].includes(pair)) {
      push('operator', pair, startLine, startColumn);
      index += 2;
      column += 2;
      continue;
    }
    if ('{}()[],;:.=<>+-*/%'.includes(character)) {
      push('punctuation', character, startLine, startColumn);
      index++;
      column++;
      continue;
    }
    syntaxError({ line, column }, `使用できない文字です: ${character}`);
  }
  tokens.push({ type: 'eof', value: '', line, column });
  return tokens;
}

class Parser {
  constructor(source) {
    this.tokens = tokenize(source);
    this.index = 0;
  }

  current() {
    return this.tokens[this.index];
  }

  peek(offset = 1) {
    return this.tokens[this.index + offset] ?? this.tokens.at(-1);
  }

  at(value) {
    return this.current().value === value;
  }

  take() {
    return this.tokens[this.index++];
  }

  expect(value, message = `「${value}」が必要です`) {
    if (!this.at(value)) syntaxError(this.current(), message);
    return this.take();
  }

  expectIdentifier(message = '名前が必要です') {
    if (this.current().type !== 'identifier') syntaxError(this.current(), message);
    return this.take();
  }

  skipNewlines() {
    while (this.current().type === 'newline' || this.at(';')) this.take();
  }

  finishStatement() {
    if (this.current().type === 'newline' || this.at(';') || this.at('}') || this.current().type === 'eof') {
      this.skipNewlines();
      return;
    }
    syntaxError(this.current(), '文の末尾に改行または「;」が必要です');
  }

  parse() {
    const body = [];
    this.skipNewlines();
    while (this.current().type !== 'eof') {
      body.push(this.parseStatement(true));
      this.skipNewlines();
    }
    const watchers = body.filter((statement) => statement.type === 'watch');
    if (watchers.length > MAX_WATCHERS) {
      syntaxError(watchers[MAX_WATCHERS].token, `watchは${MAX_WATCHERS}個までです`);
    }
    return { body, watchers };
  }

  parseStatement(topLevel = false) {
    const token = this.current();
    if (token.type !== 'identifier') syntaxError(token, '文の開始が不正です');
    if (token.value === 'let' || token.value === 'set') {
      this.take();
      const name = this.expectIdentifier('変数名が必要です');
      this.expect('=');
      const value = this.parseExpression();
      this.finishStatement();
      return { type: token.value, name: name.value, value, token };
    }
    if (token.value === 'print') {
      this.take();
      const value = this.parseExpression();
      this.finishStatement();
      return { type: 'print', value, token };
    }
    if (token.value === 'if') {
      this.take();
      const condition = this.parseExpression();
      this.skipNewlines();
      const yes = this.parseBlock();
      this.skipNewlines();
      let no = [];
      if (this.at('else')) {
        this.take();
        this.skipNewlines();
        if (this.at('if')) no = [this.parseStatement(false)];
        else no = this.parseBlock();
      }
      return { type: 'if', condition, yes, no, token };
    }
    if (token.value === 'repeat') {
      this.take();
      const count = this.parseExpression();
      if (this.at('times')) this.take();
      this.skipNewlines();
      const body = this.parseBlock();
      return { type: 'repeat', count, body, token };
    }
    if (token.value === 'while') {
      this.take();
      const condition = this.parseExpression();
      this.expect('limit', 'while条件の後に「limit <回数>」が必要です');
      const limit = this.take();
      if (limit.type !== 'number' || !Number.isInteger(limit.value)) {
        syntaxError(limit, 'whileのlimitは整数で指定してください');
      }
      this.skipNewlines();
      const body = this.parseBlock();
      return { type: 'while', condition, limit: limit.value, body, token };
    }
    if (token.value === 'for') {
      this.take();
      const variable = this.expectIdentifier('forの変数名が必要です');
      if (variable.value === 'iteration') syntaxError(variable, 'iterationはループ番号として予約されています');
      this.expect('in', 'forの変数名の後に「in」が必要です');
      const iterable = this.parseExpression();
      this.skipNewlines();
      const body = this.parseBlock();
      return { type: 'for', variable: variable.value, iterable, body, token };
    }
    if (token.value === 'watch') {
      if (!topLevel) syntaxError(token, 'watchはファイルの最上位でのみ使えます');
      this.take();
      let target;
      if (this.at('all')) {
        this.take();
        target = { type: 'all', token };
      } else {
        target = this.parseExpression();
      }
      this.skipNewlines();
      const body = this.parseBlock();
      return { type: 'watch', target, body, token };
    }
    if (token.value === 'all') syntaxError(token, '「all」はwatch allでのみ使えます');
    if (this.peek().value === '=') {
      const name = this.take();
      this.take();
      const value = this.parseExpression();
      this.finishStatement();
      return { type: 'set', name: name.value, value, token };
    }
    syntaxError(token, `不明な文です: ${token.value}`);
  }

  parseBlock() {
    this.expect('{');
    this.skipNewlines();
    const body = [];
    while (!this.at('}') && this.current().type !== 'eof') {
      body.push(this.parseStatement(false));
      this.skipNewlines();
    }
    this.expect('}', 'ブロックが閉じられていません');
    return body;
  }

  parseExpression(minimumPrecedence = 0) {
    let left = this.parsePrefix();
    left = this.parsePostfix(left);
    while (true) {
      const operator = this.current().value;
      const precedence = PRECEDENCE.get(operator);
      if (precedence === undefined || precedence < minimumPrecedence) break;
      const token = this.take();
      const right = this.parseExpression(precedence + 1);
      left = { type: 'binary', operator, left, right, token };
    }
    return left;
  }

  parsePrefix() {
    const token = this.take();
    if (token.type === 'string' || token.type === 'number') {
      return { type: 'literal', value: token.value, token };
    }
    if (token.type === 'identifier') {
      if (token.value === 'true' || token.value === 'false' || token.value === 'null') {
        return {
          type: 'literal',
          value: token.value === 'null' ? null : token.value === 'true',
          token,
        };
      }
      if (token.value === 'not') return { type: 'unary', operator: 'not', value: this.parseExpression(6), token };
      return { type: 'variable', name: token.value, token };
    }
    if (token.value === '-') return { type: 'unary', operator: '-', value: this.parseExpression(6), token };
    if (token.value === '(') {
      const expression = this.parseExpression();
      this.expect(')');
      return expression;
    }
    if (token.value === '[') {
      const values = [];
      this.skipNewlines();
      while (!this.at(']') && this.current().type !== 'eof') {
        values.push(this.parseExpression());
        this.skipNewlines();
        if (!this.at(',')) break;
        this.take();
        this.skipNewlines();
      }
      this.expect(']', '配列が閉じられていません');
      return { type: 'array', values, token };
    }
    if (token.value === '{') {
      const entries = [];
      this.skipNewlines();
      while (!this.at('}') && this.current().type !== 'eof') {
        const keyToken = this.take();
        if (keyToken.type !== 'identifier' && keyToken.type !== 'string') {
          syntaxError(keyToken, 'オブジェクトのキーは名前または文字列で指定してください');
        }
        if (['__proto__', 'prototype', 'constructor'].includes(keyToken.value)) {
          syntaxError(keyToken, 'このオブジェクトキーは使用できません');
        }
        this.expect(':');
        entries.push({ key: keyToken.value, value: this.parseExpression(), token: keyToken });
        this.skipNewlines();
        if (!this.at(',')) break;
        this.take();
        this.skipNewlines();
      }
      this.expect('}', 'オブジェクトが閉じられていません');
      return { type: 'object', entries, token };
    }
    syntaxError(token, '値または式が必要です');
  }

  parsePostfix(expression) {
    let result = expression;
    while (true) {
      if (this.at('(')) {
        if (result.type !== 'variable') syntaxError(this.current(), '関数名は組み込み関数で指定してください');
        const token = this.take();
        const args = [];
        this.skipNewlines();
        while (!this.at(')') && this.current().type !== 'eof') {
          args.push(this.parseExpression());
          this.skipNewlines();
          if (!this.at(',')) break;
          this.take();
          this.skipNewlines();
        }
        this.expect(')', '関数の引数が閉じられていません');
        result = { type: 'call', name: result.name, args, token };
      } else if (this.at('.')) {
        const token = this.take();
        const property = this.expectIdentifier('プロパティ名が必要です');
        result = { type: 'member', object: result, property: property.value, token };
      } else if (this.at('[')) {
        const token = this.take();
        const index = this.parseExpression();
        this.expect(']', '配列の添字が閉じられていません');
        result = { type: 'index', object: result, index, token };
      } else {
        return result;
      }
    }
  }
}

export function parseFlow(source) {
  if (typeof source !== 'string' || !source.trim()) throw new FlowError('スクリプトが空です');
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) {
    throw new FlowError(`スクリプトは${MAX_SOURCE_BYTES} bytes以内にしてください`);
  }
  const program = new Parser(source).parse();
  validateBuiltinCalls(program.body);
  return program;
}

function validateBuiltinCalls(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach(validateBuiltinCalls);
    return;
  }
  if (value.type === 'call') {
    if (!BUILTINS.has(value.name)) {
      throw new FlowError(`行${location(value.token)}: 使用できない組み込み関数です: ${value.name}`);
    }
    if (value.name === 'ai') {
      if (value.args.length < 1 || value.args.length > 3) {
        throw new FlowError(`行${location(value.token)}: ai()は1〜3個の引数で指定してください`);
      }
      if (value.args[2]) {
        const tools = value.args[2];
        if (tools.type !== 'array' ||
            tools.values.some((tool) => tool.type !== 'literal' || typeof tool.value !== 'string')) {
          throw new FlowError(`行${location(value.token)}: ai()のtoolsは文字列リテラルの配列で指定してください`);
        }
        getAllowedTools(tools.values.map((tool) => tool.value), value.token);
      }
    }
  }
  Object.values(value).forEach(validateBuiltinCalls);
}

class Scope {
  constructor(parent = null) {
    this.parent = parent;
    this.values = new Map();
  }

  declare(name, value, token) {
    if (this.values.has(name)) throw new FlowError(`行${location(token)}: 変数「${name}」は既に定義されています`);
    this.values.set(name, value);
  }

  get(name, token) {
    if (this.values.has(name)) return this.values.get(name);
    if (this.parent) return this.parent.get(name, token);
    throw new FlowError(`行${location(token)}: 変数「${name}」が定義されていません`);
  }

  set(name, value, token) {
    if (this.values.has(name)) {
      this.values.set(name, value);
      return;
    }
    if (this.parent) {
      this.parent.set(name, value, token);
      return;
    }
    throw new FlowError(`行${location(token)}: 変数「${name}」が定義されていません`);
  }
}

function ensureSafeProperty(object, property, token) {
  if (['__proto__', 'prototype', 'constructor'].includes(property)) {
    throw new FlowError(`行${location(token)}: このプロパティにはアクセスできません`);
  }
  if (!object || typeof object !== 'object' || !Object.hasOwn(object, property)) {
    throw new FlowError(`行${location(token)}: プロパティ「${property}」がありません`);
  }
  return object[property];
}

function stringify(value) {
  if (typeof value === 'string') return value;
  const result = JSON.stringify(value);
  return (result ?? String(value)).slice(0, 10_000);
}

function ensureNumber(value, token, label = '数値') {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FlowError(`行${location(token)}: ${label}が数値ではありません`);
  }
  return value;
}

function finiteResult(value, token) {
  return ensureNumber(value, token, '計算結果');
}

function ensureChatId(value, token) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && typeof value.mid === 'string' && value.mid) return value.mid;
  throw new FlowError(`行${location(token)}: チャット名、MID、またはチャット情報が必要です`);
}

function getAllowedTools(value, token) {
  if (!Array.isArray(value) || value.length > FLOW_TOOLS.size ||
      value.some((tool) => typeof tool !== 'string' || !FLOW_TOOLS.has(tool)) ||
      new Set(value).size !== value.length) {
    throw new FlowError(
      `行${location(token)}: toolsには重複のない許可済みツール名だけを配列で指定してください (${[...FLOW_TOOLS].join(', ')})`,
    );
  }
  return value;
}

function shouldRun(value) {
  return value !== false && value !== null && value !== undefined && value !== 0 && value !== '';
}

async function evaluate(expression, scope, state, eventContext) {
  if (expression.type === 'literal') return expression.value;
  if (expression.type === 'variable') return scope.get(expression.name, expression.token);
  if (expression.type === 'array') {
    const values = [];
    for (const item of expression.values) values.push(await evaluate(item, scope, state, eventContext));
    if (values.length > MAX_ARRAY_LENGTH) throw new FlowError(`行${location(expression.token)}: 配列の上限を超えました`);
    return values;
  }
  if (expression.type === 'object') {
    const value = Object.create(null);
    for (const entry of expression.entries) {
      if (Object.hasOwn(value, entry.key)) {
        throw new FlowError(`行${location(entry.token)}: オブジェクトキーが重複しています: ${entry.key}`);
      }
      value[entry.key] = await evaluate(entry.value, scope, state, eventContext);
    }
    return value;
  }
  if (expression.type === 'member') {
    const object = await evaluate(expression.object, scope, state, eventContext);
    return ensureSafeProperty(object, expression.property, expression.token);
  }
  if (expression.type === 'index') {
    const object = await evaluate(expression.object, scope, state, eventContext);
    const index = await evaluate(expression.index, scope, state, eventContext);
    if (!Array.isArray(object) || !Number.isInteger(index) || index < 0 || index >= object.length) {
      throw new FlowError(`行${location(expression.token)}: 配列の添字が範囲外です`);
    }
    return object[index];
  }
  if (expression.type === 'unary') {
    const value = await evaluate(expression.value, scope, state, eventContext);
    return expression.operator === 'not' ? !shouldRun(value) : -ensureNumber(value, expression.token);
  }
  if (expression.type === 'binary') {
    const left = await evaluate(expression.left, scope, state, eventContext);
    if (expression.operator === 'and') return shouldRun(left) && shouldRun(await evaluate(expression.right, scope, state, eventContext));
    if (expression.operator === 'or') return shouldRun(left) || shouldRun(await evaluate(expression.right, scope, state, eventContext));
    const right = await evaluate(expression.right, scope, state, eventContext);
    switch (expression.operator) {
      case '==': return left === right;
      case '!=': return left !== right;
      case '<': return ensureNumber(left, expression.token) < ensureNumber(right, expression.token);
      case '<=': return ensureNumber(left, expression.token) <= ensureNumber(right, expression.token);
      case '>': return ensureNumber(left, expression.token) > ensureNumber(right, expression.token);
      case '>=': return ensureNumber(left, expression.token) >= ensureNumber(right, expression.token);
      case 'contains':
        if (typeof left === 'string' && typeof right === 'string') return left.includes(right);
        if (Array.isArray(left)) return left.includes(right);
        throw new FlowError(`行${location(expression.token)}: containsの左辺は文字列または配列にしてください`);
      case '+':
        if (typeof left === 'string' && typeof right === 'string') return left + right;
        return finiteResult(ensureNumber(left, expression.token) + ensureNumber(right, expression.token), expression.token);
      case '-': return finiteResult(ensureNumber(left, expression.token) - ensureNumber(right, expression.token), expression.token);
      case '*': return finiteResult(ensureNumber(left, expression.token) * ensureNumber(right, expression.token), expression.token);
      case '/':
        if (right === 0) throw new FlowError(`行${location(expression.token)}: 0では割れません`);
        return finiteResult(ensureNumber(left, expression.token) / ensureNumber(right, expression.token), expression.token);
      case '%':
        if (right === 0) throw new FlowError(`行${location(expression.token)}: 0では割れません`);
        return finiteResult(ensureNumber(left, expression.token) % ensureNumber(right, expression.token), expression.token);
      default: throw new FlowError(`行${location(expression.token)}: 未対応の演算子です`);
    }
  }
  if (expression.type === 'call') {
    if (expression.name === 'ai' && expression.args.length === 3 &&
        (expression.args[2].type !== 'array' ||
          expression.args[2].values.some((item) => item.type !== 'literal' || typeof item.value !== 'string'))) {
      throw new FlowError(`行${location(expression.token)}: ai()のtoolsは文字列リテラルの配列で指定してください`);
    }
    const args = [];
    for (const argument of expression.args) args.push(await evaluate(argument, scope, state, eventContext));
    return callBuiltin(expression.name, args, expression.token, state, eventContext);
  }
  throw new FlowError(`行${location(expression.token)}: 不明な式です`);
}

async function callBuiltin(name, args, token, state, eventContext) {
  if (name === 'openchats') {
    if (args.length) throw new FlowError(`行${location(token)}: openchats()に引数は不要です`);
    const chats = (await state.listChats(state.client)).map(({ name: chatName, mid }) => ({ name: chatName, mid }));
    state.allChatLists.add(chats);
    return chats;
  }
  if (name === 'count') {
    if (args.length !== 1 || typeof args[0] !== 'string' && !Array.isArray(args[0])) {
      throw new FlowError(`行${location(token)}: countには文字列または配列を1つ指定してください`);
    }
    return args[0].length;
  }
  if (name === 'history') {
    if (args.length !== 2) throw new FlowError(`行${location(token)}: history(chat, 件数)の形式で指定してください`);
    const id = ensureChatId(args[0], token);
    const count = ensureNumber(args[1], token, '履歴件数');
    if (!Number.isInteger(count) || count < 1 || count > 30) {
      throw new FlowError(`行${location(token)}: historyの件数は1〜30にしてください`);
    }
    const chat = await state.getChat(state.client, id);
    return state.getLogs(chat.mid, count).map(({ ts, from, text }) => ({ ts, from, text }));
  }
  if (name === 'sleep') {
    if (args.length !== 1) throw new FlowError(`行${location(token)}: sleep(ミリ秒)の形式で指定してください`);
    const milliseconds = ensureNumber(args[0], token, '待機時間');
    if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 60_000) {
      throw new FlowError(`行${location(token)}: sleepは0〜60000msの整数にしてください`);
    }
    await new Promise((resolve, reject) => {
      const signal = eventContext.signal;
      if (signal?.aborted) {
        reject(new Error('flowスクリプトが停止されました'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, milliseconds);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('flowスクリプトが停止されました'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    return null;
  }
  if (name === 'ai') {
    if (args.length < 1 || args.length > 3 || typeof args[0] !== 'string' || !args[0].trim()) {
      throw new FlowError(`行${location(token)}: ai("指示", コンテキスト, ["tool"])の形式で指定してください`);
    }
    if (eventContext.aiCalls >= MAX_AI_CALLS_PER_EVENT) {
      throw new FlowError(`行${location(token)}: 1回のイベントでのAI呼び出し上限（${MAX_AI_CALLS_PER_EVENT}回）です`);
    }
    const now = Date.now();
    state.rateLimits.aiCallTimes = state.rateLimits.aiCallTimes.filter((timestamp) => now - timestamp < 60_000);
    if (state.rateLimits.aiCallTimes.length >= MAX_AI_CALLS_PER_MINUTE) {
      throw new FlowError(`行${location(token)}: 1分間のAI呼び出し上限（${MAX_AI_CALLS_PER_MINUTE}回）です`);
    }
    const tools = args.length >= 3 ? getAllowedTools(args[2], token) : [];
    if (tools.length && eventContext.allowedChatMids.length === 0) {
      throw new FlowError(`行${location(token)}: AIツールはwatchで対象チャットを指定した場合だけ使えます`);
    }
    eventContext.aiCalls++;
    state.rateLimits.aiCallTimes.push(now);
    const result = await state.callAI(state.client, args[0], args.length >= 2 ? args[1] : null, {
      model: state.model,
      tools,
      allowedChatMids: eventContext.allowedChatMids,
      sendBudget: eventContext.sendBudget,
      signal: eventContext.signal,
    });
    return result;
  }
  throw new FlowError(`行${location(token)}: 使用できない組み込み関数です: ${name}`);
}

async function executeStatements(statements, scope, state, eventContext) {
  for (const statement of statements) {
    if (eventContext.signal?.aborted) return;
    if (++eventContext.steps > MAX_STEPS_PER_EVENT) {
      throw new FlowError(`行${location(statement.token)}: 実行ステップ上限（${MAX_STEPS_PER_EVENT}）です`);
    }
    try {
      if (statement.type === 'watch') continue;
      if (statement.type === 'let') {
        scope.declare(statement.name, await evaluate(statement.value, scope, state, eventContext), statement.token);
      } else if (statement.type === 'set') {
        scope.set(statement.name, await evaluate(statement.value, scope, state, eventContext), statement.token);
      } else if (statement.type === 'print') {
        state.output(stringify(await evaluate(statement.value, scope, state, eventContext)));
      } else if (statement.type === 'if') {
        const selected = shouldRun(await evaluate(statement.condition, scope, state, eventContext))
          ? statement.yes
          : statement.no;
        await executeStatements(selected, new Scope(scope), state, eventContext);
      } else if (statement.type === 'repeat') {
        const count = ensureNumber(await evaluate(statement.count, scope, state, eventContext), statement.token, '繰り返し回数');
        if (!Number.isInteger(count) || count < 0 || count > MAX_LOOP_COUNT) {
          throw new FlowError(`繰り返し回数は0〜${MAX_LOOP_COUNT}にしてください`);
        }
        for (let index = 0; index < count; index++) {
          const iterationScope = new Scope(scope);
          iterationScope.declare('iteration', index, statement.token);
          await executeStatements(statement.body, new Scope(iterationScope), state, eventContext);
        }
      } else if (statement.type === 'while') {
        if (statement.limit < 1 || statement.limit > MAX_LOOP_COUNT) {
          throw new FlowError(`whileのlimitは1〜${MAX_LOOP_COUNT}にしてください`);
        }
        let iterations = 0;
        while (shouldRun(await evaluate(statement.condition, scope, state, eventContext))) {
          if (iterations >= statement.limit) {
            throw new FlowError(`whileがlimit ${statement.limit}回以内に終了しませんでした`);
          }
          const iterationScope = new Scope(scope);
          iterationScope.declare('iteration', iterations, statement.token);
          await executeStatements(statement.body, new Scope(iterationScope), state, eventContext);
          iterations++;
        }
      } else if (statement.type === 'for') {
        const values = await evaluate(statement.iterable, scope, state, eventContext);
        if (!Array.isArray(values)) throw new FlowError('forの対象は配列にしてください');
        if (values.length > MAX_ARRAY_LENGTH) throw new FlowError(`forの配列上限は${MAX_ARRAY_LENGTH}件です`);
        for (let index = 0; index < values.length; index++) {
          const iterationScope = new Scope(scope);
          iterationScope.declare(statement.variable, values[index], statement.token);
          iterationScope.declare('iteration', index, statement.token);
          await executeStatements(statement.body, new Scope(iterationScope), state, eventContext);
        }
      }
    } catch (error) {
      if (error instanceof FlowError && error.message.startsWith(`行${location(statement.token)}:`)) throw error;
      throw new FlowError(`行${location(statement.token)}: ${error?.message ?? String(error)}`);
    }
  }
}

function collectFeatures(statements) {
  const found = { hasAI: false, hasToolSending: false };
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.type === 'call' && value.name === 'ai') {
      found.hasAI = true;
      const tools = value.args[2];
      if (tools?.type === 'array' && tools.values.some((item) => item.type === 'literal' && item.value === 'send_message')) {
        found.hasToolSending = true;
      }
    }
    if (Array.isArray(value)) value.forEach(visit);
    else Object.values(value).forEach(visit);
  }
  visit(statements);
  return found;
}

async function resolveWatchTargets(target, scope, state) {
  if (target.type === 'all') {
    const chats = await state.listChats(state.client);
    if (!chats.length) throw new FlowError('参加中のOpenChatがありません');
    state.warn(`watch all: 参加中の全${chats.length}チャットを監視します`);
    const expected = `FLOW ALL ${chats.length}`;
    if (!await state.confirmText(`全チャット監視を開始する場合は入力: ${expected}`, expected)) {
      throw new FlowError('全チャット監視はキャンセルされました');
    }
    return chats;
  }
  const value = await evaluate(target, scope, state, {
    steps: 0,
    aiCalls: 0,
    allowedChatMids: [],
    sendBudget: null,
  });
  const items = Array.isArray(value) ? value : [value];
  if (!items.length || items.length > MAX_ARRAY_LENGTH) throw new FlowError('watch対象の件数が不正です');
  const chats = [];
  const seen = new Set();
  for (const item of items) {
    const id = ensureChatId(item, target.token);
    const chat = await state.getChat(state.client, id);
    if (!seen.has(chat.mid)) {
      seen.add(chat.mid);
      chats.push({ name: chat.name, mid: chat.mid });
    }
  }
  if (Array.isArray(value) && state.allChatLists.has(value)) {
    throw new FlowError('全チャット監視には、対象を明示して「watch all」を使ってください');
  }
  if (Array.isArray(value) && chats.length > 1) {
    const joined = await state.listChats(state.client);
    if (chats.length === joined.length && joined.every((chat) => seen.has(chat.mid))) {
      throw new FlowError('全チャット監視には「watch all」を使ってください');
    }
  }
  return chats;
}

function makeSendBudget(state) {
  return {
    remaining: MAX_SENDS_PER_EVENT,
    consume() {
      const now = Date.now();
      state.rateLimits.sendTimes = state.rateLimits.sendTimes.filter((timestamp) => now - timestamp < 60_000);
      if (this.remaining < 1) throw new Error(`1回のイベントでのAI送信上限（${MAX_SENDS_PER_EVENT}件）です`);
      if (state.rateLimits.sendTimes.length >= MAX_SENDS_PER_MINUTE) {
        throw new Error(`1分間のAI送信上限（${MAX_SENDS_PER_MINUTE}件）です`);
      }
      if (state.rateLimits.sendTimes.length && now - state.rateLimits.sendTimes.at(-1) < MIN_SEND_INTERVAL_MS) {
        throw new Error(`AI送信は${MIN_SEND_INTERVAL_MS}ms以上の間隔が必要です`);
      }
      this.remaining--;
      state.rateLimits.sendTimes.push(now);
    },
  };
}

function makeMessageRecord(message, chat) {
  return {
    text: String(readValue(message, 'text') ?? ''),
    chat: { name: chat.name, mid: chat.mid },
    from: midStr(readValue(message, 'from')),
    timestamp: Date.now(),
  };
}

export async function runFlow(client, source, {
  filename = '<memory>',
  model = DEFAULT_GROQ_MODEL,
  callAI = runScriptAgent,
  confirmText = ui.confirmText,
  output = ui.out,
  warn = ui.warn,
  listChatsFn = listChats,
  getChatFn = getChat,
  getLogs = logs,
  supervisorFactory = createListenSupervisor,
} = {}) {
  const program = parseFlow(source);
  model = validateGroqModel(model);
  const features = collectFeatures(program.body);
  if (features.hasAI && callAI === runScriptAgent && !cfg.getKey('groq')) {
    throw new FlowError('Groq APIキーが未設定です。linecli groq-key で設定してください');
  }
  let rateLimits = FLOW_RATE_LIMITS.get(client);
  if (!rateLimits) {
    rateLimits = { aiCallTimes: [], sendTimes: [] };
    FLOW_RATE_LIMITS.set(client, rateLimits);
  }
  const state = {
    client,
    model,
    callAI,
    confirmText,
    output,
    warn,
    listChats: listChatsFn,
    getChat: getChatFn,
    getLogs,
    allChatLists: new WeakSet(),
    rateLimits,
  };
  const abortController = new AbortController();
  const globalScope = new Scope();
  const hasWatchers = program.watchers.length > 0;
  if (features.hasAI) {
    warn('このスクリプトのai()は指定した指示・コンテキストをGroqへ送信します。AIツールはai()の3番目に書いた許可リストだけが使えます。');
    if (features.hasToolSending) warn(`send_messageは監視対象チャットに限定し、${MIN_SEND_INTERVAL_MS}ms間隔・1分${MAX_SENDS_PER_MINUTE}件までです。`);
    const expected = `FLOW RUN ${path.basename(filename)}`;
    if (!await confirmText(`スクリプトを実行する場合は入力: ${expected}`, expected)) {
      throw new FlowError('スクリプト実行はキャンセルされました');
    }
  }

  await executeStatements(program.body, globalScope, state, {
    steps: 0,
    aiCalls: 0,
    allowedChatMids: [],
    sendBudget: makeSendBudget(state),
    signal: abortController.signal,
  });
  if (!hasWatchers) return null;

  const resolvedWatchers = [];
  for (const watcher of program.watchers) {
    const chats = await resolveWatchTargets(watcher.target, globalScope, state);
    if (!chats.length) throw new FlowError(`行${location(watcher.token)}: watch対象がありません`);
    resolvedWatchers.push({
      body: watcher.body,
      chats,
      mids: new Set(chats.map(({ mid }) => mid)),
      token: watcher.token,
    });
  }
  const allowedMids = new Set(resolvedWatchers.flatMap(({ chats }) => chats.map(({ mid }) => mid)));
  let queued = 0;
  let eventQueue = Promise.resolve();
  let flowListener = FLOW_LISTENERS.get(client);
  if (!flowListener) {
    flowListener = { active: false, handler: null, supervisor: null, generation: 0, abortController: null };
    flowListener.supervisor = supervisorFactory(client, {
      storeMessages: false,
      onMessage(message) { flowListener.handler?.(message); },
    });
    FLOW_LISTENERS.set(client, flowListener);
  }
  if (flowListener.active) {
    flowListener.active = false;
    flowListener.handler = null;
    flowListener.abortController?.abort();
    flowListener.generation++;
    flowListener.supervisor.stop();
  }
  const generation = ++flowListener.generation;
  flowListener.abortController = abortController;
  const processMessage = async (message) => {
    if (!flowListener.active || flowListener.generation !== generation || abortController.signal.aborted) return;
    if (await readValue(message, 'isMyMessage')) return;
    const mid = midStr(readValue(message, 'to'));
    if (!mid || !allowedMids.has(mid)) return;
    const watcherChat = resolvedWatchers.flatMap(({ chats }) => chats).find((chat) => chat.mid === mid);
    if (!watcherChat) return;
    db.store({
      chat: mid,
      from: midStr(readValue(message, 'from')),
      text: String(readValue(message, 'text') ?? ''),
      ts: Date.now(),
    });
    const record = makeMessageRecord(message, watcherChat);
    for (const watcher of resolvedWatchers) {
      if (!watcher.mids.has(mid)) continue;
      const eventScope = new Scope(globalScope);
      eventScope.declare('message', record, watcher.token);
      const context = {
        steps: 0,
        aiCalls: 0,
        allowedChatMids: [...watcher.mids],
        sendBudget: makeSendBudget(state),
        signal: abortController.signal,
      };
      await executeStatements(watcher.body, eventScope, state, context);
    }
  };
  flowListener.handler = async (message) => {
    if (!flowListener.active || flowListener.generation !== generation) return;
    if (await readValue(message, 'isMyMessage')) return;
    const mid = midStr(readValue(message, 'to'));
    if (!mid || !allowedMids.has(mid)) return;
    if (queued >= MAX_EVENT_QUEUE) {
      warn(`flow受信キューが上限（${MAX_EVENT_QUEUE}件）に達したため、メッセージを処理しませんでした`);
      return;
    }
    queued++;
    eventQueue = eventQueue
      .then(() => processMessage(message))
      .catch((error) => {
        if (!abortController.signal.aborted) ui.err(`flow event: ${error?.message ?? String(error)}`);
      })
      .finally(() => { queued--; });
  };
  flowListener.active = true;
  flowListener.supervisor.start();
  return {
    stop() {
      if (flowListener.generation !== generation) return;
      flowListener.active = false;
      flowListener.handler = null;
      flowListener.generation++;
      abortController.abort();
      flowListener.supervisor.stop();
    },
    get running() {
      return flowListener.active && flowListener.generation === generation && flowListener.supervisor.running;
    },
  };
}

export async function runFlowFile(client, filename, options = {}) {
  if (typeof filename !== 'string' || !filename.trim()) throw new FlowError('スクリプトファイルを指定してください');
  const target = path.resolve(process.cwd(), filename);
  if (!/\.lflow$/i.test(target)) throw new FlowError('スクリプトファイルは.lflow拡張子にしてください');
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new FlowError('通常のスクリプトファイルを指定してください');
  if (stat.size > MAX_SOURCE_BYTES) throw new FlowError(`スクリプトは${MAX_SOURCE_BYTES} bytes以内にしてください`);
  const source = fs.readFileSync(target, 'utf8');
  return runFlow(client, source, { ...options, filename: target });
}

export function parseFlowCommandArgs(args) {
  let model = DEFAULT_GROQ_MODEL;
  let filename;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--model') {
      if (!args[index + 1]) throw new FlowError('--modelの後にGroqモデルIDを指定してください');
      model = validateGroqModel(args[++index]);
    } else if (args[index].startsWith('--')) {
      throw new FlowError(`不明なflowオプションです: ${args[index]}`);
    } else if (filename === undefined) {
      filename = args[index];
    } else {
      throw new FlowError('スクリプトファイルは1つだけ指定してください');
    }
  }
  if (!filename) throw new FlowError('使用方法: flow <file.lflow> [--model ID]');
  return { filename, model };
}
