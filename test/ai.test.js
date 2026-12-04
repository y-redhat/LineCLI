import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyBotMessage, groqChat, runCommandAgent, runScriptAgent } from '../src/ai.js';
import { ui } from '../src/ui.js';

test('groqChat sends the configured model and tools to Groq with the API key', async () => {
  let request;
  const message = await groqChat([{ role: 'user', content: 'hello' }], {
    apiKey: 'test-key',
    model: 'openai/gpt-oss-20b',
    reasoningEffort: 'low',
    tools: [{ type: 'function', function: { name: 'test' } }],
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        async json() { return { choices: [{ message: { content: 'ok' } }] }; },
      };
    },
  });

  assert.equal(request.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test-key');
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, 'openai/gpt-oss-20b');
  assert.equal(body.max_completion_tokens, 512);
  assert.equal(Object.hasOwn(body, 'max_tokens'), false);
  assert.equal(body.reasoning_effort, 'low');
  assert.deepEqual(body.tools, [{ type: 'function', function: { name: 'test' } }]);
  assert.equal(message.content, 'ok');
});

test('Groq API errors are surfaced without a success-shaped response', async () => {
  await assert.rejects(() => groqChat([], {
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      async json() { return { error: { message: 'invalid key' } }; },
    }),
  }), /Groq APIエラー \[401\]: invalid key/);
});

test('Groq API errors include a bounded failed-generation preview', async () => {
  const generated = 'x'.repeat(200);
  await assert.rejects(() => groqChat([], {
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      async json() {
        return { error: { message: 'Failed to validate JSON', failed_generation: generated } };
      },
    }),
  }), (error) => {
    assert.match(error.message, /failed_generation: "x{160}"…/);
    assert.equal(error.message.includes('x'.repeat(161)), false);
    return true;
  });
});

test('Groq requests propagate a caller abort signal while keeping the timeout', async () => {
  const controller = new AbortController();
  let requestSignal;
  await groqChat([{ role: 'user', content: 'hello' }], {
    apiKey: 'test-key',
    signal: controller.signal,
    fetchImpl: async (_url, options) => {
      requestSignal = options.signal;
      return { ok: true, async json() { return { choices: [{ message: { content: 'ok' } }] }; } };
    },
  });

  assert.notEqual(requestSignal, controller.signal);
  assert.equal(requestSignal.aborted, false);
  controller.abort();
  assert.equal(requestSignal.aborted, true);
});

