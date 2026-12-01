import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFlow, parseFlowCommandArgs, runFlow, runFlowFile } from '../src/flow.js';
import { db } from '../src/db.js';

test('flow supports arrays, loops, arithmetic, conditions, and chat listing', async () => {
  const output = [];
  const client = {
    async fetchJoinedSquareChats() {
      return [
        { mid: 'room-1', name: 'Room One' },
        { mid: 'room-2', name: 'Room Two' },
      ];
    },
  };
  await runFlow(client, [
    'let rooms = openchats()',
    'print count(rooms)',
    'for room in rooms { print room.name }',
    'let index = 0',
    'while index < 2 limit 2 { print index; set index = index + 1 }',
    'repeat 2 times { print iteration }',
    'if count(rooms) == 2 { print "ready" } else { print "wrong" }',
  ].join('\n'), { output: (value) => output.push(value) });

  assert.deepEqual(output, ['2', 'Room One', 'Room Two', '0', '1', '0', '1', 'ready']);
});

test('flow runs a matching watcher with recent history as AI context', async (t) => {
  const originalStore = db.store;
  const stored = [];
  db.store = (message) => stored.push(message);
  t.after(() => { db.store = originalStore; });

  const output = [];
  const calls = [];
  let onMessage;
  const chats = [{ mid: 'room-1', name: 'Room One' }];
  const client = {};
  const supervisorFactory = (_client, options) => {
    onMessage = options.onMessage;
    return { start() {}, stop() {}, running: true };
  };
  const supervisor = await runFlow(client, [
    'watch "Room One" {',
    '  if message.text contains "alert" {',
    '    let recent = history(message.chat.mid, 2)',
    '    let context = {',
    '      prompt: "Summarize",',
    '      trigger: message.text,',
    '      recent: recent',
    '    }',
    '    let answer = ai(context.prompt, context, ["recent_messages"])',
    '    print answer',
    '  }',
    '}',
  ].join('\n'), {
    filename: 'watcher.lflow',
    callAI: async (...args) => { calls.push(args); return 'summary'; },
    confirmText: async (_prompt, expected) => expected === 'FLOW RUN watcher.lflow',
    output: (value) => output.push(value),
    listChatsFn: async () => chats,
    getChatFn: async () => ({ ...chats[0], chat: {} }),
    getLogs: (mid, limit) => stored.filter((message) => message.chat === mid).slice(-limit),
    supervisorFactory,
  });

  assert.equal(supervisor.running, true);
  onMessage({ to: 'room-1', from: 'user-1', text: 'alert: please summarize' });
  onMessage({ to: 'room-1', from: 'user-1', text: 'unrelated' });
  onMessage({ to: 'other-chat', from: 'user-1', text: 'alert: outside scope' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'Summarize');
  assert.equal(calls[0][2].trigger, 'alert: please summarize');
  assert.equal(calls[0][2].recent[0].text, 'alert: please summarize');
  assert.equal(calls[0][2].recent[0].from, 'user-1');
  assert.deepEqual(calls[0][3].tools, ['recent_messages']);
  assert.deepEqual(calls[0][3].allowedChatMids, ['room-1']);
  assert.deepEqual(output, ['summary']);
  assert.equal(stored.length, 2);
});

test('flow requires an explicit all-chat watcher and typed confirmation', async () => {
  let confirmation;
  const supervisor = await runFlow({}, 'watch all { print message.text }', {
    listChatsFn: async () => [{ mid: 'room-1', name: 'Room One' }, { mid: 'room-2', name: 'Room Two' }],
    confirmText: async (_prompt, expected) => { confirmation = expected; return true; },
    warn() {},
    supervisorFactory: (_client, options) => ({
      start() { this.handler = options.onMessage; },
      stop() {},
      running: true,
    }),
  });

  assert.equal(confirmation, 'FLOW ALL 2');
  assert.equal(supervisor.running, true);
});

test('stopping and restarting a flow reuses its message listener', async () => {
  const client = new EventEmitter();
  client.listen = () => new Promise(() => {});
  client.fetchJoinedSquareChats = async () => [{ mid: 'room-1', name: 'Room One' }];
  client.getSquareChat = async (mid) => ({ mid, name: 'Room One' });
  const output = [];
  const source = 'watch "Room One" { print message.text }';
  const flow = await runFlow(client, source, { output: (value) => output.push(value) });

  assert.equal(client.listenerCount('square:message'), 1);
  flow.stop();
  assert.equal(client.listenerCount('square:message'), 1);
  client.emit('square:message', { to: 'room-1', text: 'stale' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(output, []);

  const restarted = await runFlow(client, source, { output: (value) => output.push(value) });
  assert.equal(client.listenerCount('square:message'), 1);
  client.emit('square:message', { to: 'room-1', text: 'current' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(output, ['current']);
  restarted.stop();
});

test('stopping a flow prevents an in-flight event from continuing after restart', async (t) => {
  const originalStore = db.store;
  db.store = () => {};
  t.after(() => { db.store = originalStore; });
  const client = new EventEmitter();
  client.listen = () => new Promise(() => {});
  client.fetchJoinedSquareChats = async () => [{ mid: 'room-1', name: 'Room One' }];
  client.getSquareChat = async (mid) => ({ mid, name: 'Room One' });
  const output = [];
  let releaseFirstAI;
  let startedFirstAI;
  const firstAIStarted = new Promise((resolve) => { startedFirstAI = resolve; });
  const callAI = async (_client, request) => {
    if (request === 'slow') {
      startedFirstAI();
      return new Promise((resolve) => { releaseFirstAI = resolve; });
    }
    return 'new flow';
  };
  const source = [
    'watch "Room One" {',
    '  if message.text contains "alert" {',
    '    let result = ai("slow", message.text)',
    '    print result',
    '  }',
    '}',
  ].join('\n');
  const options = {
    callAI,
    confirmText: async () => true,
    output: (value) => output.push(value),
  };
  const first = await runFlow(client, source, options);
  client.emit('square:message', { to: 'room-1', from: 'user', text: 'alert first' });
  await firstAIStarted;
  first.stop();
  const second = await runFlow(client, source.replace('"slow"', '"fast"'), options);
  releaseFirstAI('stale result');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(output, []);

  client.emit('square:message', { to: 'room-1', from: 'user', text: 'alert second' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(output, ['new flow']);
  second.stop();
});

test('flow refuses an implicit all-chat target and an unbounded while loop', async () => {
  const chats = [{ mid: 'room-1', name: 'Room One' }, { mid: 'room-2', name: 'Room Two' }];
  const options = {
    listChatsFn: async () => chats,
    getChatFn: async (_client, value) => chats.find((chat) => chat.mid === value || chat.name === value),
  };
  await assert.rejects(() => runFlow({}, [
    'let rooms = openchats()',
    'watch rooms { print message.text }',
  ].join('\n'), options), /全チャット監視には/);
  await assert.rejects(() => runFlow({}, 'watch ["Room One", "Room Two"] { }', options), /全チャット監視には/);

  await assert.rejects(() => runFlow({}, 'while true limit 2 { }'), /whileがlimit 2回以内に終了しませんでした/);
});

test('flow parser reports line numbers and rejects unsupported shell syntax', () => {
  assert.throws(() => parseFlow('print "ok"\nprint @'), /行2:\d+: 使用できない文字/);
  assert.throws(() => parseFlow('run shell "echo no"'), /不明な文/);
  assert.throws(() => parseFlow('watch all { if false { let value = unknown() } }'), /使用できない組み込み関数/);
});

test('flow validates the AI tool allowlist before executing the AI call', async () => {
  await assert.rejects(() => runFlow({}, 'let answer = ai("do work", null, ["shell"])', {
    callAI: async () => assert.fail('invalid tools must fail before calling AI'),
    confirmText: async () => true,
  }), /toolsには重複のない許可済みツール名/);
  await assert.rejects(() => runFlow({}, 'let answer = ai("do work", null, ["list_chats"])', {
    callAI: async () => assert.fail('AI tools require a watch scope'),
    confirmText: async () => true,
  }), /AIツールはwatchで対象チャットを指定/);
});

test('flow command parses the model option and executes a saved .lflow file', async (t) => {
  assert.deepEqual(parseFlowCommandArgs(['--model', 'openai/gpt-oss-20b', 'automation.lflow']), {
    filename: 'automation.lflow',
    model: 'openai/gpt-oss-20b',
  });
  assert.throws(() => parseFlowCommandArgs(['automation.lflow', '--unknown']), /不明なflowオプション/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'linecli-flow-'));
  const filename = path.join(directory, 'automation.lflow');
  t.after(() => {
    fs.rmSync(filename, { force: true });
    fs.rmdirSync(directory);
  });
  fs.writeFileSync(filename, 'print "saved script"');
  const output = [];
  await runFlowFile({}, filename, { output: (value) => output.push(value) });
  assert.deepEqual(output, ['saved script']);
});
