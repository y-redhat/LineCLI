import { cfg, writeJ, readJ } from './config.js';
import path from 'node:path';

const DB = path.join(cfg.DIR, 'messages.json');

export const db = {
  _cache: null,
  _timer: null,
  _pending: 0,
  _load() { return this._cache ??= readJ(DB, { messages: [] }); },
  _prune(data) {
    const s = cfg.settings();
    const cutoff = Date.now() - s.retentionDays * 86400_000;
    data.messages = data.messages.filter((x) => x.ts >= cutoff).slice(-s.maxMessages);
  },
  store(m) {
    const data = this._load();
    data.messages.push({ ...m, ts: m.ts ?? Date.now() });
    this._prune(data);
    this._pending++;
    if (this._pending >= 50) this.flush();
    else if (!this._timer) this._timer = setTimeout(() => this.flush(), 2000);
  },
  query(chatMid, limit = 50) {
    return this._load().messages.filter((m) => m.chat === chatMid).slice(-limit);
  },
  purge(chatMid) {
    const data = this._load();
    const before = data.messages.length;
    data.messages = chatMid ? data.messages.filter((m) => m.chat !== chatMid) : [];
    writeJ(DB, data);
    return before - data.messages.length;
  },
  async flush() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this._pending = 0;
    if (this._cache) writeJ(DB, this._cache);
  },
};
