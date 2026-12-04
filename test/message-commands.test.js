import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createNote, parseNoteArgs, parseSendArgs, sendScheduled } from '../src/oc.js';
import { createChatSupervisor, makeBotHandler, startGlobal } from '../src/line.js';
import { ui } from '../src/ui.js';

const originalUi = {
  confirm: ui.confirm,
  err: ui.err,
  ok: ui.ok,
  warn: ui.warn,
};

afterEach(() => {
  Object.assign(ui, originalUi);
});

function makeChatClient(sendMessage) {
  return {
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    async getSquareChat(mid) {
      return { mid, name: 'Room', sendMessage };
    },
  };
}

function securityCode(text) {
  const match = text.match(/\n\[SEC:([A-Za-z0-9!@#$%^&*_\-+=?]{20})\]$/);
  assert.ok(match, `expected a 20-character security code in ${JSON.stringify(text)}`);
  assert.match(match[1], /[!@#$%^&*_\-+=?]/);
  return match[1];
}

function graphemes(text) {
  return [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)]
    .map(({ segment }) => segment);
}

test('sendScheduled appends a different 20-character code to every sent message', async () => {
  const sent = [];
  const client = makeChatClient(async (text) => sent.push(text));
  ui.confirm = async () => true;
  ui.ok = () => {};
  ui.warn = () => {};

  const result = await sendScheduled(client, 'Room', 'hello', {
    count: 2,
    interval: 0,
    concurrency: 2,
  });

  assert.equal(result.sent, 2);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((text) => text.startsWith('hello\n[SEC:')));
  const codes = sent.map(securityCode);
  assert.notEqual(codes[0], codes[1]);
});

test('sendScheduled easter egg shuffles whole graphemes and leaves the code intact', async () => {
  const sent = [];
  const text = 'Aか\u3099👨‍👩‍👧‍👦B';
  const client = makeChatClient(async (message) => sent.push(message));
  ui.ok = () => {};

  await sendScheduled(client, 'Room', text, { easterEgg: true });

  const shuffledText = sent[0].slice(0, sent[0].lastIndexOf('\n[SEC:'));
  assert.notEqual(shuffledText, text);
  assert.deepEqual(graphemes(shuffledText).sort(), graphemes(text).sort());
  securityCode(sent[0]);
});

test('sendScheduled accepts text longer than 2000 characters', async () => {
  const sent = [];
  const text = 'あ'.repeat(2500);
  const client = makeChatClient(async (message) => sent.push(message));
  ui.ok = () => {};

  const result = await sendScheduled(client, 'Room', text);

  assert.equal(result.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].slice(0, sent[0].lastIndexOf('\n[SEC:')), text);
  securityCode(sent[0]);
});

test('createNote uses the Square MID and adds the same outgoing security code', async () => {
  const calls = [];
  const client = {
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    base: {
      profile: { mid: 'my-mid' },
      square: {
        async getSquareChat(input) {
          calls.push(['getSquareChat', input]);
          return { squareChat: { squareMid: 'square-mid' } };
        },
      },
      timeline: {
        async createPost(input) {
          calls.push(['createPost', input]);
          return { code: 0, message: 'ok' };
        },
      },
    },
  };
  ui.ok = () => {};

  const result = await createNote(client, 'Room', 'note body', { easterEgg: true });

  assert.deepEqual(calls[0], ['getSquareChat', { squareChatMid: 'chat-mid' }]);
  assert.equal(calls[1][0], 'createPost');
  assert.equal(calls[1][1].homeId, 'square-mid');
  const outgoing = calls[1][1].text;
  const outgoingBody = outgoing.slice(0, outgoing.lastIndexOf('\n[SEC:'));
  assert.notEqual(outgoingBody, 'note body');
  assert.deepEqual(graphemes(outgoingBody).sort(), graphemes('note body').sort());
  securityCode(outgoing);
  assert.deepEqual(result, { ok: true, squareMid: 'square-mid' });
});

test('createNote surfaces API failures instead of reporting success', async () => {
  const client = {
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    base: {
      profile: { mid: 'my-mid' },
      square: {
        async getSquareChat() {
          return { squareChat: { squareMid: 'square-mid' } };
        },
      },
      timeline: {
        async createPost() {
          return { code: 403, message: 'not allowed' };
        },
      },
    },
  };
  ui.ok = () => assert.fail('failure must not be reported as success');

  await assert.rejects(() => createNote(client, 'Room', 'note body'), /403.*not allowed/);
});

test('createNote stops before Timeline initialization when the profile MID is unavailable', async () => {
  let squareLookupCalled = false;
  let createPostCalled = false;
  const client = {
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    base: {
      square: {
        async getSquareChat() {
          squareLookupCalled = true;
          return { squareChat: { squareMid: 'square-mid' } };
        },
      },
      timeline: {
        async createPost() {
          createPostCalled = true;
          throw new Error('unexpected Timeline call');
        },
      },
    },
  };

  await assert.rejects(
    () => createNote(client, 'Room', 'note body'),
    /プロフィールMIDが未取得/,
  );
  assert.equal(squareLookupCalled, false);
  assert.equal(createPostCalled, false);
});

test('send and note argument parsers accept --E only as a trailing option', () => {
  assert.deepEqual(parseSendArgs(['Room', 'hello', '2', '300', '4', '--E']), {
    nameOrMid: 'Room',
    text: 'hello',
    options: { count: 2, interval: 300, concurrency: 4, easterEgg: true },
  });
  assert.deepEqual(parseNoteArgs(['Room', '--E']), {
    nameOrMid: 'Room',
    text: '--E',
    easterEgg: false,
  });
  assert.throws(() => parseNoteArgs(['Room', 'hello', '--E', 'extra']), /末尾に1回だけ/);
});

test('AI bot replies to a direct mention with a security code and bounds reply length', async () => {
  const sent = [];
  let decisionOptions;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async (_text, options) => {
      decisionOptions = options;
      return { relevant: true, reply: `${'答'.repeat(250)}\nextra line` };
    },
  );
  await handler({
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '質問です',
    getMentions: () => [{ all: false, mid: 'my-mid' }],
    getReplyTarget: () => null,
    async reply(text) { sent.push(text); },
  });

  assert.equal(decisionOptions.triggered, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].split('\n').length, 2);
  assert.equal([...sent[0].slice(0, sent[0].lastIndexOf('\n[SEC:'))].length, 160);
  securityCode(sent[0]);
});

test('AI bot ignores unrelated messages and limits passive replies to one per cooldown', async () => {
  const sent = [];
  let aiCalls = 0;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => {
      aiCalls++;
      return { relevant: aiCalls !== 1, reply: '短い返信' };
    },
    { cooldownMs: 180_000 },
  );
  const makeMessage = (overrides = {}) => ({
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '雑談',
    getMentions: () => [],
    getReplyTarget: () => null,
    async reply(text) { sent.push(text); },
    ...overrides,
  });

  await handler(makeMessage());
  assert.equal(sent.length, 0);
  await handler(makeMessage());
  await handler(makeMessage());
  assert.equal(aiCalls, 2);
  assert.equal(sent.length, 1);
  securityCode(sent[0]);
});

