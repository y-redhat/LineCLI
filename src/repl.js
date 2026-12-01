import readline from 'node:readline';
import { ui, ascii } from './ui.js';
import { db } from './db.js';

export function startRepl({ auth, oc, supervisor }) {
  ascii();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'linecli> ' });
  rl.prompt();
  rl.on('line', async (line) => {
    const parts = line.trim().match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
    const [cmd, ...args] = parts.map((x) => x.replace(/^"|"$/g, ''));
    try {
      if (!cmd) {}
      else if (cmd === 'exit' || cmd === 'quit') rl.close();
      else if (cmd === 'help') ui.out('chats | chat <name|mid> | members <name|mid> [limit] | kick <chat> <member name|MID|ALL> | leave-chat <chat> | delete-chat <chat> | leave-square <chat> | delete-square <chat> | send <name|mid> <text> [count] [interval] [concurrency] [--E] | note <name|mid> <text> [--E] | logs <name|mid> [limit] | listen | listen-stop | probe <square|chat|message> | purge [chat|mid]');
      else if (cmd === 'chats') ui.out((await oc.listChats(auth.client)).map((x) => `${x.name}  ${x.mid}`).join('\n'));
      else if (cmd === 'chat') ui.ok(`${(await oc.getChat(auth.client, args[0])).name}`);
      else if (cmd === 'members') ui.out((await oc.members(auth.client, args[0], { limit: +(args[1] ?? 200) })).map((m) => `${m.name}  ${m.mid}`).join('\n'));
      else if (cmd === 'kick') await oc.kick(auth.client, args[0], args[1]);
      else if (['leave-chat', 'delete-chat', 'leave-square', 'delete-square'].includes(cmd)) {
        await oc.removeChat(auth.client, args[0], { action: cmd });
      }
      else if (cmd === 'send') {
        const parsed = oc.parseSendArgs(args);
        await oc.sendScheduled(auth.client, parsed.nameOrMid, parsed.text, parsed.options);
      }
      else if (cmd === 'note') {
        const parsed = oc.parseNoteArgs(args);
        await oc.createNote(auth.client, parsed.nameOrMid, parsed.text, { easterEgg: parsed.easterEgg });
      }
      else if (cmd === 'logs') {
        const r = await oc.resolveChat(auth.client, args[0]);
        ui.out(oc.logs(r.mid, +(args[1] ?? 50)).map((m) => `${new Date(m.ts).toISOString()}  ${m.from ?? ''}  ${m.text}`).join('\n'));
      } else if (cmd === 'listen') { supervisor.start(); ui.ok('受信開始'); }
      else if (cmd === 'listen-stop') supervisor.stop();
      else if (cmd === 'probe') await oc.probe(auth.client, args[0] ?? 'square');
      else if (cmd === 'purge') ui.ok(`削除件数: ${db.purge(args[0] || null)}`);
      else throw new Error('不明なコマンド。help を参照してください');
    } catch (e) { ui.err(e?.message ?? String(e)); }
    rl.prompt();
  });
  rl.on('close', async () => {
    supervisor.stop();
    await auth.flush();
    await db.flush();
  });
}
