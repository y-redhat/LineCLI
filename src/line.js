import { ui } from './ui.js';
import { db } from './db.js';
import { readValue, midStr, prepareOutgoingText } from './oc.js';

const msg = (e) => String(e?.message ?? e);

export function startGlobal(client, { onMessage, storeMessages = true } = {}) {
  let started = false;
  let bound = false;
  let ac = null;
  async function handleMessage(m) {
    if (!started) return;
    try {
      if (storeMessages) {
        db.store({
          chat: midStr(readValue(m, 'to')),
          from: midStr(readValue(m, 'from')),
          text: String(readValue(m, 'text') ?? ''),
          ts: Date.now(),
        });
      }
      await onMessage?.(m);
    } catch (e) { ui.err(`square:message: ${msg(e)}`); }
  }
  return {
    start() {
      if (started) return;
      started = true;
      ac = new AbortController();
      if (!bound) {
        client.on('square:message', handleMessage);
        bound = true;
      }
      const activeController = ac;
      const r = client.listen({ talk: false, square: true, signal: activeController.signal });
      if (r && typeof r.catch === 'function') {
        r.catch((e) => {
          if (!activeController.signal.aborted) ui.err('listen: ' + msg(e));
        });
      }
    },
    stop() { ac?.abort(); started = false; },
    get running() { return started; },
  };
}

export function createListenSupervisor(client, { onMessage, storeMessages = true } = {}) {
  return startGlobal(client, { onMessage, storeMessages });
}

export function createChatSupervisor(chat, { onMessage, label, storeMessages = true } = {}) {
  let state = 'idle';
  let ac = null;
  let retry = 0;
  let bound = false;
  let generation = 0;
  const mid = midStr(readValue(chat, 'mid'));
  const name = label ?? String(readValue(chat, 'name') ?? mid ?? 'chat');

  function bindOnce() {
    if (bound) return;
    bound = true;
    chat.on('message', async (m) => {
      if (state !== 'running') return;
      try {
        if (storeMessages) {
          db.store({
            chat: midStr(readValue(m, 'to')) ?? mid,
            from: midStr(readValue(m, 'from')),
            text: String(readValue(m, 'text') ?? ''),
            ts: Date.now(),
          });
        }
        await onMessage?.(m);
      } catch (e) { ui.err(`[${name}] message: ${msg(e)}`); }
    });
  }

  async function loop(runId) {
    while (state === 'running' && runId === generation) {
      const activeController = new AbortController();
      ac = activeController;
      const startedAt = Date.now();
      try {
        bindOnce();
        await chat.listen({ signal: activeController.signal, onError: (e) => ui.err(`[${name}] stream: ${msg(e)}`) });
        if (state !== 'running' || runId !== generation) break;
        ui.warn(`[${name}] listen 終了 → 再接続します`);
      } catch (e) {
        if (state !== 'running' || runId !== generation || activeController.signal.aborted) break;
        ui.err(`[${name}] listen: ${msg(e)}`);
      }
      if (state !== 'running' || runId !== generation) break;
      if (Date.now() - startedAt > 30_000) retry = 0;
      retry = Math.min(retry + 1, 6);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (retry - 1)));
    }
  }

  return {
    start() {
      if (state === 'running') return;
      state = 'running';
      const runId = ++generation;
      bindOnce();
      loop(runId);
    },
    stop() { state = 'idle'; generation++; ac?.abort(); },
    get running() { return state === 'running'; },
  };
}

function splitHumanReply(text, { maxMessages, maxMessageLength }) {
  const segmenter = new Intl.Segmenter('ja', { granularity: 'sentence' });
  const messages = [];
  let current = '';
  let currentLength = 0;
  for (const line of text.split(/\n+/)) {
    const sentences = [...segmenter.segment(line)]
      .map(({ segment }) => segment.trim())
      .filter(Boolean);
    for (const sentence of sentences) {
      const graphemes = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(sentence)]
        .map(({ segment }) => segment);
      for (let index = 0; index < graphemes.length; index += maxMessageLength) {
        const partGraphemes = graphemes.slice(index, index + maxMessageLength);
        const part = partGraphemes.join('');
        if (current && currentLength + partGraphemes.length > maxMessageLength) {
          messages.push(current);
          current = '';
          currentLength = 0;
        }
        current += part;
        currentLength += partGraphemes.length;
        if (currentLength >= maxMessageLength) {
          messages.push(current);
          current = '';
          currentLength = 0;
        }
      }
      if (current) {
        messages.push(current);
        current = '';
        currentLength = 0;
      }
    }
  }
  if (current) messages.push(current);
  if (messages.length <= maxMessages) return messages;
  const graphemes = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)]
    .map(({ segment }) => segment);
  return Array.from({ length: maxMessages }, (_, index) =>
    graphemes.slice(index * maxMessageLength, (index + 1) * maxMessageLength).join(''))
    .filter(Boolean);
}

export function makeBotHandler(client, callAI, {
  cooldownMs = 180_000,
  allowChats = null,
  activity = 'normal',
  style = 'default',
  humanlike = false,
  passiveChance = 0.25,
  random = Math.random,
} = {}) {
  const pending = new Set();
  let lastPassiveReply = 0;
  return async (m) => {
    if (await readValue(m, 'isMyMessage')) return;
    const chat = midStr(readValue(m, 'to'));
    if (allowChats && !allowChats.includes(chat)) return;
    const text = readValue(m, 'text');
    if (typeof text !== 'string' || !text.trim()) return;
    const mentions = readValue(m, 'getMentions') ?? [];
    const myMid = midStr(readValue(client.base?.profile ?? client.profile, 'mid'));
    const mentioned = !!myMid && mentions.some((target) =>
      target?.all !== true && midStr(target?.mid ?? target) === myMid);
    const isReply = !!readValue(m, 'getReplyTarget');
    const triggered = mentioned || isReply;
    if (!chat || pending.has(chat)) return;
    if (!triggered) {
      if (activity === 'quiet' || Date.now() - lastPassiveReply < cooldownMs) return;
      if (activity === 'active' && random() >= passiveChance) return;
      if (activity === 'active') lastPassiveReply = Date.now();
    }
    pending.add(chat);
    try {
      const decision = await callAI(text, { triggered, chat, activity, style, humanlike });
      const replyText = typeof decision === 'string'
        ? decision
        : decision?.relevant === true ? decision.reply : '';
      const maxLines = style === 'long' ? 10 : humanlike ? 5 : style === 'short' ? 2 : 3;
      const boundedReply = String(replyText).split('\n').slice(0, maxLines).join('\n').trim();
      if (!boundedReply) return;
      if (typeof m.reply !== 'function') throw new Error('message.reply が見つかりません');
      const maxGraphemes = style === 'long' ? 800 : style === 'short' ? 80 : 160;
      const limitedReply = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(boundedReply)]
        .map(({ segment }) => segment)
        .slice(0, humanlike ? maxGraphemes * (style === 'long' ? 5 : 3) : maxGraphemes)
        .join('');
      if (humanlike) {
        const messages = splitHumanReply(limitedReply, {
          maxMessages: style === 'long' ? 5 : 3,
          maxMessageLength: style === 'short' ? 80 : 160,
        });
        for (const message of messages) await m.reply(message);
      } else {
        await m.reply(prepareOutgoingText(limitedReply));
      }
      if (!triggered && activity !== 'active') lastPassiveReply = Date.now();
    } finally {
      pending.delete(chat);
    }
  };
}
