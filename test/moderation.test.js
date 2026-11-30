import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { kick, removeChat } from '../src/oc.js';
import { ui } from '../src/ui.js';

const originalConfirmText = ui.confirmText;

afterEach(() => {
  ui.confirmText = originalConfirmText;
});

function makeClient() {
  const calls = [];
  const members = [
    { squareMemberMid: 'p-self', displayName: 'Me' },
    { squareMemberMid: 'p-alex', displayName: 'Alex' },
  ];
  const square = {
    async getSquareChat({ squareChatMid }) {
      assert.equal(squareChatMid, 'chat-mid');
      return {
        squareChat: { squareChatMid, squareMid: 'square-mid', squareChatRevision: 7 },
        squareChatMember: { squareMemberMid: 'p-self', revision: 8 },
      };
    },
    async getSquare({ squareMid }) {
      assert.equal(squareMid, 'square-mid');
      return { square: { mid: squareMid, revision: 9 } };
    },
    async deleteOtherFromSquare(mid) { calls.push(['kick', mid]); },
    async leaveSquareChat(options) { calls.push(['leave-chat', options]); },
    async deleteSquareChat(options) { calls.push(['delete-chat', options]); },
    async leaveSquare(options) { calls.push(['leave-square', options]); },
    async deleteSquare(options) { calls.push(['delete-square', options]); },
  };
  const client = {
    base: { square },
    async fetchJoinedSquareChats() {
      return [{ mid: 'chat-mid', name: 'Room' }];
    },
    async getSquareChat(mid) {
      return {
        mid,
        name: 'Room',
        async getMembers() { return members; },
      };
    },
  };
  return { client, calls };
}

test('kick resolves an exact member and calls the documented service with its member MID', async () => {
  const { client, calls } = makeClient();
  let phrase;
  ui.confirmText = async (_prompt, expected) => { phrase = expected; return true; };

  const result = await kick(client, 'Room', 'Alex');

  assert.equal(phrase, 'KICK p-alex');
  assert.equal(result.kicked, 1);
  assert.deepEqual(calls, [['kick', 'p-alex']]);
});

test('kick ALL excludes the current member and stops after the first failed call', async () => {
  const { client, calls } = makeClient();
  client.base.square.deleteOtherFromSquare = async (mid) => {
    calls.push(['kick', mid]);
    throw new Error('not authorized');
  };
  ui.confirmText = async (_prompt, expected) => expected === 'KICK ALL chat-mid';

  const result = await kick(client, 'Room', 'ALL');

  assert.equal(result.kicked, 0);
  assert.equal(result.aborted, true);
  assert.deepEqual(calls, [['kick', 'p-alex']]);
});

test('kick rejects duplicate exact display names without contacting the service', async () => {
  const { client, calls } = makeClient();
  const originalGetSquareChat = client.getSquareChat;
  client.getSquareChat = async (mid) => {
    const chat = await originalGetSquareChat(mid);
    chat.getMembers = async () => [
      { squareMemberMid: 'p-alex', displayName: 'Alex' },
      { squareMemberMid: 'p-alex2', displayName: 'Alex' },
    ];
    return chat;
  };
  await assert.rejects(() => kick(client, 'Room', 'Alex'), /MIDで指定してください/);
  assert.deepEqual(calls, []);
});

test('kick refuses to proceed if the current member MID cannot be established', async () => {
  const { client, calls } = makeClient();
  client.base.square.getSquareChat = async ({ squareChatMid }) => ({
    squareChat: { squareChatMid, squareMid: 'square-mid' },
  });
  ui.confirmText = async () => true;
  await assert.rejects(() => kick(client, 'Room', 'ALL'), /自分のSquareChatメンバーMID/);
  assert.deepEqual(calls, []);
});

test('removeChat uses separate documented RPCs and the required fresh revisions', async (t) => {
  const actions = [
    ['leave-chat', ['leave-chat', { request: {
      squareChatMid: 'chat-mid',
      sayGoodbye: false,
      squareChatMemberRevision: 8,
    } }]],
    ['delete-chat', ['delete-chat', { request: {
      squareChatMid: 'chat-mid',
      revision: 7,
    } }]],
    ['leave-square', ['leave-square', { request: { squareMid: 'square-mid' } }]],
    ['delete-square', ['delete-square', { request: { mid: 'square-mid', revision: 9 } }]],
  ];

  for (const [action, expectedCall] of actions) {
    await t.test(action, async () => {
      const { client, calls } = makeClient();
      let phrase;
      ui.confirmText = async (_prompt, expected) => { phrase = expected; return true; };

      const result = await removeChat(client, 'Room', { action });

      const targetMid = action === 'leave-square' || action === 'delete-square' ? 'square-mid' : 'chat-mid';
      assert.equal(phrase, `${action.toUpperCase()} ${targetMid}`);
      assert.equal(result.ok, true);
      assert.deepEqual(calls, [expectedCall]);
    });
  }
});

test('removeChat requires an explicit action and does not make an RPC', async () => {
  const { client, calls } = makeClient();
  await assert.rejects(() => removeChat(client, 'Room'), /action は/);
  assert.deepEqual(calls, []);
});
