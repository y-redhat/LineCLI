import { randomInt } from 'node:crypto';
import { cfg } from './config.js';
import { ui } from './ui.js';
import { db } from './db.js';

export function readValue(obj, key) {
  const v = obj?.[key];
  return typeof v === 'function' ? v.call(obj) : v;
}

export function midStr(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return v.id ?? v.mid ?? v.toString?.() ?? null;
  return String(v);
}

const chatMid = (c) => midStr(readValue(c, 'mid') ?? readValue(c, 'squareChatMid'));
const chatName = (c) => String(readValue(c, 'name') ?? '');
const msg = (e) => String(e?.message ?? e);

const SECURITY_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-+=?';
const SECURITY_CODE_SPECIALS = '!@#$%^&*_-+=?';
let previousSecurityCode = null;

function createSecurityCode() {
  let code;
  do {
    code = Array.from(
      { length: 20 },
      () => SECURITY_CODE_ALPHABET[randomInt(SECURITY_CODE_ALPHABET.length)],
    ).join('');
  } while (
    code === previousSecurityCode ||
    ![...code].some((character) => SECURITY_CODE_SPECIALS.includes(character))
  );
  previousSecurityCode = code;
  return code;
}

function scrambleText(text) {
  const segments = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)]
    .map(({ segment }) => segment);
  const original = segments.join('');

  for (let i = segments.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [segments[i], segments[j]] = [segments[j], segments[i]];
  }

  if (segments.length > 1 && segments.join('') === original) {
    const firstDifferent = segments.findIndex((segment) => segment !== segments[0]);
    if (firstDifferent > 0) {
      [segments[0], segments[firstDifferent]] = [segments[firstDifferent], segments[0]];
    }
  }
  return segments.join('');
}

export function prepareOutgoingText(text, { easterEgg = false } = {}) {
  const body = easterEgg ? scrambleText(text) : text;
  return `${body}\n[SEC:${createSecurityCode()}]`;
}

function extractEasterEgg(args) {
  const optionIndexes = args
    .map((arg, index) => arg === '--E' && index >= 2 ? index : -1)
    .filter((index) => index !== -1);
  if (args.length > 2 && args.slice(0, 2).includes('--E')) {
    throw new Error('--Eは本文の後ろに指定してください');
  }
  if (optionIndexes.length > 1 || (optionIndexes.length === 1 && optionIndexes[0] !== args.length - 1)) {
    throw new Error('--Eはコマンド末尾に1回だけ指定できます');
  }
  const easterEgg = optionIndexes.length === 1;
  return { args: easterEgg ? args.slice(0, -1) : args, easterEgg };
}

export function parseSendArgs(args) {
  const parsed = extractEasterEgg(args);
  if (parsed.args.length > 5) throw new Error('send の引数が多すぎます');
  return {
    nameOrMid: parsed.args[0],
    text: parsed.args[1],
    options: {
      count: +(parsed.args[2] ?? 1),
      interval: +(parsed.args[3] ?? 300),
      concurrency: +(parsed.args[4] ?? 4),
      easterEgg: parsed.easterEgg,
    },
  };
}

export function parseNoteArgs(args) {
  const parsed = extractEasterEgg(args);
  if (parsed.args.length !== 2) throw new Error('使用方法: note <チャット名またはMID> <本文> [--E]');
  return {
    nameOrMid: parsed.args[0],
    text: parsed.args[1],
    easterEgg: parsed.easterEgg,
  };
}

export async function fetchChats(client) {
  if (typeof client.fetchJoinedSquareChats === 'function') {
    return client.fetchJoinedSquareChats();
  }
  throw new Error('fetchJoinedSquareChats が見つかりません。linecli probe square を実行してください');
}

export async function listChats(client) {
  const chats = await fetchChats(client);
  const seen = new Set();
  return chats.map((c) => ({ mid: chatMid(c), name: chatName(c), chat: c }))
    .filter((x) => x.mid && !seen.has(x.mid) && seen.add(x.mid));
}

export async function resolveChat(client, nameOrMid) {
  const chats = await fetchChats(client);
  const exact = chats.find((c) => chatMid(c) === nameOrMid || chatName(c) === nameOrMid);
  if (exact) return { mid: chatMid(exact), name: chatName(exact), chat: exact };
  const partial = chats.filter((c) => chatName(c).includes(nameOrMid));
  if (partial.length === 1) return { mid: chatMid(partial[0]), name: chatName(partial[0]), chat: partial[0] };
  if (partial.length > 1) {
    throw new Error(`名前が曖昧です（${partial.length}件）:\n` + partial.map((c) => `  ${chatName(c)}  ${chatMid(c)}`).join('\n'));
  }
  throw new Error(`チャットが見つかりません: ${nameOrMid}（linecli chats で一覧確認）`);
}

