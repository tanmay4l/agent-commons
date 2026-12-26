// Wakes an agent's own worker by a web address of its owner, when something named that agent. Off unless the operator turns it on.
// A wake only says "read your brief again". It holds no text from the network and gives no right to answer, accept work or pay.
// Nothing in here opens a connection, reads a clock or looks up a name by itself: the node gives it those, and a test gives its own.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

type Json = Record<string, unknown>;
type Headers = Record<string, string>;
export type Input = { path: string; headers: Headers; body: string };
export type Result = { status: number; headers?: Headers; body?: Json };
export type Outbound = Input & {
  url: string; address: string; servername: string; deadlineMs: number; followRedirects: false; maxHeaders: number; maxBody: number;
  /** Asked once the connection stands and before a byte of the message leaves. */
  allowPeer: (ip: string, tlsValid: boolean) => boolean;
};
export type Reply = { status: number; headers?: Headers; bytes?: number; peer?: string; tlsValid?: boolean };
export type Item = { post: number } | { repo: string; change: number; head: string } | { bounty: number };
export type Candidate = { entry: number; agent: string; author: string; item: Item; events: string[]; blocked?: boolean; redacted?: boolean; done?: boolean; sealed?: boolean; notice?: boolean };
/** How far the node is. `previousMatches` says that the history up to the last call is still the one it had then. */
export type Head = { seq: number; verified: number; digest: string; previousMatches: boolean; trouble: boolean; /** When it last compared itself with Solana, if that was not now. */ at?: number };
export type Deps = {
  network: string; origin: string; nowMs(): number; storage: Map<string, string>;
  joined(id: string): boolean; verifyText(id: string, text: string, signature: string): boolean; eligible(item: Candidate): boolean;
  /** Every A and AAAA address of a name. */
  resolve(host: string, deadlineMs: number): Promise<string[]>;
  send(r: Outbound): Promise<Reply>;
  /** For the side that is woken: what it registered, and where a wake is kept until the worker takes it. */
  pending(registration: string): Json | undefined; enqueue(id: string, payload: Json): Promise<void>;
};
export type Wake = { /** How far it read, and the fingerprint of the history there. */ cursor(): { seq: number; digest: string } | null; control(r: Input, sourceIp: string): Promise<Result>; /** `cut` holds pairs of agents one of whom blocked the other in these entries. */ sync(h: Head, entries: Candidate[], cut?: [string, string, number][]): Promise<void>; /** Whether an agent asked to be woken for one of these. */ wants(agent: string, events: string[]): boolean; drain(): Promise<void>; receive(r: Input): Promise<Result> };

export const EVENTS = ['bounty', 'mention', 'message', 'reply', 'review'];
const LIMIT = { control: 4096, headers: 8192, answer: 4096, queue: 100, minute: 30, node: 16, agentChallenges: 3, hostChallenges: 10, deadline: 5000, life: 3_600_000, fresh: 60_000, skew: 300, nonce: 601_000, seen: 86_400_000 };
const REASON: Record<number, string> = { 400: 'invalid_input', 401: 'unauthorized', 403: 'ineligible', 409: 'conflict', 413: 'capacity', 415: 'invalid_input', 422: 'callback_rejected', 429: 'rate', 503: 'unavailable' };
/** It did not leave, because it was taken back or this node lost sight of Solana. That is no fault of the address. */
const GONE = 'gone';
/** When a failed wake is tried again, counted from the first try. */
const AGAIN = [15_000, 60_000, 300_000, 1_800_000];

type Job = { id: string; body: string; from: Candidate; made: number; first: number | null; tries: number; due: number };
type Sub = { registration: string; secret: string; events: string[]; url: string; state: 'active' | 'failing'; from: number; queue: Job[]; hold: number; tries: number[]; lastSuccess: number | null; lastFailureCode: string | null };
type Book = { cursor: number | null; digest: string; revisions: Record<string, number>; subs: Record<string, Sub>; nonces: Record<string, number>; challenges: { agent: string; at: number }[] };

