import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  listGroqModels,
  parseAIBotArgs,
  parseAICommandArgs,
  validateGroqModel,
} from '../src/ai.js';
import { runCodeAuthoringAgent } from '../src/ai-author.js';
import { ui } from '../src/ui.js';

const originalUi = {
  confirmText: ui.confirmText,
  err: ui.err,
  out: ui.out,
  warn: ui.warn,
};

afterEach(() => {
  Object.assign(ui, originalUi);
});

function makeTempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linecli-ai-author-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"test-project"}');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '@evex-dev', 'linejs', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AI,readme!.txt'), 'do not upload this file');
  fs.writeFileSync(path.join(root, '.env'), 'API_KEY=not-for-ai');
  fs.writeFileSync(
    path.join(root, 'node_modules', '@evex-dev', 'linejs', 'dist', 'linejs.d.mts'),
    'declare function sampleLineJsApi(input: string): Promise<void>;\n',
  );
  return root;
}

test('AI command flags separate normal agent, authoring mode, and model selection', () => {
  assert.deepEqual(parseAICommandArgs(['--H', '--model', 'openai/gpt-oss-20b', 'new helper']), {
    high: true,
    listModels: false,
    model: 'openai/gpt-oss-20b',
    request: 'new helper',
  });
  assert.deepEqual(parseAIBotArgs(['--model', 'llama-3.3-70b-versatile', 'Room']), {
    model: 'llama-3.3-70b-versatile',
    nameOrMid: 'Room',
    activity: 'normal',
    style: 'default',
    humanlike: false,
  });
  assert.deepEqual(parseAIBotArgs(['Room', '--T', '--P', '--L']), {
    model: 'openai/gpt-oss-20b',
    nameOrMid: 'Room',
    activity: 'active',
    style: 'long',
    humanlike: true,
  });
  assert.deepEqual(parseAIBotArgs(['--Q', '--S', 'Room']), {
    model: 'openai/gpt-oss-20b',
    nameOrMid: 'Room',
    activity: 'quiet',
    style: 'short',
    humanlike: false,
  });
  assert.throws(() => parseAIBotArgs(['Room', '--T', '--Q']), /同時に指定できません/);
  assert.throws(() => parseAIBotArgs(['Room', '--S', '--L']), /同時に指定できません/);
  assert.throws(() => validateGroqModel('model; rm -rf /'), /形式が不正/);
  assert.throws(() => parseAICommandArgs(['--unknown', 'request']), /不明なaiオプション/);
});

test('model listing returns Groq model ids and reports API failures', async () => {
  let url;
  const models = await listGroqModels({
    apiKey: 'test-key',
    fetchImpl: async (target) => {
      url = String(target);
      return {
        ok: true,
        headers: { get: () => '20' },
        async json() { return { data: [{ id: 'z-model' }, { id: 'a-model' }, {}] }; },
      };
    },
  });
  assert.equal(url, 'https://api.groq.com/openai/v1/models');
  assert.deepEqual(models, ['a-model', 'z-model']);
});

test('AImade uses local LineJS references, excludes secrets, and writes only after confirmation', async (t) => {
  const root = makeTempProject();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'src', 'notes.txt'), 'not readable');
  const output = [];
  ui.out = (text) => output.push(text);
  ui.warn = () => {};
  ui.confirmText = async (_prompt, expected) => expected === 'WRITE sample-command.mjs';
  const code = 'export async function run({ client }) { return client.sampleLineJsApi(); }';
  let round = 0;
  const callGroq = async (messages, options) => {
    assert.equal(options.model, 'openai/gpt-oss-20b');
    const last = messages.at(-1);
    if (round++ === 0) {
      return { tool_calls: [{
        id: 'list',
        function: { name: 'list_project_files', arguments: '{}' },
      }] };
    }
    if (round === 2) {
      assert.doesNotMatch(last.content, /AI,readme|\.env|not-for-ai/);
      return { tool_calls: [{
        id: 'reference',
        function: { name: 'read_linejs_reference', arguments: '{"query":"sampleLineJsApi"}' },
      }] };
    }
    if (round === 3) {
      assert.match(last.content, /sampleLineJsApi/);
      return { tool_calls: [{
        id: 'write',
        function: {
          name: 'write_generated_module',
          arguments: JSON.stringify({ name: 'sample-command', code }),
        },
      }] };
    }
    return { content: '保存しました。自動実行はされません。' };
  };

  const result = await runCodeAuthoringAgent('LineJS APIを使った関数を作る', {
    root,
    model: 'openai/gpt-oss-20b',
    callGroq,
  });
  assert.equal(result, '保存しました。自動実行はされません。');
  const generated = path.join(root, 'src', 'ai-generated', 'sample-command.mjs');
  assert.equal(fs.readFileSync(generated, 'utf8'), code);
  assert.equal(fs.statSync(generated).mode & 0o777, 0o600);
  assert.deepEqual(output, [code]);
});