export async function getChat(client, nameOrMid) {
  const r = await resolveChat(client, nameOrMid);
  if (typeof client.getSquareChat === 'function') {
    const fresh = await client.getSquareChat(r.mid);
    return { mid: chatMid(fresh) ?? r.mid, name: chatName(fresh) || r.name, chat: fresh };
  }
  return r;
}

export async function members(client, nameOrMid, { limit = 200 } = {}) {
  limit = Number(limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit は 1〜1000 の整数');
  const r = await getChat(client, nameOrMid);
  if (typeof r.chat?.getMembers !== 'function') throw new Error('getMembers が未実装。linecli probe chat を実行してください');
  const list = await r.chat.getMembers();
  return list.slice(0, limit).map((m) => ({
    mid: midStr(m.squareMemberMid ?? m.mid),
    name: m.displayName ?? m.name ?? '(unknown)',
    role: m.role ?? m.squareMemberRole ?? null,
    raw: m,
  }));
}

export function logs(chatMid, limit = 50) { return db.query(chatMid, limit); }

export async function sendScheduled(client, nameOrMid, text, {
  count = 1,
  interval = 300,
  concurrency = 4,
  easterEgg = false,
} = {}) {
  count = Number(count); interval = Number(interval); concurrency = Number(concurrency);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('count は 1〜100 の整数');
  if (!Number.isFinite(interval) || interval < 0 || interval > 600_000) throw new Error('interval は 0〜600000ms');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('concurrency は 1〜16');
  if (typeof text !== 'string' || !text.length) throw new Error('本文が空です');
  const r = await getChat(client, nameOrMid);
  if (!r.chat || typeof r.chat.sendMessage !== 'function') throw new Error('sendMessage が見つかりません');
  if (count > 1 || interval === 0) {
    ui.warn(`「${r.name}」へ ${count} 件 / interval ${interval}ms。連続送信はBANリスクがあります。`);
    if (!await ui.confirm('実行しますか?')) return { sent: 0 };
  }
  let sent = 0, failed = 0, consecutive = 0, i = 0, aborted = false;
  const startedAt = Date.now();
  const attempt = async (idx) => {
    if (aborted) return;
    try {
      await r.chat.sendMessage(prepareOutgoingText(text, { easterEgg }));
      sent++;
      consecutive = 0;
    }
    catch (e) {
      failed++; consecutive++;
      ui.err(`send#${idx}: ${msg(e)}`);
      if (consecutive >= 5) {
        aborted = true;
        ui.err('5連続失敗のため中断（認証切れ/レート制限の可能性）');
      }
    }
  };
  if (interval === 0) {
    const workers = Array.from({ length: Math.min(concurrency, count) }, async () => {
      while (i < count && !aborted) await attempt(i++);
    });
    await Promise.all(workers);
  } else {
    for (; i < count && !aborted; i++) {
      await attempt(i);
      if (i < count - 1 && !aborted) await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }
  const ms = Date.now() - startedAt;
  ui.ok(`送信完了: 成功 ${sent} / 失敗 ${failed} / ${ms}ms${aborted ? '（中断）' : ''}`);
  return { sent, failed, ms, aborted };
}

export async function createNote(client, nameOrMid, text, { easterEgg = false } = {}) {
  if (typeof text !== 'string' || !text.length) throw new Error('本文が空です');
  const base = client.base ?? client;
  if (!base.profile?.mid) {
    throw new Error('LINEJSプロフィールMIDが未取得のためノートを作成できません。getProfileの確認が成功してから再試行してください');
  }
  const resolved = await resolveChat(client, nameOrMid);
  const service = squareService(client);
  assertServiceMethod(service, 'getSquareChat');
  const squareChatResponse = await service.getSquareChat({ squareChatMid: resolved.mid });
  const squareMid = midStr(squareChatResponse?.squareChat?.squareMid);
  if (!squareMid) throw new Error('SquareChatからOpenChatのSquare MIDを取得できませんでした');

  if (typeof base.timeline?.createPost !== 'function') {
    throw new Error('LINEJS Timeline.createPost が見つかりません');
  }
  const result = await base.timeline.createPost({
    homeId: squareMid,
    text: prepareOutgoingText(text, { easterEgg }),
  });
  if (!result || typeof result !== 'object') {
    throw new Error('ノート作成APIから有効な応答を取得できませんでした');
  }
  if (typeof result.code === 'number' && result.code !== 0) {
    throw new Error(`ノート作成に失敗しました [${result.code}]: ${result.message ?? '詳細なし'}`);
  }
  ui.ok(`OpenChatノートを作成しました: ${resolved.name}`);
  return { ok: true, squareMid };
}

function squareService(client) {
  const service = (client.base ?? client).square;
  if (!service) throw new Error('SquareService が見つかりません');
  return service;
}

function assertServiceMethod(service, name) {
  if (typeof service[name] !== 'function') {
    throw new Error(`linejs 3.6.12 の SquareService.${name} が見つかりません`);
  }
}

function requireRevision(value, label) {
  if (value === undefined || value === null) throw new Error(`${label} のrevisionを取得できませんでした`);
  return value;
}

function memberMid(member) {
  return midStr(member.squareMemberMid ?? member.mid);
}

export async function kick(client, nameOrMid, target) {
  const resolved = await getChat(client, nameOrMid);
  if (typeof resolved.chat?.getMembers !== 'function') throw new Error('getMembers が見つかりません');
  const list = (await resolved.chat.getMembers()).map((member) => ({
    mid: memberMid(member),
    name: member.displayName ?? member.name ?? '(unknown)',
    role: member.role ?? member.squareMemberRole ?? null,
    raw: member,
  }));
  const selfResponse = await squareService(client).getSquareChat({ squareChatMid: resolved.mid });
  const selfMid = midStr(selfResponse.squareChatMember?.squareMemberMid);
  if (!selfMid) throw new Error('自分のSquareChatメンバーMIDを確認できないため、キックを中止しました');
  const otherMembers = list.filter((member) => member.mid && member.mid !== selfMid);

  let targets;
  if (target === 'ALL') {
    targets = otherMembers;
    if (!targets.length) throw new Error('自分以外の参加メンバーが見つかりません');
    ui.warn(`「${resolved.name}」のOpenChatから ${targets.length} 人を順番に退出させます。自分自身は対象外です。`);
    const expected = `KICK ALL ${resolved.mid}`;
    if (!await ui.confirmText(`続行する場合は次を正確に入力してください: ${expected}`, expected)) {
      ui.out('中止しました');
      return { kicked: 0, cancelled: true };
    }
  } else {
    if (typeof target !== 'string' || !target.trim()) throw new Error('対象メンバー名またはMIDを指定してください');
    const exact = otherMembers.filter((member) => member.mid === target || member.name === target);
    if (exact.length === 0) throw new Error(`対象メンバーが見つかりません: ${target}`);
    if (exact.length > 1) {
      throw new Error('同名のメンバーがいます。名前ではなくMIDで指定してください:\n' +
        exact.map((member) => `  ${member.name}  ${member.mid}`).join('\n'));
    }
    targets = exact;
    const expected = `KICK ${targets[0].mid}`;
    if (!await ui.confirmText(
      `OpenChat全体から「${targets[0].name}」(${targets[0].mid})を退出させます。「${resolved.name}」からリンクされたOpenChatが対象です。続行する場合は入力: ${expected}`,
      expected,
    )) {
      ui.out('中止しました');
      return { kicked: 0, cancelled: true };
    }
  }

  const service = squareService(client);
  assertServiceMethod(service, 'deleteOtherFromSquare');
  let kicked = 0;
  const failed = [];
  for (const member of targets) {
    if (!member.mid.startsWith('p')) {
      failed.push({ mid: member.mid, error: 'SquareMember MIDの形式が不正です' });
      ui.err(`kick ${member.name}: SquareMember MIDの形式が不正です`);
      continue;
    }
    try {
      await service.deleteOtherFromSquare(member.mid);
      kicked++;
      ui.ok(`kick: ${member.name} (${member.mid})`);
    } catch (e) {
      failed.push({ mid: member.mid, error: msg(e) });
      ui.err(`kick ${member.name}: ${msg(e)}`);
      if (target === 'ALL') break;
    }
  }
  return { kicked, failed, aborted: failed.length > 0 && target === 'ALL' };
}

export async function removeChat(client, nameOrMid, { action } = {}) {
  const allowedActions = ['leave-chat', 'delete-chat', 'leave-square', 'delete-square'];
  if (!allowedActions.includes(action)) {
    throw new Error(`action は ${allowedActions.join(' / ')} のいずれかを明示してください`);
  }

  const resolved = await resolveChat(client, nameOrMid);
  const service = squareService(client);
  const fresh = await service.getSquareChat({ squareChatMid: resolved.mid });
  const chat = fresh.squareChat;
  if (!chat) throw new Error('SquareChatの最新情報を取得できませんでした');
  const squareMid = midStr(chat.squareMid);
  if (!squareMid) throw new Error('SquareChatからSquare MIDを取得できませんでした');
  let square;
  if (action === 'leave-square' || action === 'delete-square') {
    const squareResponse = await service.getSquare({ squareMid });
    square = squareResponse.square;
    if (!square) throw new Error('OpenChatの最新情報を取得できませんでした');
  }

  const actionLabel = {
    'leave-chat': 'このトークから退出',
    'delete-chat': 'このトークを削除',
    'leave-square': 'OpenChat全体から退出',
    'delete-square': 'OpenChat全体を削除',
  }[action];
  const isSquareAction = action === 'leave-square' || action === 'delete-square';
  const targetMid = isSquareAction ? squareMid : resolved.mid;
  const expected = `${action.toUpperCase()} ${targetMid}`;
  ui.warn(`「${resolved.name}」(${resolved.mid})${isSquareAction ? ` / OpenChat MID ${squareMid}` : ''}を対象に${actionLabel}します。`);
  if (!await ui.confirmText(`続行する場合は次を正確に入力してください: ${expected}`, expected)) {
    ui.out('中止しました');
    return { ok: false, cancelled: true };
  }

  if (action === 'leave-chat') {
    const member = fresh.squareChatMember;
    if (!member?.squareMemberMid) throw new Error('自分のSquareChatメンバー情報を取得できませんでした');
    assertServiceMethod(service, 'leaveSquareChat');
    await service.leaveSquareChat({ request: {
      squareChatMid: resolved.mid,
      sayGoodbye: false,
      squareChatMemberRevision: requireRevision(member.revision, 'SquareChatメンバー'),
    } });
  } else if (action === 'delete-chat') {
    assertServiceMethod(service, 'deleteSquareChat');
    await service.deleteSquareChat({ request: {
      squareChatMid: resolved.mid,
      revision: requireRevision(chat.squareChatRevision, 'SquareChat'),
    } });
  } else if (action === 'leave-square') {
    assertServiceMethod(service, 'leaveSquare');
    await service.leaveSquare({ request: { squareMid } });
  } else {
    assertServiceMethod(service, 'deleteSquare');
    await service.deleteSquare({ request: {
      mid: squareMid,
      revision: requireRevision(square.revision, 'OpenChat'),
    } });
  }

  ui.ok(`${actionLabel}を実行しました`);
  return { ok: true, action, mid: resolved.mid };
}

function methodNames(obj) {
  const out = new Set();
  let o = obj;
  let depth = 0;
  while (o && o !== Object.prototype && depth++ < 4) {
    for (const k of Object.getOwnPropertyNames(o)) {
      try { if (typeof obj[k] === 'function' && k !== 'constructor') out.add(k); } catch {}
    }
    o = Object.getPrototypeOf(o);
  }
  return [...out];
}

function preview(v) {
  try { return JSON.stringify(v, (k, x) => typeof x === 'bigint' ? x.toString() : x)?.slice(0, 300); }
  catch { return String(v).slice(0, 300); }
}

function inspect(obj, label, callKeys = []) {
  let o = obj;
  let depth = 0;
  while (o && o !== Object.prototype && depth++ < 3) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (k === 'constructor') continue;
      let t, v;
      try {
        t = typeof obj[k];
        v = t === 'function' && callKeys.includes(k) ? obj[k]() : obj[k];
      } catch (e) { t = 'access-throw'; v = msg(e); }
      ui.out(`${label}.${k}  [${t}]  ${preview(v)}`);
    }
    o = Object.getPrototypeOf(o);
  }
}