test('command agent executes tool calls in order and returns the final answer', async () => {
  const calls = [];
  const client = {
    async fetchJoinedSquareChats() {
      calls.push('list');
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
  };
  const callGroq = async (messages, options) => {
    assert.equal(options.model, 'openai/gpt-oss-20b');
    if (messages.at(-1).role === 'user') {
      return {
        tool_calls: [{
          id: 'tool-1',
          function: { name: 'list_chats', arguments: '{}' },
        }],
      };
    }
    assert.deepEqual(JSON.parse(messages.at(-1).content), [{ name: 'Room', mid: 'chat-mid' }]);
    return { content: '参加中のチャットはRoomです。' };
  };

  assert.equal(
    await runCommandAgent(client, 'チャット一覧を見て', { callGroq, model: 'openai/gpt-oss-20b' }),
    '参加中のチャットはRoomです。',
  );
  assert.deepEqual(calls, ['list']);
});

test('command agent requires explicit confirmation before sending', async () => {
  const originalConfirmText = ui.confirmText;
  const sent = [];
  let confirmation;
  ui.confirmText = async (prompt, expected) => {
    confirmation = { prompt, expected };
    return false;
  };
  try {
    const client = {
      async fetchJoinedSquareChats() { return [{ mid: 'chat-mid', name: 'Room' }]; },
      async getSquareChat(mid) {
        return { mid, name: 'Room', async sendMessage(text) { sent.push(text); } };
      },
    };
    const callGroq = async (messages) => {
      if (messages.at(-1).role === 'user') {
        return {
          tool_calls: [{
            id: 'tool-send',
            function: { name: 'send_message', arguments: JSON.stringify({ chat: 'Room', text: 'hello' }) },
          }],
        };
      }
      return { content: '送信を中止しました。' };
    };

    assert.equal(await runCommandAgent(client, 'Roomにhelloと送信して', { callGroq }), '送信を中止しました。');
    assert.equal(confirmation.expected, 'SEND chat-mid');
    assert.match(confirmation.prompt, /hello/);
    assert.deepEqual(sent, []);
  } finally {
    ui.confirmText = originalConfirmText;
  }
});

test('flow AI rejects tools without an explicit watched-chat scope', async () => {
  await assert.rejects(() => runScriptAgent({}, 'inspect chats', null, {
    tools: ['list_chats'],
    callGroq: async () => {
      assert.fail('Groq must not be called without a watched-chat scope');
    },
  }), /監視対象チャットが必要です/);
});

test('flow AI sends only through an explicitly allowed tool and only to watched chats', async () => {
  const sent = [];
  let budgetUsed = 0;
  const client = {
    async fetchJoinedSquareChats() {
      return [
        { mid: 'room-1', name: 'Room One' },
        { mid: 'room-2', name: 'Room Two' },
      ];
    },
    async getSquareChat(mid) {
      return {
        mid,
        name: mid === 'room-1' ? 'Room One' : 'Room Two',
        async sendMessage(text) { sent.push({ mid, text }); },
      };
    },
  };
  const callGroq = async (messages, options) => {
    assert.deepEqual(options.tools.map(({ function: tool }) => tool.name), ['send_message']);
    if (messages.at(-1).role === 'user') {
      assert.match(messages.at(-1).content, /recent messages/);
      return {
        tool_calls: [{
          id: 'tool-send',
          function: {
            name: 'send_message',
            arguments: JSON.stringify({ chat: 'Room Two', text: 'not allowed' }),
          },
        }],
      };
    }
    return { content: 'done' };
  };

  await assert.rejects(() => runScriptAgent(client, 'reply', 'recent messages', {
    tools: ['send_message'],
    allowedChatMids: ['room-1'],
    sendBudget: { consume() { budgetUsed++; } },
    callGroq,
  }), /許可されていないチャット/);
  assert.equal(budgetUsed, 0);
  assert.deepEqual(sent, []);
});

test('flow AI includes caller context and enforces the script send budget', async () => {
  const sent = [];
  let budgetUsed = 0;
  let calls = 0;
  const text = 'あ'.repeat(2500);
  const client = {
    async fetchJoinedSquareChats() { return [{ mid: 'room-1', name: 'Room One' }]; },
    async getSquareChat(mid) {
      return { mid, name: 'Room One', async sendMessage(text) { sent.push(text); } };
    },
  };
  const callGroq = async (messages, options) => {
    assert.equal(options.model, 'openai/gpt-oss-20b');
    assert.deepEqual(options.tools.map(({ function: tool }) => tool.name), ['send_message']);
    calls++;
    if (calls === 1) {
      assert.match(messages.at(-1).content, /previous messages/);
      return {
        tool_calls: [{
          id: 'tool-send',
          function: {
            name: 'send_message',
            arguments: JSON.stringify({ chat: 'Room One', text }),
          },
        }],
      };
    }
    return { content: 'sent' };
  };

  const result = await runScriptAgent(client, 'reply to the room', ['previous messages'], {
    model: 'openai/gpt-oss-20b',
    tools: ['send_message'],
    allowedChatMids: ['room-1'],
    sendBudget: { consume() { budgetUsed++; } },
    callGroq,
  });

  assert.equal(result, 'sent');
  assert.equal(budgetUsed, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^(あ+)\n\[SEC:[A-Za-z0-9!@#$%^&*_\-+=?]{20}\]$/);
  assert.equal(sent[0].slice(0, sent[0].lastIndexOf('\n[SEC:')), text);
});

test('flow AI cancellation prevents pending tool calls from performing side effects', async () => {
  const controller = new AbortController();
  let clientCalls = 0;
  const client = {
    async fetchJoinedSquareChats() { clientCalls++; return [{ mid: 'room-1', name: 'Room One' }]; },
    async getSquareChat(mid) {
      clientCalls++;
      return { mid, name: 'Room One', async sendMessage() { clientCalls++; } };
    },
  };
  await assert.rejects(() => runScriptAgent(client, 'reply', null, {
    tools: ['send_message'],
    allowedChatMids: ['room-1'],
    sendBudget: { consume() {} },
    signal: controller.signal,
    callGroq: async (_messages, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort();
      return {
        tool_calls: [{
          id: 'tool-send',
          function: {
            name: 'send_message',
            arguments: JSON.stringify({ chat: 'Room One', text: 'hello' }),
          },
        }],
      };
    },
  }), /flowスクリプトが停止されました/);
  assert.equal(clientCalls, 0);
});

test('AI bot classifier forwards the selected Groq model', async () => {
  const decision = await classifyBotMessage('質問', {
    triggered: true,
    model: 'openai/gpt-oss-20b',
    callGroq: async (_messages, options) => {
      assert.equal(options.model, 'openai/gpt-oss-20b');
      assert.equal(options.reasoningEffort, 'low');
      assert.equal(options.maxTokens, 512);
      assert.match(_messages[0].content, /有効なJSONオブジェクトのみ/);
      assert.match(_messages[0].content, /\{"relevant": true, "reply": "\.\.\."\}/);
      assert.doesNotMatch(_messages[0].content, /\{"relevant": boolean/);
      assert.deepEqual(options.responseFormat, {
        type: 'json_schema',
        json_schema: {
          name: 'aibot_relevance',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              relevant: { type: 'boolean' },
              reply: { type: 'string' },
            },
            required: ['relevant', 'reply'],
            additionalProperties: false,
          },
        },
      });
      return { content: JSON.stringify({ relevant: true, reply: '短い回答です。' }) };
    },
  });
  assert.deepEqual(decision, { relevant: true, reply: '短い回答です。' });
});

test('GPT-OSS 120B bot uses Groq documented strict JSON request fields', async () => {
  let requestBody;
  const decision = await classifyBotMessage('動作確認用の短いテスト', {
    model: 'openai/gpt-oss-120b',
    callGroq: (messages, options) => groqChat(messages, {
      ...options,
      apiKey: 'test-key',
      fetchImpl: async (_url, request) => {
        requestBody = JSON.parse(request.body);
        return {
          ok: true,
          async json() {
            return { choices: [{ message: { content: '{"relevant":false,"reply":""}' } }] };
          },
        };
      },
    }),
  });

  assert.deepEqual(decision, { relevant: false, reply: '' });
  assert.equal(requestBody.model, 'openai/gpt-oss-120b');
  assert.equal(requestBody.max_completion_tokens, 512);
  assert.equal(requestBody.reasoning_effort, 'low');
  assert.deepEqual(requestBody.response_format, {
    type: 'json_schema',
    json_schema: {
      name: 'aibot_relevance',
      strict: true,
      schema: {
        type: 'object',
        properties: {
          relevant: { type: 'boolean' },
          reply: { type: 'string' },
        },
        required: ['relevant', 'reply'],
        additionalProperties: false,
      },
    },
  });
});

test('AI bot classifier retains JSON object mode for models without strict schema support', async () => {
  await classifyBotMessage('質問', {
    model: 'llama-3.3-70b-versatile',
    callGroq: async (_messages, options) => {
      assert.deepEqual(options.responseFormat, { type: 'json_object' });
      assert.equal(options.reasoningEffort, undefined);
      return { content: JSON.stringify({ relevant: false, reply: '' }) };
    },
  });
});

test('AI bot classifier applies active, short, and long response instructions and limits', async () => {
  const short = await classifyBotMessage('雑談', {
    activity: 'active',
    style: 'short',
    callGroq: async (messages, options) => {
      assert.match(messages[0].content, /時々自然な相づちやツッコミ/);
      assert.match(messages[0].content, /短くシンプル/);
      assert.equal(options.maxTokens, 512);
      assert.equal(options.reasoningEffort, 'low');
      return { content: JSON.stringify({ relevant: true, reply: '短'.repeat(200) }) };
    },
  });
  assert.equal([...short.reply].length, 80);

  const long = await classifyBotMessage('質問', {
    activity: 'quiet',
    style: 'long',
    humanlike: true,
    callGroq: async (messages, options) => {
      assert.match(messages[0].content, /確実に答えるべき/);
      assert.match(messages[0].content, /正確で詳しい説明/);
      assert.match(messages[0].content, /改行で分けてください/);
      assert.equal(options.maxTokens, 1024);
      assert.equal(options.reasoningEffort, 'low');
      return { content: JSON.stringify({ relevant: true, reply: '詳'.repeat(1000) }) };
    },
  });
  assert.equal([...long.reply].length, 800);
});
