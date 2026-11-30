#!/usr/bin/env node
import { Auth } from '../src/auth.js';
import { db } from '../src/db.js';
import { ui, ascii } from '../src/ui.js';
import { createListenSupervisor } from '../src/line.js';
import * as oc from '../src/oc.js';

const auth = new Auth();
let supervisor = null;
let shuttingDown = false;

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { supervisor?.stop(); await auth.flush(); await db.flush(); } catch {}
  process.exitCode = code;
  setTimeout(() => process.exit(code), 200).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function loginFresh() {
  ui.out('ログイン方法を選択してください:');
  ui.out('  1) QRコード（推奨）');
  ui.out('  2) メールアドレスとパスワード');
  const method = (await ui.input('選択 [1/2、既定: 1]: ')).trim();
  if (!method || method === '1') return auth.loginFresh();
  if (method !== '2') throw new Error('1 または 2 を選択してください');

  const email = (await ui.input('メールアドレス: ')).trim();
  if (!email) throw new Error('メールアドレスが空です');
  let password = await ui.hidden('パスワード（入力内容は表示されません）: ');
  if (!password) throw new Error('パスワードが空です');
  try {
    return await auth.loginFresh({ email, password });
  } finally {
    password = '';
  }
}

async function run(cmd, args) {
  const client = auth.client;
  if (cmd === 'probe') return oc.probe(client, args[0]);
  if (cmd === 'chats') {
    const chats = await oc.listChats(client);
    ui.out(chats.map((x) => `${x.name}  ${x.mid}`).join('\n'));
    return;
  }
  if (cmd === 'chat') {
    const c = await oc.getChat(client, args[0]);
    ui.ok(`${c.name}  ${c.mid}`);
    return;
  }
  if (cmd === 'send') {
    return oc.sendScheduled(client, args[0], args[1], {
      count: +(args[2] ?? 1),
      interval: +(args[3] ?? 300),
      concurrency: +(args[4] ?? 4),
    });
  }
  if (cmd === 'members') {
    const list = await oc.members(client, args[0], { limit: +(args[1] ?? 200) });
    ui.out(list.map((m) => `${m.name}  ${m.mid}${m.role ? '  ' + m.role : ''}`).join('\n'));
    return;
  }
  if (cmd === 'kick') return oc.kick(client, args[0], args[1]);
  if (['leave-chat', 'delete-chat', 'leave-square', 'delete-square'].includes(cmd)) {
    return oc.removeChat(client, args[0], { action: cmd });
  }
  if (cmd === 'logs') {
    const r = await oc.resolveChat(client, args[0]);
    const list = oc.logs(r.mid, +(args[1] ?? 50));
    ui.out(list.map((m) => `${new Date(m.ts).toISOString()}  ${m.from ?? ''}  ${m.text}`).join('\n'));
    return;
  }
  if (cmd === 'listen') {
    supervisor = createListenSupervisor(client);
    supervisor.start();
    ui.ok('受信開始（Ctrl+Cで終了）');
    await new Promise(() => {});
  }
  throw new Error('不明なコマンド: ' + cmd);
}

async function main() {
  ascii();
  const r = await auth.restore();
  if (!r.ok) {
    if (r.reason === 'NO_TOKEN') ui.warn('初回ログインが必要です');
    else ui.err(`復元失敗 [${r.reason}] ${r.detail ?? ''}`);
    await loginFresh();
  }
  ui.ok('認証完了');

  const [cmd, ...args] = process.argv.slice(2);
  if (cmd) {
    try { await run(cmd, args); await shutdown(0); }
    catch (e) { ui.err(e?.message ?? String(e)); await shutdown(1); }
  } else {
    const { startRepl } = await import('../src/repl.js');
    startRepl({ auth, oc, supervisor: createListenSupervisor(auth.client) });
  }
}

main().catch((e) => {
  ui.err(e?.message ?? String(e));
  shutdown(1);
});