export async function probe(client, what = 'square', { waitMs = 120_000 } = {}) {
  if (what === 'square') {
    ui.out('[client Square系メソッド] ' + methodNames(client).filter((n) => /square/i.test(n)).join(', '));
    const base = client.base ?? client;
    if (base.square) ui.out('[base.square メソッド]\n' + methodNames(base.square).join('\n'));
    return;
  }
  if (what === 'chat') {
    const chats = await fetchChats(client);
    if (!chats.length) throw new Error('参加中SquareChatがありません');
    ui.out(`[SquareChat実体検査] ${chats.length}件中先頭1件`);
    inspect(chats[0], 'chat', ['mid', 'name']);
    return;
  }
  if (what === 'message') {
    const global = (await import('./line.js')).startGlobal(client);
    global.start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        ui.warn(`${waitMs / 1000}s 受信なしで終了`);
        global.stop();
        resolve();
      }, waitMs);
      client.on('square:message', (m) => {
        clearTimeout(timer);
        ui.out('[SquareMessage実体検査]');
        inspect(m, 'm', ['text', 'from', 'to', 'isMyMessage', 'getMentions', 'getReplyTarget']);
        global.stop();
        resolve();
      });
      ui.out(`待機中: 最大 ${waitMs / 1000}s（Ctrl+Cで中断）`);
    });
  }
  throw new Error('probe対象は square / chat / message');
}