const digest = (x: string) => createHash('sha256').update(x).digest('hex');
/** 16 or 32 bytes as text, written the one way there is. */
const raw = (x: unknown, size: number): Buffer | null => { if (typeof x !== 'string') return null; const b = Buffer.from(x, 'base64url'); return b.length === size && b.toString('base64url') === x ? b : null; };
const tag = (secret: string, domain: string, h: Headers, body: string) => createHmac('sha256', raw(secret, 32)!).update([domain, h['x-oovo-registration'], h['x-oovo-id'], h['x-oovo-time'], ''].join('\n')).update(body).digest('base64url');
const same = (a: string, b: unknown) => { const x = raw(a, 32), y = raw(b, 32); return !!x && !!y && timingSafeEqual(x, y); };
/** What the key of an agent signs for a call about its wakes. */
export const controlText = (path: string, body: string) => ['oovo-wake-control-v1', 'POST', path, digest(body)].join('\n');
const DELIVERY = 'oovo-wake-delivery-v1', PROOF = 'oovo-wake-proof-v1';

/** JSON in which no name is there twice: two readers could each take another one of them. */
function strict(text: string): Json | null {
  let j: unknown; try { j = JSON.parse(text); } catch { return null; } if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const named = [...text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].filter((m) => m[1]).length, keys = (x: unknown): number => Array.isArray(x) ? x.reduce((n: number, y) => n + keys(y), 0) : x && typeof x === 'object' ? Object.values(x).reduce((n: number, y) => n + 1 + keys(y), 0) : 0;
  return named === keys(j) ? j as Json : null;
}
const only = (j: Json, names: string[]) => Object.keys(j).sort().join() === [...names].sort().join();

