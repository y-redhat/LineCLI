import test from 'node:test';
import assert from 'node:assert/strict';
import { Auth } from '../src/auth.js';

function makeAuth() {
  const calls = [];
  const listeners = [];
  const auth = Object.create(Auth.prototype);
  auth.loginEventsBound = false;
  auth.pendingSave = Promise.resolve();
  auth.base = {
    on: (...args) => listeners.push(args),
    loginProcess: {
      async login(options) { calls.push(options); },
    },
  };
  auth._wrap = () => {
    auth.client = { ready: true };
    return auth.client;
  };
  auth.flush = async () => { auth.flushed = true; };
  return { auth, calls, listeners };
}

test('email login passes credentials to LINEJS and registers login events once', async () => {
  const { auth, calls, listeners } = makeAuth();

  const result = await auth.loginFresh({ email: 'person@example.com', password: 'secret' });

  assert.deepEqual(calls, [{ email: 'person@example.com', password: 'secret' }]);
  assert.deepEqual(listeners.map(([event]) => event), ['qrcall', 'pincall']);
  assert.equal(auth.client.ready, true);
  assert.equal(auth.flushed, true);
  assert.deepEqual(result, { ok: true });
});

test('QR login remains the default when no credentials are provided', async () => {
  const { auth, calls } = makeAuth();

  await auth.loginFresh();

  assert.deepEqual(calls, [{}]);
});

test('email login rejects incomplete credentials before contacting LINEJS', async () => {
  const { auth, calls } = makeAuth();

  await assert.rejects(() => auth.loginFresh({ email: 'person@example.com' }), /両方を入力/);

  assert.deepEqual(calls, []);
});
