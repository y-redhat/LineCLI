import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DIR = path.join(os.homedir(), '.line-cli');
export const FILES = {
  keys: path.join(DIR, 'keys.json'),
  settings: path.join(DIR, 'settings.json'),
  chats: path.join(DIR, 'chats.json'),
  storage: path.join(DIR, 'linejs-storage.json'),
  tools: path.join(DIR, 'tools'),
  logs: path.join(DIR, 'logs'),
};
export const PROVIDERS = ['gemini', 'gpt', 'deepseek', 'groq', 'grok', 'kimi', 'nvidia'];

function ensure() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(FILES.tools, { recursive: true, mode: 0o700 });
  fs.mkdirSync(FILES.logs, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(DIR, 0o700); } catch {}
}

export function writeJ(file, obj) {
  ensure();
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

export function readJ(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`設定ファイル破損: ${path.basename(file)} (${e.message})`);
  }
}

export const cfg = {
  DIR,
  FILES,
  ensure,
  writeJ,
  readJ,
  setKey(p, key) {
    const k = readJ(FILES.keys, {});
    k[p] = { key, updatedAt: Date.now() };
    writeJ(FILES.keys, k);
  },
  deleteKey(p) {
    const k = readJ(FILES.keys, {});
    delete k[p];
    writeJ(FILES.keys, k);
  },
  getKey(p) { return readJ(FILES.keys, {})[p]?.key ?? null; },
  listKeys() { return readJ(FILES.keys, {}); },
  settings() { return readJ(FILES.settings, { retentionDays: 14, maxMessages: 5000 }); },
  saveSettings(s) { writeJ(FILES.settings, s); },
  chatCache() { return readJ(FILES.chats, {}); },
  saveChatCache(c) { writeJ(FILES.chats, c); },
};