test('active AI bot randomly considers passive replies and applies its shorter cooldown', async () => {
  let aiCalls = 0;
  let randomValue = 0.9;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => { aiCalls++; return { relevant: true, reply: '話題に参加します' }; },
    {
      activity: 'active',
      cooldownMs: 30_000,
      passiveChance: 0.25,
      random: () => randomValue,
    },
  );
  const message = {
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '雑談',
    getMentions: () => [],
    getReplyTarget: () => null,
    async reply() {},
  };

  await handler(message);
  assert.equal(aiCalls, 0);
  randomValue = 0;
  await handler(message);
  await handler(message);
  assert.equal(aiCalls, 1);
});

test('quiet AI bot only considers direct mentions or replies', async () => {
  let aiCalls = 0;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => { aiCalls++; return { relevant: true, reply: '回答' }; },
    { activity: 'quiet' },
  );
  const message = {
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '質問',
    getMentions: () => [],
    getReplyTarget: () => null,
    async reply() {},
  };

  await handler(message);
  await handler({ ...message, getMentions: () => [{ mid: 'my-mid' }] });
  assert.equal(aiCalls, 1);
});

test('humanlike AI bot replies in short messages without security codes', async () => {
  const sent = [];
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => ({ relevant: true, reply: 'そうなんだ。\nそれは楽しそう！' }),
    { humanlike: true },
  );
  await handler({
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '質問です',
    getMentions: () => [{ mid: 'my-mid' }],
    getReplyTarget: () => null,
    async reply(text) { sent.push(text); },
  });

  assert.deepEqual(sent, ['そうなんだ。', 'それは楽しそう！']);
  assert.ok(sent.every((text) => !text.includes('[SEC:')));
});

