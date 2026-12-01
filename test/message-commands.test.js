import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createNote, parseNoteArgs, parseSendArgs, sendScheduled } from '../src/oc.js';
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

test('createNote uses the Square MID and adds the same outgoing security code', async () => {
  const calls = [];
  const client = {
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    base: {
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
