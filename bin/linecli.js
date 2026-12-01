#!/usr/bin/env node
import { Auth } from '../src/auth.js';
import { db } from '../src/db.js';
import { ui, ascii } from '../src/ui.js';
import { promptEmailLogin, promptLogin } from '../src/login.js';
import { createListenSupervisor } from '../src/line.js';
import { cfg } from '../src/config.js';
import { parseAICommandArgs, parseAIBotArgs, runAICommand, startAIChatbot } from '../src/ai.js';
import { parseFlowCommandArgs, runFlowFile } from '../src/flow.js';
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
    const parsed = oc.parseSendArgs(args);
    return oc.sendScheduled(client, parsed.nameOrMid, parsed.text, parsed.options);
  }
  if (cmd === 'note') {
    const parsed = oc.parseNoteArgs(args);
    return oc.createNote(client, parsed.nameOrMid, parsed.text, { easterEgg: parsed.easterEgg });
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
  if (cmd === 'ai') {
    const result = await runAICommand(client, args);
    ui.out(result);
    return;
  }
  if (cmd === 'aibot') {
    const parsed = parseAIBotArgs(args);
    supervisor = await startAIChatbot(client, parsed.nameOrMid, { model: parsed.model });
    if (supervisor) await new Promise(() => {});
    return;
  }
  if (cmd === 'flow') {
    const parsed = parseFlowCommandArgs(args);
    supervisor = await runFlowFile(client, parsed.filename, { model: parsed.model });
    if (supervisor) await new Promise(() => {});
    return;
  }
  throw new Error('不明なコマンド: ' + cmd);
}

async function main() {
  ascii();
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'groq-key') {
    try {
      if (args.length > 1 || (args.length === 1 && args[0] !== '--clear')) {
        throw new Error('使用方法: linecli groq-key [--clear]');
      }
      if (args[0] === '--clear') {
        cfg.deleteKey('groq');
        ui.ok('Groq APIキーを削除しました');
      } else {
        const key = (await ui.hidden('Groq APIキー（入力内容は表示されません）: ')).trim();
        if (!key) throw new Error('APIキーが空です');
        cfg.setKey('groq', key);
        ui.ok('Groq APIキーを保存しました');
      }
    } catch (e) {
      ui.err(e?.message ?? String(e));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'ai') {
    try {
      const parsed = parseAICommandArgs(args);
      if (parsed.high || parsed.listModels || !parsed.request) {
        ui.out(await runAICommand(null, args));
        return;
      }
    } catch (e) {
      ui.err(e?.message ?? String(e));
      process.exitCode = 1;
      return;
    }
  }
  if (cmd === 'login') {
    try {
      if (args[0] === '--email') await promptEmailLogin(auth);
      else if (args.length) throw new Error('使用方法: linecli login [--email]');
      else await promptLogin(auth);
      ui.ok('認証完了');
      await shutdown(0);
    } catch (e) {
      ui.err(e?.message ?? String(e));
      await shutdown(1);
    }
    return;
  }

  const r = await auth.restore();
  if (!r.ok) {
    if (r.reason === 'NO_TOKEN') ui.warn('初回ログインが必要です');
    else ui.err(`復元失敗 [${r.reason}] ${r.detail ?? ''}`);
    await promptLogin(auth);
  }
  ui.ok('認証完了');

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
