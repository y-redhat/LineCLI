import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promptLogin } from '../src/login.js';
import { ui } from '../src/ui.js';

const originalOut = ui.out;
const originalInput = ui.input;
const originalHidden = ui.hidden;

afterEach(() => {
  ui.out = originalOut;
  ui.input = originalInput;
  ui.hidden = originalHidden;
});

test('login prompt offers QR and email/password choices and uses QR by default', async () => {
  const output = [];
  const authCalls = [];
  ui.out = (text) => output.push(text);
  ui.input = async () => '';
  const auth = { async loginFresh(options) { authCalls.push(options); } };

  await promptLogin(auth);

  assert.ok(output.some((line) => line.includes('1) QRコード')));
  assert.ok(output.some((line) => line.includes('2) メールアドレスとパスワード')));
  assert.deepEqual(authCalls, [undefined]);
});

test('login prompt collects an email and hidden password for LINEJS', async () => {
  const prompts = [];
  const inputs = ['2', ' user@example.com '];
  const authCalls = [];
  ui.out = () => {};
  ui.input = async (prompt) => {
    prompts.push(prompt);
    return inputs.shift();
  };
  ui.hidden = async (prompt) => {
    prompts.push(prompt);
    return 'secret-password';
  };
  const auth = { async loginFresh(options) { authCalls.push(options); } };

  await promptLogin(auth);

  assert.deepEqual(authCalls, [{
    email: 'user@example.com',
    password: 'secret-password',
  }]);
  assert.ok(prompts.some((prompt) => prompt.includes('メールアドレス')));
  assert.ok(prompts.some((prompt) => prompt.includes('表示されません')));
});

test('login prompt rejects an invalid method before authenticating', async () => {
  ui.out = () => {};
  ui.input = async () => '3';
  const auth = { async loginFresh() { assert.fail('must not authenticate'); } };

  await assert.rejects(() => promptLogin(auth), /1 または 2/);
});
