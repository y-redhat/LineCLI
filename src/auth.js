import { Client } from '@evex-dev/linejs';
import { BaseClient } from '@evex-dev/linejs/base';
import { FileStorage } from '@evex-dev/linejs/storage';
import { cfg, FILES } from './config.js';
import { ui } from './ui.js';

const msg = (e) => String(e?.message ?? e);

export class Auth {
  constructor() {
    cfg.ensure();
    this.storage = new FileStorage(FILES.storage);
    this.base = new BaseClient({ device: 'DESKTOPWIN', storage: this.storage });
    this.client = null;
    this.pendingSave = Promise.resolve();
    this.loginEventsBound = false;
    this.base.on('update:authtoken', (t) => {
      try { this.base.authToken = t; } catch {}
      this.pendingSave = this.pendingSave
        .then(() => this.storage.set('.auth', t))
        .catch((e) => ui.err('authToken保存失敗: ' + msg(e)));
    });
  }

  _bindLoginEvents() {
    if (this.loginEventsBound) return;
    this.loginEventsBound = true;
    this.base.on('qrcall', (url) => ui.qr(url));
    this.base.on('pincall', (pin) => ui.pin(pin));
  }

  _wrap() {
    this.client = new Client(this.base);
    return this.client;
  }

  async restore() {
    let cached;
    try { cached = await this.storage.get('.auth'); }
    catch (e) { return { ok: false, reason: 'STORAGE_CORRUPT', detail: msg(e) }; }
    if (typeof cached !== 'string' || !cached) return { ok: false, reason: 'NO_TOKEN' };
    try {
      this.base.authToken = cached;
      await this.base.loginProcess.login({ authToken: cached });
      this._wrap();
      return { ok: true };
    } catch (e) {
      const m = msg(e);
      return { ok: false, reason: /expired|invalid|unauthorized|401/i.test(m) ? 'TOKEN_EXPIRED' : 'LOGIN_FAILED', detail: m };
    }
  }

  async loginFresh({ email, password } = {}) {
    this._bindLoginEvents();
    if ((email && !password) || (!email && password)) {
      throw new Error('メールアドレスとパスワードの両方を入力してください');
    }
    if (email) {
      await this.base.loginProcess.login({ email, password });
    } else {
      await this.base.loginProcess.login({});
    }
    this._wrap();
    await this.flush();
    return { ok: true };
  }

  async flush() { await this.pendingSave; }
  get mid() { return this.base.profile?.mid ?? null; }
}