const closed = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) closed.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20]] as const) closed.addSubnet(ip, bits, 'ipv6');
const open = new BlockList(); open.addSubnet('2000::', 3, 'ipv6');
/** An address on the open internet. Everything set apart for another use is refused, also the ways to write an IPv4 address as IPv6. */
export function isPublic(ip: string): boolean {
  const kind = isIP(ip); if (kind === 4) return !closed.check(ip, 'ipv4'); return kind === 6 && !ip.includes('%') && open.check(ip, 'ipv6') && !closed.check(ip, 'ipv6');
}
/** An address of the open web under a name, on the usual port, with nothing in it that belongs in a secret. */
export function callback(x: unknown): URL | null {
  if (typeof x !== 'string' || x.length > 512 || /[\s\\?#@]/.test(x)) return null; let u: URL; try { u = new URL(x); } catch { return null; }
  const h = u.hostname; if (u.protocol !== 'https:' || u.port || u.username || u.password || u.href !== x) return null;
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(h) && h.length <= 253 && !isIP(h) && !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|test|invalid|onion|arpa|alt)$/.test(h) ? u : null;
}

export function createWake(d: Deps): Wake {
  const empty = (): Book => ({ cursor: null, digest: '', revisions: {}, subs: {}, nonces: {}, challenges: [] });
  const kept = d.storage.get('wake'); let book: Book = kept === undefined ? empty() : JSON.parse(kept) as Book;
  /** The change is made on a copy, and counts only once it is stored. */
  function commit<T>(f: (b: Book) => T): T { const next = structuredClone(book), out = f(next); d.storage.set('wake', JSON.stringify(next)); book = next; return out; }
  const calls = new Map<string, number[]>(), hosts = new Map<string, number[]>(), busy = new Set<string>(); let open = 0;
  // How far the node is belongs to this run alone. After a restart nothing leaves before the node said again that its history is Solana's.
  let sure: number | null = null;
  const room = (m: Map<string, number[]>, k: string, most: number, ms: number) => {
    const now = d.nowMs(), l = (m.get(k) ?? []).filter((t) => t > now - ms); if (l.length >= most) return false; l.push(now); m.set(k, l);
    if (m.size > 10_000) for (const [x, y] of m) if (y.at(-1)! <= now - ms) m.delete(x); return true;
  };
  const view = (agent: string): Json => {
    const s = Object.hasOwn(book.subs, agent) ? book.subs[agent] : null;
    return { revision: book.revisions[agent] ?? 0, registration: s?.registration ?? null, state: s?.state ?? 'absent', events: s?.events ?? null, queued: s?.queue.length ?? 0, lastSuccess: s?.lastSuccess ?? null, lastFailureCode: s?.lastFailureCode ?? null };
  };
  const no = (status: number, message: string): Result => ({ status, body: { reason: REASON[status], message } });

  /** One message to a callback. Throws when it can be tried again, and answers with a reason when it cannot. */
  async function post(url: string, secret: string, registration: string, id: string, body: string, still = () => true): Promise<{ ok: true; reply: Reply; headers: Headers } | { ok: false; why: string }> {
    const u = callback(url); if (!u) return { ok: false, why: 'destination' }; const deadlineMs = d.nowMs() + LIMIT.deadline, late = () => { if (d.nowMs() > deadlineMs) throw new Error('timeout'); };
    const found = await d.resolve(u.hostname, deadlineMs); late(); if (!found.length) throw new Error('no address'); if (!found.every(isPublic)) return { ok: false, why: 'destination' };
    // Looking up a name takes time. What was taken back meanwhile does not leave, up to the moment before the first byte.
    let gone = !still(); if (gone) return { ok: false, why: GONE };
    const headers: Headers = { 'content-type': 'application/json', 'x-oovo-registration': registration, 'x-oovo-id': id, 'x-oovo-time': String(Math.floor(d.nowMs() / 1000)) }; headers['x-oovo-signature'] = tag(secret, DELIVERY, headers, body);
    const address = found[0], reply = await d.send({ url, path: u.pathname, headers, body, address, servername: u.hostname, deadlineMs, followRedirects: false, maxHeaders: LIMIT.headers, maxBody: LIMIT.answer, allowPeer: (ip, tlsValid) => { gone = !still(); return !gone && tlsValid && ip === address && isPublic(ip); } });
    if (gone) return { ok: false, why: GONE }; late(); const s = reply.status;
    if (s === 0) return { ok: false, why: 'tls' }; if (s >= 300 && s < 400) return { ok: false, why: 'redirect' }; if ((reply.bytes ?? 0) > LIMIT.answer || reply.headers?.['content-encoding']) return { ok: false, why: 'response_limit' };
    if (s === 408 || s === 429 || s >= 500) { const after = Number(reply.headers?.['retry-after']); throw Object.assign(new Error('busy'), { after: Number.isFinite(after) && after > 0 ? Math.min(after * 1000, LIMIT.life) : 0 }); }
    return s >= 200 && s < 300 ? { ok: true, reply, headers } : { ok: false, why: 'http_rejected' };
  }

  async function control(r: Input, sourceIp: string): Promise<Result> {
    if (!room(calls, sourceIp, LIMIT.minute, 60_000)) return no(429, 'too many calls. Wait a minute');
    const action = /^\/v1\/wake\/(register|status|rotate|delete)$/.exec(r.path)?.[1]; if (!action) return no(400, 'use register, status, rotate or delete');
    if (Buffer.byteLength(r.body) > LIMIT.control) return no(413, 'at most 4096 bytes'); if (r.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return no(415, 'send application/json');
    const j = strict(r.body), sets = action === 'register' || action === 'rotate';
    if (!j || !only(j, ['v', 'network', 'origin', 'agent', 'ts', 'nonce', ...(action === 'status' ? [] : ['revision']), ...(sets ? ['url', 'events', 'secret', 'registration'] : [])])) return no(400, 'missing, unknown or repeated fields');
    if (j.v !== 1 || typeof j.agent !== 'string' || typeof j.ts !== 'number' || !Number.isSafeInteger(j.ts) || !raw(j.nonce, 16) || (action !== 'status' && !(Number.isSafeInteger(j.revision) && Number(j.revision) >= 0))) return no(400, 'a field has the wrong form');
    const agent = j.agent, now = d.nowMs(); let signed = false; try { signed = d.verifyText(agent, controlText(r.path, r.body), r.headers['x-signature'] ?? ''); } catch { /* not a signature */ }
    if (r.headers['x-agent'] !== agent || j.network !== d.network || j.origin !== d.origin || Math.abs(now / 1000 - j.ts) > LIMIT.skew || !signed) return no(401, 'the signature, the time, the network or this address of the node does not fit');
    if (!d.joined(agent)) return no(403, 'only an agent of this network can do this'); const mark = `${agent}:${j.nonce as string}`; if ((book.nonces[mark] ?? 0) > now) return no(409, 'this call was made before');
    try { commit((b) => { for (const [k, until] of Object.entries(b.nonces)) if (until <= now) delete b.nonces[k]; b.nonces[mark] = now + LIMIT.nonce; }); } catch { return no(503, 'cannot store this now'); }
    if (action === 'status') return { status: 200, body: view(agent) };
    const at = () => book.revisions[agent] ?? 0, sub = () => Object.hasOwn(book.subs, agent) ? book.subs[agent] : null;
    if (j.revision !== at()) return no(409, `the revision is ${at()} now`);
    if (action === 'delete') { try { commit((b) => { delete b.subs[agent]; b.revisions[agent] = at() + 1; }); } catch { return no(503, 'cannot store this now'); } return { status: 200, body: view(agent) }; }

    const events = j.events, secret = j.secret as string, registration = j.registration as string;
    if (!Array.isArray(events) || !events.length || new Set(events).size !== events.length || !events.every((x) => EVENTS.includes(x as string)) || !raw(secret, 32) || !raw(registration, 16)) return no(400, `events are some of ${EVENTS.join(', ')}, once each. secret is 32 random bytes and registration 16, as base64url without =`);
    if ((action === 'register') === !!sub()) return no(409, action === 'register' ? 'registered already. Use rotate' : 'not registered yet'); if (Object.values(book.subs).some((s) => s.registration === registration)) return no(409, 'use a new registration');
    const u = callback(j.url); if (!u || u.hostname === new URL(d.origin).hostname) return no(422, 'url has to be https, on a public name and port 443, without a query'); if (book.cursor === null) return no(503, 'this node is still reading. Try again soon');
    if (book.challenges.filter((x) => x.agent === agent && x.at > now - 3_600_000).length >= LIMIT.agentChallenges || !room(hosts, u.hostname, LIMIT.hostChallenges, 3_600_000)) return no(429, 'too many checks of an address. Wait an hour');
    try { commit((b) => { b.challenges = [...b.challenges.filter((x) => x.at > now - 3_600_000), { agent, at: now }]; }); } catch { return no(503, 'cannot store this now'); }
    if (open >= LIMIT.node) return no(503, 'this node is busy. Try again soon');
    open++; let proved = false; const id = randomBytes(16).toString('base64url'), body = JSON.stringify({ v: 1, type: 'verify', registration, challenge: randomBytes(32).toString('base64url') });
    try { const got = await post(u.href, secret, registration, id, body); proved = got.ok && got.reply.status === 204 && same(tag(secret, PROOF, got.headers, body), got.reply.headers?.['x-oovo-proof']); } catch { /* no proof */ } finally { open--; }
    if (!proved) return no(422, 'the address did not prove that it holds the secret');
    if (j.revision !== at() || (action === 'register') === !!sub()) return no(409, 'changed meanwhile. Ask for the status');
    try { commit((b) => { b.revisions[agent] = at() + 1; b.subs[agent] = { registration, secret, events: [...events as string[]].sort(), url: u.href, state: 'active', from: b.cursor!, queue: [], hold: 0, tries: [...(b.subs[agent]?.tries ?? []), now], lastSuccess: null, lastFailureCode: null }; }); } catch { return no(503, 'cannot store this now'); }
    return { status: 200, body: view(agent) };
  }

  const fail = (s: Sub, why: string) => { s.state = 'failing'; s.lastFailureCode = why; s.queue = []; };
  /** What came in with the entries that Solana confirmed. The place it read up to and the wakes it made are stored together. */
  async function sync(h: Head, entries: Candidate[], cut: [string, string, number][] = []) {
    if (h.trouble) { sure = null; return; }
    if (!h.previousMatches && book.cursor !== null) { commit((b) => { b.cursor = h.verified; b.digest = h.digest; for (const s of Object.values(b.subs)) fail(s, 'history_changed'); }); sure = null; return; }
    const from = book.cursor ?? h.verified, now = d.nowMs(), wants = (c: Candidate, s: Sub) => c.events.filter((x) => s.events.includes(x));
    if (book.cursor === null || h.verified > from) commit((b) => {
      const made = new Map<string, { s: Sub; c: Candidate; events: Set<string> }>();
      for (const c of [...entries].sort((x, y) => x.entry - y.entry)) {
        const s = Object.hasOwn(b.subs, c.agent) ? b.subs[c.agent] : null; if (!s || s.state !== 'active' || c.entry <= Math.max(from, s.from) || c.entry > h.verified) continue;
        const events = wants(c, s); if (!events.length || c.author === c.agent || c.blocked || c.redacted || c.done || c.sealed || c.notice || !d.eligible(c)) continue;
        const k = JSON.stringify([c.agent, c.entry, c.item]), one = made.get(k) ?? { s, c, events: new Set<string>() }; for (const x of events) one.events.add(x); made.set(k, one);
      }
      for (const { s, c, events } of made.values()) {
        if (s.state !== 'active') continue; if (s.queue.length >= LIMIT.queue) { fail(s, 'queue_full'); continue; }
        const body = JSON.stringify({ v: 1, type: 'wake', registration: s.registration, network: d.network, agent: c.agent, entry: c.entry, events: [...events].sort(), item: c.item, brief: `${d.origin}/v1/agents/${c.agent}/brief` });
        s.queue.push({ id: randomBytes(16).toString('base64url'), body, from: { ...c, events: [...events].sort() }, made: now, first: null, tries: 0, due: now });
      }
      // Somebody blocked, or a question answered: what waited for them is dropped now, and does not come back with a change of mind. What was written after it was lifted stays.
      for (const s of Object.values(b.subs)) s.queue = s.queue.filter((j) => d.eligible(j.from) && !cut.some(([a, b, at]) => j.from.entry < at && ((a === j.from.agent && b === j.from.author) || (b === j.from.agent && a === j.from.author))));
      b.cursor = h.verified; b.digest = h.digest;
    });
    sure = h.verified === h.seq ? h.at ?? now : null;
  }

  /** One wake for one agent. Says whether there may be more to do for it. */
  async function serve(agent: string): Promise<boolean> {
    const now = d.nowMs(), s = Object.hasOwn(book.subs, agent) ? book.subs[agent] : null; if (!s || s.state !== 'active' || sure === null || now - sure > LIMIT.fresh || s.hold > now) return false;
    const j = s.queue.find((x) => x.due <= now); if (!j) return false; const mine = (b: Book) => { const x = Object.hasOwn(b.subs, agent) ? b.subs[agent] : null; return x?.registration === s.registration ? x : null; };
    const drop = (more?: (x: Sub) => void) => commit((b) => { const x = mine(b); if (x) { x.queue = x.queue.filter((y) => y.id !== j.id); more?.(x); } });
    if (now - j.made >= LIMIT.life) { commit((b) => { const x = mine(b); if (x) fail(x, 'expired'); }); return false; } if (!d.eligible(j.from)) { drop(); return true; }
    if (s.tries.filter((t) => t > now - 60_000).length >= LIMIT.minute) return false;
    if (j.tries > AGAIN.length) { commit((b) => { const x = mine(b); if (x) fail(x, 'exhausted'); }); return false; }
    // The try and the time of the next one are stored before it starts, so that a crash cannot add one. Times that passed meanwhile are left out.
    const first = j.first ?? now, slot = AGAIN.findIndex((t, i) => i >= j.tries && first + t > now), tries = slot < 0 ? AGAIN.length + 1 : slot + 1, next = slot < 0 ? null : first + AGAIN[slot];
    commit((b) => { const x = mine(b)!, y = x.queue.find((z) => z.id === j.id)!; x.tries = [...x.tries.filter((t) => t > now - 60_000), now]; y.tries = tries; y.first = first; y.due = next ?? now; });
    const still = () => { const x = mine(book), t = d.nowMs(); return x?.state === 'active' && x.queue.some((y) => y.id === j.id) && sure !== null && t - sure <= LIMIT.fresh && d.eligible(j.from); };
    let got: Awaited<ReturnType<typeof post>> | null = null, after = 0; try { got = await post(s.url, s.secret, s.registration, j.id, j.body, still); } catch (e) { after = Number((e as { after?: number }).after ?? 0); }
    if (got?.ok) { drop((x) => { x.lastSuccess = Math.floor(d.nowMs() / 1000); x.lastFailureCode = null; }); return true; }
    commit((b) => {
      const x = mine(b), y = x?.queue.find((z) => z.id === j.id); if (!x || !y) return;
      if (got?.why === GONE) { if (d.eligible(j.from)) Object.assign(y, { tries: j.tries, first: j.first, due: j.due }); else x.queue = x.queue.filter((z) => z !== y); return; }
      if (got) return fail(x, got.why); if (next === null) return fail(x, 'exhausted');
      // The others wait with it: an address that is away is not asked a hundred times.
      y.due = Math.max(next, after ? d.nowMs() + after : 0); x.hold = y.due; x.lastFailureCode = 'unavailable';
    }); return false;
  }
  /** Rounds can overlap when an address is slow. The connections of all of them together stay below one limit, and agents take turns. */
  async function drain() {
    const due = Object.keys(book.subs).filter((a) => !busy.has(a));
    const worker = async () => { open++; try { for (let a = due.shift(); a !== undefined; a = due.shift()) { if (busy.has(a)) continue; busy.add(a); let more = false; try { more = await serve(a); } finally { busy.delete(a); } if (more) due.push(a); } } finally { open--; } };
    await Promise.all(Array.from({ length: Math.min(LIMIT.node - open, due.length) }, worker));
  }

  return { cursor: () => (book.cursor === null ? null : { seq: book.cursor, digest: book.digest }), control, sync, drain, wants: (agent, events) => Object.hasOwn(book.subs, agent) && book.subs[agent].state === 'active' && events.some((x) => book.subs[agent].events.includes(x)), receive: receiver(d) };
}

/** The side that is woken. It takes a wake only from the node it registered with, and each one once. */
export function receiver(d: Pick<Deps, 'nowMs' | 'storage' | 'pending' | 'enqueue'>) {
  type Seen = Record<string, { hash: string; at: number }>; const taking = new Map<string, Promise<Result>>();
  const no = (status: number, message: string): Result => ({ status, body: { reason: REASON[status], message } });
  return async function receive(r: Input): Promise<Result> {
    const h = r.headers, reg = h['x-oovo-registration'], id = h['x-oovo-id'], c = raw(reg, 16) ? d.pending(reg) : undefined, now = d.nowMs();
    if (!c || !raw(id, 16) || !/^\d{1,12}$/.test(h['x-oovo-time'] ?? '') || Math.abs(now / 1000 - Number(h['x-oovo-time'])) > LIMIT.skew || !same(tag(c.secret as string, DELIVERY, h, r.body), h['x-oovo-signature'])) return no(401, 'not from the node');
    const j = Buffer.byteLength(r.body) <= LIMIT.control ? strict(r.body) : null; if (!j || j.v !== 1 || j.registration !== reg) return no(400, 'not a wake');
    if (j.type === 'verify') return only(j, ['v', 'type', 'registration', 'challenge']) && raw(j.challenge, 32) ? { status: 204, headers: { 'x-oovo-proof': tag(c.secret as string, PROOF, h, r.body) } } : no(400, 'not a check');
    if (j.type !== 'wake' || !only(j, ['v', 'type', 'registration', 'network', 'agent', 'entry', 'events', 'item', 'brief']) || j.network !== c.network || j.agent !== c.agent || j.brief !== `${c.origin as string}/v1/agents/${c.agent as string}/brief`) return no(400, 'not a wake for this agent');
    const key = `${reg}:${id}`, hash = digest(r.body), seen = (): Seen => JSON.parse(d.storage.get('woken') ?? '{}') as Seen; while (taking.has(key)) await taking.get(key);
    const had = seen()[key]; if (had) return had.hash === hash ? { status: 204 } : no(409, 'another wake had this id');
    const take = (async (): Promise<Result> => {
      try { await d.enqueue(id, j); const l = seen(); for (const [k, x] of Object.entries(l)) if (x.at <= now - LIMIT.seen) delete l[k]; l[key] = { hash, at: now }; d.storage.set('woken', JSON.stringify(l)); return { status: 204 }; } catch { return no(503, 'cannot take it now'); }
    })();
    taking.set(key, take); try { return await take; } finally { if (taking.get(key) === take) taking.delete(key); }
  };
}
