import { ui } from './ui.js';
import { db } from './db.js';
import { readValue, midStr } from './oc.js';

const msg = (e) => String(e?.message ?? e);

export function startGlobal(client, { onMessage } = {}) {
  let started = false;
  let ac = null;
  return {
    start() {
      if (started) return;
      started = true;
      ac = new AbortController();
      client.on('square:message', async (m) => {
        try {
          db.store({
            chat: midStr(readValue(m, 'to')),
            from: midStr(readValue(m, 'from')),
            text: String(readValue(m, 'text') ?? ''),
            ts: Date.now(),
          });
          await onMessage?.(m);
        } catch (e) { ui.err(`square:message: ${msg(e)}`); }
      });
      const r = client.listen({ talk: false, square: true, signal: ac.signal });
      if (r && typeof r.catch === 'function') r.catch((e) => ui.err('listen: ' + msg(e)));
    },
    stop() { ac?.abort(); started = false; },
    get running() { return started; },
  };
}

export function createListenSupervisor(client, { onMessage } = {}) {
  return startGlobal(client, { onMessage });
}

export function createChatSupervisor(chat, { onMessage, label } = {}) {
  let state = 'idle';
  let ac = null;
  let retry = 0;
  let bound = false;
  const mid = midStr(readValue(chat, 'mid'));
  const name = label ?? String(readValue(chat, 'name') ?? mid ?? 'chat');

  function bindOnce() {
    if (bound) return;
    bound = true;
    chat.on('message', async (m) => {
      try {
        db.store({
          chat: midStr(readValue(m, 'to')) ?? mid,
          from: midStr(readValue(m, 'from')),
          text: String(readValue(m, 'text') ?? ''),
          ts: Date.now(),
        });
        await onMessage?.(m);
      } catch (e) { ui.err(`[${name}] message: ${msg(e)}`); }
    });
  }

  async function loop() {
    while (state === 'running') {
      ac = new AbortController();
      const startedAt = Date.now();
      try {
        bindOnce();
        await chat.listen({ signal: ac.signal, onError: (e) => ui.err(`[${name}] stream: ${msg(e)}`) });
        if (state !== 'running') break;
        ui.warn(`[${name}] listen 終了 → 再接続します`);
      } catch (e) {
        if (state !== 'running' || ac.signal.aborted) break;
        ui.err(`[${name}] listen: ${msg(e)}`);
      }
      if (state !== 'running') break;
      if (Date.now() - startedAt > 30_000) retry = 0;
      retry = Math.min(retry + 1, 6);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (retry - 1)));
    }
  }

  return {
    start() { if (state === 'running') return; state = 'running'; bindOnce(); loop(); },
    stop() { state = 'idle'; ac?.abort(); },
    get running() { return state === 'running'; },
  };
}

export function makeBotHandler(client, callAI, { cooldownMs = 8000, allowChats = null } = {}) {
  const cooldown = new Map();
  return async (m) => {
    if (typeof m.isMyMessage === 'function' && await m.isMyMessage()) return;
    const chat = midStr(readValue(m, 'to'));
    if (allowChats && !allowChats.includes(chat)) return;
    const mentions = typeof m.getMentions === 'function' ? m.getMentions() ?? [] : [];
    const reply = typeof m.getReplyTarget === 'function' ? m.getReplyTarget() : null;
    const myMid = midStr(client.base?.profile?.mid ?? client.profile?.mid);
    const toMe = mentions.some((t) => midStr(t?.mid ?? t) === myMid || t === 'all') || !!reply;
    if (!toMe) return;
    const last = cooldown.get(chat) ?? 0;
    if (Date.now() - last < cooldownMs) return;
    cooldown.set(chat, Date.now());
    const text = readValue(m, 'text') ?? '';
    const replyText = await callAI(text);
    if (replyText && typeof m.reply === 'function') await m.reply(replyText.slice(0, 120));
  };
}