test('AImade rejects secret-file reads, path escapes, arbitrary tools, and arbitrary URLs', async (t) => {
  const root = makeTempProject();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outside = path.join(path.dirname(root), `${path.basename(root)}-outside.txt`);
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(outside, path.join(root, 'src', 'linked.js'));
  t.after(() => fs.rmSync(outside, { force: true }));
  const attempt = (name, args) => runCodeAuthoringAgent('make a helper', {
    root,
    callGroq: async () => ({
      tool_calls: [{
        id: 'blocked',
        function: { name, arguments: JSON.stringify(args) },
      }],
    }),
  });

  await assert.rejects(() => attempt('read_project_file', { path: 'AI,readme!.txt' }), /対象外/);
  await assert.rejects(() => attempt('read_project_file', { path: 'src/notes.txt' }), /のみ読み取れます/);
  await assert.rejects(() => attempt('read_project_file', { path: '../outside.txt' }), /作業ディレクトリ外/);
  await assert.rejects(() => attempt('read_project_file', { path: 'src/linked.js' }), /シンボリックリンク/);
  await assert.rejects(() => attempt('run_shell', { command: 'id' }), /許可されていない/);
  await assert.rejects(() => attempt('fetch_linejs_docs', { path: 'https://example.com' }), /相対パス/);
});

test('AImade does not send project source to Groq without per-file confirmation', async (t) => {
  const root = makeTempProject();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = 'export const privateProjectNote = "local only";';
  fs.writeFileSync(path.join(root, 'src', 'local.js'), source);
  const output = [];
  ui.out = (text) => output.push(text);
  ui.warn = () => {};
  ui.confirmText = async () => false;
  const callGroq = async (messages) => {
    if (messages.at(-1).role === 'user') {
      return { tool_calls: [{
        id: 'read',
        function: { name: 'read_project_file', arguments: '{"path":"src/local.js"}' },
      }] };
    }
    const toolResult = JSON.parse(messages.at(-1).content);
    assert.deepEqual(toolResult, { shared: false, cancelled: true });
    assert.doesNotMatch(messages.at(-1).content, /privateProjectNote|local only/);
    return { content: 'ファイル内容は送信されませんでした。' };
  };

  assert.equal(await runCodeAuthoringAgent('make helper', { root, callGroq }), 'ファイル内容は送信されませんでした。');
  assert.deepEqual(output, []);
});

test('AImade code validation parses modules without running them', async (t) => {
  const root = makeTempProject();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const callGroq = async (messages) => {
    if (messages.at(-1).role === 'user') {
      return { tool_calls: [{
        id: 'validate',
        function: {
          name: 'validate_javascript',
          arguments: JSON.stringify({
            code: 'throw new Error("this must not run"); export const value = 1;',
          }),
        },
      }] };
    }
    assert.deepEqual(JSON.parse(messages.at(-1).content), { valid: true });
    return { content: '構文は有効です。' };
  };

  assert.equal(await runCodeAuthoringAgent('validate', { root, callGroq }), '構文は有効です。');
});