test('humanlike long replies are split into at most five bounded messages', async () => {
  const sent = [];
  const reply = Array.from({ length: 10 }, () => `${'説明'.repeat(50)}。`).join('\n');
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => ({ relevant: true, reply }),
    { humanlike: true, style: 'long' },
  );
  await handler({
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: '質問です',
    getMentions: () => [{ mid: 'my-mid' }],
    getReplyTarget: () => null,
    async reply(text) { sent.push(text); },
  });

  assert.equal(sent.length, 5);
  assert.ok(sent.every((text) => [...text].length <= 160));
  assert.ok(sent.every((text) => !text.includes('[SEC:')));
});

test('AI bot ignores @all and its own messages', async () => {
  let aiCalls = 0;
  const decisions = [];
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async (_text, options) => {
      aiCalls++;
      decisions.push(options);
      return { relevant: false, reply: '' };
    },
  );
  const message = {
    to: { id: 'chat-mid' },
    text: 'all',
    getMentions: () => [{ all: true }],
    getReplyTarget: () => null,
    async reply() {},
  };
  await handler({ ...message, isMyMessage: false });
  await handler({ ...message, isMyMessage: true });
  assert.equal(aiCalls, 1);
  assert.equal(decisions[0].triggered, false);
});

test('AI bot ignores non-text messages before reading mentions', async () => {
  let aiCalls = 0;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => { aiCalls++; return { relevant: true, reply: '回答' }; },
  );
  await handler({
    isMyMessage: false,
    to: { id: 'chat-mid' },
    text: undefined,
    getMentions() { throw new TypeError('Message has no text.'); },
  });
  assert.equal(aiCalls, 0);
});

test('AI bot applies the passive cooldown across chats', async () => {
  let aiCalls = 0;
  const handler = makeBotHandler(
    { base: { profile: { mid: 'my-mid' } } },
    async () => { aiCalls++; return { relevant: true, reply: 'response' }; },
    { cooldownMs: 180_000 },
  );
  const makeMessage = (chat) => ({
    isMyMessage: false,
    to: { id: chat },
    text: '話題',
    getMentions: () => [],
    getReplyTarget: () => null,
    async reply() {},
  });

  await handler(makeMessage('chat-one'));
  await handler(makeMessage('chat-two'));
  assert.equal(aiCalls, 1);
});

test('global listener can stop and restart without duplicate or stale handlers', async () => {
  const client = new EventEmitter();
  client.listen = () => Promise.resolve();
  const received = [];
  const listener = startGlobal(client, {
    storeMessages: false,
    onMessage: async (message) => received.push(message.text),
  });

  listener.start();
  listener.stop();
  client.emit('square:message', { text: 'stale' });
  listener.start();
  client.emit('square:message', { text: 'current' });
  listener.stop();

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, ['current']);
  assert.equal(client.listenerCount('square:message'), 1);
});

test('chat listener restart does not retain a stale retry loop or process stopped messages', async () => {
  const chat = new EventEmitter();
  chat.mid = 'chat-mid';
  chat.name = 'Room';
  let listenCalls = 0;
  let handled = 0;
  chat.listen = ({ signal }) => {
    listenCalls++;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const listener = createChatSupervisor(chat, {
    storeMessages: false,
    onMessage: async () => { handled++; },
  });

  listener.start();
  await new Promise((resolve) => setImmediate(resolve));
  listener.stop();
  chat.emit('message', { to: { id: 'chat-mid' } });
  listener.start();
  chat.emit('message', { to: { id: 'chat-mid' } });
  await new Promise((resolve) => setImmediate(resolve));
  listener.stop();
  chat.emit('message', { to: { id: 'chat-mid' } });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(listenCalls, 2);
  assert.equal(handled, 1);
  assert.equal(chat.listenerCount('message'), 1);
});
