import readline from 'node:readline';
import packageJson from '../package.json' with { type: 'json' };

export const ui = {
  out: (s = '') => process.stdout.write(s + '\n'),
  err: (s) => process.stderr.write('\x1b[31m✗ ' + s + '\x1b[0m\n'),
  ok: (s) => process.stdout.write('\x1b[32m✓ ' + s + '\x1b[0m\n'),
  warn: (s) => process.stdout.write('\x1b[33m⚠ ' + s + '\x1b[0m\n'),
  qr: (url) => ui.out('\n[QR] 以下のURLをLINEでスキャン:\n' + url),
  pin: (pin) => ui.out('\n[PIN] ' + pin + '\n'),
  async hidden(prompt) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const muted = { on: false };
    rl._writeToOutput = (s) => { if (!muted.on) process.stdout.write(s); };
    try {
      return await new Promise((resolve) => {
        rl.question(prompt, (v) => { muted.on = false; resolve(v); });
        muted.on = true;
      });
    } finally {
      rl.close();
      process.stdout.write('\n');
    }
  },
  async input(prompt) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await new Promise((resolve) => rl.question(prompt, resolve));
    } finally { rl.close(); }
  },
  async confirm(msg) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const a = await new Promise((r) => rl.question(msg + ' (y/N) ', r));
      return /^y(es)?$/i.test(a.trim());
    } finally { rl.close(); }
  },
  async confirmText(prompt, expected) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await new Promise((resolve) => rl.question(`${prompt}\n> `, resolve));
      return answer === expected;
    } finally { rl.close(); }
  },
};

export function ascii() {
  ui.out('\x1b[1;36m' + [
    '  _     ___ _   _ _____   ____ _     ___ ',
    ' | |   |_ _| \\ | | ____| / ___| |   |_ _|',
    ' | |    | ||  \\| |  _|  | |    | |    | |',
    ' | |___ | || |\\  | |___ | |___ | |___ | |',
    ' |_____|___|_| \\_|_____| \\____|_____|___|',
    '             made by y-redhat',
  ].join('\n') + '\x1b[0m');
  ui.out(`  LINECLI  v${packageJson.version}  (linejs 3.6.12 / Termux)\n`);
}
