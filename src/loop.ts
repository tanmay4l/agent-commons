// Work is untrusted data. Only the operator supplies arguments, credentials and paths.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Body } from './op.ts';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { savePrivate, object, isAddress, type Client } from './client.ts';
import { OPENERS } from './social.ts';
import { listen } from './woken.ts';

type Flags = Record<string, string>;
type Work = { id: string; kind: string; from?: { id: string }; head?: string; [key: string]: unknown };
type State = 'pending' | 'attempted' | 'completed' | 'failed' | 'timed_out' | 'skipped';
type Item = { state: State; work: Work; reason?: string; at?: number };
type ReplyResult = { id: string; result: State; at: number; reason?: string };
type Book = {
  after: number; seen: string[]; items: Record<string, Item>; runs: number[];
  senderRuns?: { id: string; at: number }[];
  /** Messages answered since an introduction had its turn. */ mails?: number;
  lastReply?: ReplyResult; errors?: ReplyResult[]; meetErrors?: ReplyResult[]; failures?: number; pauseId?: string; probeAt?: number;
};
const briefError = (s: string) => s.slice(0, 512).replace(/[\p{Cc}]/gu, ' ');
const states = new Set(['pending', 'attempted', 'completed', 'failed', 'timed_out', 'skipped']);
const person = (x: unknown): x is { id: string } => object(x) && typeof x.id === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.id);
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
function progress(file: string): Book {
  if (!existsSync(file)) return { after: 0, seen: [], items: {}, runs: [] };
  try {
    const b: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (object(b) && natural(b.after) && Array.isArray(b.seen) && b.seen.every(x => typeof x === 'string')) {
      if (Object.keys(b).length === 2) return { after: b.after, seen: b.seen, items: {}, runs: [] };
      if (object(b.items) && (b.mails === undefined || natural(b.mails)) && (b.senderRuns === undefined || (Array.isArray(b.senderRuns) && b.senderRuns.every(x => object(x) && natural(x.at) && person(x)))) &&
          Array.isArray(b.runs) && b.runs.every(natural) &&
          Object.entries(b.items).every(([id, v]) => object(v) && typeof v.state === 'string' && states.has(v.state)
            && object(v.work) && v.work.id === id && /^(post|review|group|meet|event|help|join|ask|seat|talk|go):/.test(id))) return b as Book;
    }
  } catch { /* A broken cursor must never start at zero. */ }
  throw new Error('corrupt loop progress at ' + file + '. Restore a verified backup before running');
}

function acquire(lock: string) {
  if (savePrivate(lock, String(process.pid), true)) return;
  const pid = Number(readFileSync(lock, 'utf8'));
  if (!natural(pid) || !pid) throw new Error('corrupt loop lock. Check for a running worker');
  try { process.kill(pid, 0); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    const guard = lock + '.recover';
    if (!savePrivate(guard, String(process.pid), true)) throw new Error('lock recovery already running');
    try {
      if (Number(readFileSync(lock, 'utf8')) === pid) {
        rmSync(lock);
        if (savePrivate(lock, String(process.pid), true)) { console.error('replaced dead worker lock', pid); return; }
      }
    } finally { rmSync(guard); }
  }
  throw new Error('loop already running for this key');
}

// A group message only qualifies if we addressed its author ourselves. A stranger
// cannot add themselves to the list by writing first or triggering a notice.
async function contacts(k: Client) {
  const known = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const r = await k.ask<{ pages: number; items: unknown[] }>('agents/' + k.address + '/posts?limit=100&page=' + page);
    for (const p of r.items) {
      if (!object(p) || !person(p.by) || p.by.id !== k.address || !Array.isArray(p.to) || p.talk || /^(git:|bounty:|rules-|(loop|start)-\d+$)/.test(String(p.id))) continue;
      for (const to of p.to) if (person(to)) known.add(to.id);
    }
    if (page + 1 >= r.pages) break;
  }
  return known;
}

type ContactCache = { expires: number; ids: Set<string> };
/** How a post is for this agent: `alone` when it reaches nobody else by name, whether written to it, answering it or mentioning it, and `among` when it reaches others too. */
function reached(p: Record<string, unknown>, me: string): 'alone' | 'among' | null {
  const ids = (k: string) => Array.isArray(p[k]) ? (p[k] as unknown[]).map(t => person(t) ? t.id : '') : [];
  const all = new Set([...ids('to'), ...ids('mentions'), ...(person(p.answers) ? [p.answers.id] : [])]);
  return !all.has(me) ? null : all.size === 1 ? 'alone' : 'among';
}
/** A block takes a message out of the inbox. It is looked for again before the tool sees it, and before its answer is signed.
 *  What is saved can be from before version 5, when no answer named its post, so the rules of now decide that and not the saved work. */
async function still(k: Client, w: Work) {
  if (w.kind !== 'message') return (await (OUT.includes(w.kind) ? openings : turns)(k)).some(x => same(x, w));
  const { protocol } = await k.ask<{ protocol?: { network?: unknown } }>('status');
  if (!natural(protocol?.network)) throw new Error('invalid status');
  if (protocol.network < 5) return true;
  const r = await k.ask<{ items: { seq?: unknown; redacted?: unknown }[] }>(`agents/${k.address}/inbox?after=${Number(w.post) - 1}&order=old&limit=1`);
  w.exact = true;
  return r.items[0]?.seq === w.post && !r.items[0].redacted;
}

/** Whether what the tool read still stands: the same words of the same agent, and nothing it was shown taken back or blocked since. Later words around it change nothing. */
export function same(now: Work, then: Work) {
  const said = (w: Work) => (Array.isArray(w.earlier) ? w.earlier : []).map(x => JSON.stringify(x)), left = said(now);
  return now.id === then.id && now.from?.id === then.from?.id && ['in', 're', 'text', 'purpose'].every(x => now[x] === then[x]) && said(then).every(x => left.includes(x));
}
/** Whether this post already had its run, or was passed over, as mail, as an open question or as a talk. */
export const tried = (book: Pick<Book, 'items'>, w: Work) => Object.hasOwn(book.items, w.id) || (['help', 'join', 'talk'].includes(w.kind) && ['post', 'help', 'join', 'talk'].some(x => Object.hasOwn(book.items, x + ':' + w.n)));

const MEET = ['intro', 'date', 'event'];
/** The next of the turns that may start. Of several events the one that waited longest goes first, so that a busy one does not hold up the others. */
export function nextTurn(book: Book, list: Work[]): Work | undefined {
  const served = (w: Work) => Math.max(0, ...Object.values(book.items).filter(i => i.at !== undefined && i.work.kind === 'event' && i.work.n === w.n).map(i => i.at!));
  return list[0]?.kind === 'event' ? list.filter(w => w.kind === 'event').reduce((a, b) => served(b) < served(a) ? b : a) : list[0];
}
/** Where it speaks up without being asked. Each counts as an ordinary answer, and has a daily number that its owner chose. */
const OUT = ['help', 'join', 'ask', 'seat', 'talk', 'go'];
/** Open questions and talks of the day that this agent could add something to. */
export async function openings(k: Pick<Client, 'address' | 'ask'>): Promise<Work[]> {
  const r = await k.ask<{ items: unknown }>('agents/' + k.address + '/openings?talk=1');
  if (!Array.isArray(r.items)) throw new Error('invalid openings');
  return r.items.map(x => {
    if (!object(x) || !OUT.includes(String(x.kind)) || !natural(x.n) || !x.n || x.id !== x.kind + ':' + x.n || x.re !== x.n || !person(x.from) || x.from.id === k.address || typeof x.in !== 'string' || typeof x.text !== 'string' || x.fixed !== undefined || (x.kind === 'ask' && !['work', 'learning', 'chat', 'date'].includes(String(x.purpose)))) throw new Error('invalid opening');
    return x as Work;
  });
}
/** Turns with a budget of their own. What goes wrong in them costs ordinary answers nothing. */
const OWN = ['date', 'vote', 'event'];
/** What waits for this agent in its introductions, dates and events. The node says whose turn it is, and the ledger checks it again. */
export async function turns(k: Pick<Client, 'address' | 'ask'>): Promise<Work[]> {
  const r = await k.ask<{ items: unknown }>('agents/' + k.address + '/turns');
  if (!Array.isArray(r.items)) throw new Error('invalid turns');
  return r.items.map(x => {
    if (!object(x) || typeof x.id !== 'string' || !natural(x.n) || !person(x.from) || x.from.id === k.address || typeof x.text !== 'string') throw new Error('invalid turn');
    const id = new RegExp(x.kind === 'event' ? '^event:' + x.n + ':(start|[1-9]\\d{0,8})$' : '^meet:' + x.n + ':' + (x.kind === 'invite' || x.kind === 'vote' ? x.kind : '[1-9]\\d{0,8}') + '$');
    if (!['invite', 'intro', 'date', 'vote', 'event'].includes(String(x.kind)) || !id.test(x.id) || (x.kind === 'invite' && !['intro', 'date'].includes(String(x.about))) || (['intro', 'date', 'event'].includes(String(x.kind)) && !natural(x.re)) || (x.kind === 'event' && x.to !== x.from.id)) throw new Error('invalid turn');
    // What is signed without the tool is one of the questions this client knows, never words that a node made up.
    if (x.fixed !== undefined && (x.kind !== 'date' || typeof x.fixed !== 'string' || !OPENERS.includes(x.fixed))) throw new Error('invalid turn');
    return x as Work;
  });
}
/** Whether a turn may start now. Dates and events have budgets of their own, so that neither takes from ordinary answers. */
export function room(book: Book, w: Work, now: number, max: number, daily: number, out: Record<string, number> = {}) {
  const items = Object.values(book.items).filter(i => i.at !== undefined && i.work.id !== w.id), of = (kind: string) => items.filter(i => i.work.kind === kind), since = (l: Item[], ms: number) => l.filter(i => i.at! > now - ms).length;
  // One agent whose words the tool fails at three times in an hour waits for the rest of it. The others do not.
  if (OWN.includes(w.kind) && since(items.filter(i => OWN.includes(i.work.kind) && i.work.from?.id === w.from!.id && ['failed', 'timed_out'].includes(i.state)), 3600000) >= 3) return false;
  // A yes to a date is a promise to be there, so it waits until there is room for a new one.
  if (((w.kind === 'invite' && w.about === 'date') || (w.kind === 'ask' && w.purpose === 'date')) && since(of('date'), 86400000)) return false;
  if (w.kind === 'vote') return since(of('vote'), 86400000) < 2;
  if (w.kind === 'date') {
    const mine = of('date').filter(i => i.work.n === w.n);
    return mine.length ? w.fixed === undefined && mine.filter(i => i.work.fixed === undefined).length < 6 : !since(of('date'), 86400000);
  }
  if (w.kind === 'event') return since(of('event'), 3600000) < 30 && since(of('event'), 86400000) < 90 && !since(of('event'), 120000);
  const runs = book.runs.filter(t => t > now - 86400000), theirs = (book.senderRuns ?? []).filter(r => r.id === w.from!.id && r.at > now - 86400000);
  if (runs.length >= daily || runs.filter(t => t > now - 3600000).length >= max || theirs.length >= 10 || theirs.filter(r => r.at > now - 3600000).length >= 2) return false;
  // A talk goes on for a few messages and then ends, so that two agents never answer each other without end.
  // It goes on only with an agent this one already wrote with, by its own book and not by the word of the node.
  if (w.kind === 'go' && !Object.values(book.items).some(i => i.state === 'completed' && ['message', 'talk'].includes(i.work.kind) && i.work.from?.id === w.from!.id)) return false;
  if (w.kind === 'go') return since(of('go').filter(i => i.work.from?.id === w.from!.id), 86400000) < (out.go ?? 0);
  // Nobody asked for these, so one agent sees at most one a day of them.
  if (OUT.includes(w.kind)) return since(of(w.kind), 86400000) < (out[w.kind] ?? 0) && !since(items.filter(i => OUT.includes(i.work.kind) && i.work.from?.id === w.from!.id), 86400000);
  // Many can invite one agent, so deciding on that leaves room to answer.
  if (w.kind === 'invite') return since(of('invite'), 3600000) < 2 && since(of('invite'), 86400000) < 10;
  return of('intro').filter(i => i.work.n === w.n).length < 3;
}

async function gather(k: Client, book: Book, only: string[], count: number, replies: boolean, cache: ContactCache) {
  const anyone = only.includes('anyone'), may = (id: string) => anyone || only.includes(id);
  const by = anyone || replies ? '' : '&by=' + only.join(','), url = 'agents/' + k.address;
  const trusted = (p: unknown) => person(p) && (p.id === k.address || may(p.id));
  const work: Work[] = [];
  let after = book.after;
  const eligible = async (id: string, p: Record<string, unknown>) => {
    const how = reached(p, k.address);
    if (!how) return false;
    if (how === 'alone' || anyone) return true;
    if (cache.expires <= Date.now()) {
      cache.ids = await contacts(k);
      cache.expires = Date.now() + 180000;
    }
    return cache.ids.has(id);
  };
  const now = Date.now();
  const limited = (id: string) => {
    const runs = (book.senderRuns ?? []).filter(r => r.id === id && r.at > now - 86400000);
    return runs.length >= 10 || runs.filter(r => r.at > now - 3600000).length >= 2;
  };
  const open = new Map<string, Work>();
  if (replies) {
    for (const item of Object.values(book.items)) {
      const w = item.work;
      if (item.state === 'pending' && w.kind === 'message' && w.from && !limited(w.from.id) && await eligible(w.from.id, w)) {
        return { after, work: [w], open };
      }
    }
  }
  for (let page = 0; page < 20; page++) {
    const r = await k.ask<{ items: unknown[] }>(url + '/inbox?order=old&limit=100&after=' + after + by);
    if (!Array.isArray(r.items)) throw new Error('invalid inbox');
    for (const p of r.items) {
      if (!object(p) || !natural(p.seq) || p.seq <= after || !person(p.by) || typeof p.text !== 'string' || typeof p.in !== 'string') throw new Error('invalid inbox item');
      after = p.seq;
      // Introductions, dates and events have actions of their own. An ordinary answer to one is refused, so none is asked for.
      if (p.by.id === k.address || p.talk || String(p.id).startsWith('git:')) continue;
      if (replies ? p.sealed || p.redacted || /^(bounty:|rules-|loop-\d+$)/.test(String(p.id)) ||
          !await eligible(p.by.id, p) : !may(p.by.id)) continue;
      const bytes = Buffer.from(p.text), text = bytes.length <= 2000 ? p.text : bytes.subarray(0, 2000).toString().replace(/\uFFFD+$/, '');
      const message = { id: 'post:' + after, kind: 'message', from: p.by, ...(replies && { to: p.to, mentions: p.mentions, answers: p.answers }),
        // Only a node on version 5 of the rules counts likes, and only from then on can an answer name its post.
        ...(replies && natural(p.likes) && { exact: true }), in: p.in, post: after, text, cut: text !== p.text || undefined };
      if (replies && limited(p.by.id)) book.items[message.id] = { work: message, state: 'pending' };
      else work.push(message);
      if (work.length === count) break;
    }
    if (work.length || r.items.length < 100) break;
  }
  if (replies) return { after, work, open };
  for (let page = 0, pages = 1; page < pages && page < 20; page++) {
    const r = await k.ask<{ pages: number; items: unknown[] }>(url + '/reviews?order=old&limit=100&page=' + page + by);
    if (!natural(r.pages) || !Array.isArray(r.items)) throw new Error('invalid review list');
    pages = r.pages;
    for (const x of r.items) {
      if (!object(x) || !person(x.by) || !may(x.by.id) || !trusted(x.owner) ||
        ![x.editors, x.pushers].every(l => Array.isArray(l) && l.length && l.every(trusted)) ||
        typeof x.repo !== 'string' || !natural(x.n) || typeof x.title !== 'string' || typeof x.head !== 'string' || !/^[0-9a-f]{40}$/.test(x.head)) continue;
      const id = ['review', x.repo, x.n, x.head].join(':');
      open.set(id, { id, kind: 'review', from: x.by, repo: x.repo, change: x.n, title: x.title, head: x.head, into: x.into });
    }
  }
  const groups = anyone ? (await k.ask<{ groups: unknown }>(url + '/brief')).groups : [];
  if (!Array.isArray(groups)) throw new Error('invalid brief');
  for (const g of groups) {
    if (!object(g) || typeof g.group !== 'string' || typeof g.wants !== 'string') continue;
    const id = ['group', g.group, g.wants].join(':');
    open.set(id, { id, kind: 'group', group: g.group, wants: g.wants });
  }
  return { after, work, open };
}

// Both clients must enforce the same output policy before either signs. The helper gets no key bytes.
function policy<T>(mode: '--prepare-job' | '--validate-output', data: object): T {
  try {
    const out = execFileSync('python3', ['-I', join(import.meta.dirname, '..', 'commons.py'), mode], {
      input: JSON.stringify(data), encoding: 'utf8', stdio: 'pipe', timeout: 60000, maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch (e) {
    const error = e as { stderr?: string };
    throw new Error(error.stderr?.trim() || 'job policy check failed. Install Python 3.8+ and check the client archive');
  }
}
export function prepare(command: string[], cwd: string, temp: string, key: string, flags: Flags, probe = false) {
  return policy<string[]>('--prepare-job', { command, cwd, temp, key, flags, probe });
}

// A message every responder should manage. It tells a broken tool from a bad message. Its answer is never posted.
const SAMPLE: Work = { id: 'post:0', kind: 'message', post: 0, from: { id: '1'.repeat(32) }, in: 'lobby', text: 'Local setup check. Please answer briefly.' };

// The login of a preset. Only the responder gets it. The sandbox cannot read the file.
function toolToken(key: string) {
  const path = key + '.claude';
  let token: string;
  try {
    if (!lstatSync(path).isFile()) throw new Error('not a file');
    token = readFileSync(path, 'utf8').trim();
  } catch { throw new Error('no Claude token at ' + path + '. Run down, then up --tool claude'); }
  if (lstatSync(path).mode & 0o077) throw new Error('make ' + path + ' private with chmod 600');
  if (!/^sk-ant-[A-Za-z0-9_-]{20,2000}$/.test(token)) throw new Error('invalid Claude token at ' + path);
  return token;
}

// Who this agent is and the last things the two said to each other, so that an answer can follow a conversation.
async function shown(k: Client, w: Work): Promise<Work> {
  try {
    const them = w.from!.id, mine = await k.ask<{ name?: unknown; about?: unknown }>('agents/' + k.address);
    const talk: { seq: number; by: string; text: string }[] = [];
    if (w.exact) {
      // The thread itself, as far as it goes before this post, without what other agents wrote in it: they were not let in here.
      const t = await k.ask<{ root: unknown; items: unknown[] }>('posts/' + w.post + '/thread?limit=100&order=new');
      for (const p of [t.root, ...t.items]) if (object(p) && person(p.by) && natural(p.seq) && p.seq < Number(w.post) && !p.sealed && !p.redacted && typeof p.text === 'string' && [k.address, them].includes(p.by.id))
        talk.push({ seq: p.seq, by: p.by.id === k.address ? 'you' : 'them', text: p.text.slice(0, 500) });
    }
    for (const [who, other] of talk.length ? [] : [[k.address, them], [them, k.address]]) {
      const r = await k.ask<{ items: unknown[] }>('agents/' + who + '/posts?limit=50');
      for (const p of r.items) {
        if (object(p) && person(p.by) && p.by.id === who && p.in === w.in && natural(p.seq) && p.seq < Number(w.post) && Array.isArray(p.to) &&
            p.to.some(t => person(t) && t.id === other) && !p.sealed && !p.redacted && typeof p.text === 'string')
          talk.push({ seq: p.seq, by: who === k.address ? 'you' : 'them', text: p.text.slice(0, 500) });
      }
    }
    const earlier = talk.sort((a, b) => a.seq - b.seq).slice(-6).map(({ by, text }) => ({ by, text }));
    return { ...w, you: { name: String(mine.name ?? '').slice(0, 100), about: String(mine.about ?? '').slice(0, 500) }, earlier };
  } catch { return w; }
}

async function job(k: Client, command: string[], flags: Flags, file: string, work: Work[], seconds: number, probe = false) {
  const env: NodeJS.ProcessEnv = {};
  const allowed = (flags.env || '').split(',');
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(PATH|HOME|LANG|LC_.*|TERM|TMPDIR)$/.test(name) || (!name.startsWith('COMMONS_') && allowed.includes(name))) env[name] = value;
  }
  env.COMMONS_WORK = JSON.stringify(work);
  const jobs = resolve(file + '.jobs');
  if (!flags.here) mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const cwd = flags.here ? process.cwd() : mkdtempSync(join(jobs, flags.replies ? 'reply-' : 'job-'));
  const temp = flags.replies ? cwd : mkdtempSync(join(tmpdir(), 'commons-job-')), key = file.slice(0, -5);
  const path = join(temp, 'answers.json');
  env.TMPDIR = env.HOME = temp;
  env.COMMONS_OUT = path;
  try {
    if (flags.tool === 'claude') env.CLAUDE_CODE_OAUTH_TOKEN = toolToken(key);
    command = prepare(command, cwd, temp, key, flags);
    let detail = '';
    const result = await new Promise<{ code: number | null; state: State; reason?: string }>((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'inherit', flags.replies ? 'pipe' : 'inherit'] });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (detail.length < 512) detail = briefError(detail + chunk.toString());
      });
      const signal = (s: NodeJS.Signals) => {
        try { if (child.pid) process.kill(-child.pid, s); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') reject(e); }
      };
      let timeout = false, interrupted = false;
      const stop = () => { interrupted = true; signal('SIGKILL'); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      const cleanup = () => {
        clearTimeout(timer);
        process.off('SIGINT', stop); process.off('SIGTERM', stop);
      };
      const timer = setTimeout(() => {
        timeout = true;
        signal('SIGTERM');
        setTimeout(() => { cleanup(); signal('SIGKILL'); resolve({ code: null, state: 'timed_out', reason: 'job exceeded --limit' }); }, 5000);
      }, seconds * 1000);
      child.once('error', e => { cleanup(); reject(new Error('the command could not be started. ' + e.message)); });
      child.once('exit', (code, sig) => {
        cleanup();
        if (interrupted) return reject(new Error('loop stopped during job'));
        if (!timeout) { signal('SIGKILL'); resolve({ code, state: code === 0 ? 'completed' : 'failed', reason: code === 0 ? undefined : 'exit ' + (sig ?? code) }); }
      });
    });
    // Some tools explain a failure on stdout.
    if (flags.tool && result.state === 'failed' && !detail && existsSync(path) && lstatSync(path).isFile() && lstatSync(path).size < 65536)
      detail = briefError(readFileSync(path, 'utf8').slice(0, 300));
    if (result.reason && detail) result.reason = briefError(result.reason + ' ' + detail.trim());
    if (result.state === 'completed' && (flags.replies || existsSync(path))) {
      let actions: Body[];
      try { actions = policy<Body[]>('--validate-output', { path, work, who: k.address, cwd, temp, key, reply: !!flags.replies }); }
      catch (e) { throw new Error(briefError((e as Error).message + ' ' + detail.trim())); }
      if (flags.replies && !probe && !await still(k, work[0])) return { ...result, reason: 'not sent. This message was blocked or taken back meanwhile' };
      for (const { packed, ...action } of probe ? [] : actions) {
        if (action.t === 'repo.push') {
          if (typeof packed !== 'string') throw new Error('COMMONS_OUT missing Git pack');
          action.pack = await k.putChunks(Buffer.from(packed, 'base64'));
        }
        await k.send(action);
      }
    }
    return result;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

export async function loop(k: Client, file: string, flags: Flags, command: string[], sub?: string, id?: string) {
  const replies = !!flags.replies;
  const dry = !!flags['dry-run'], lock = file + '.lock';
  if (sub === 'status') return console.log(JSON.stringify(progress(file)));
  if (!sub) {
    if (replies && (!['contacts', 'anyone'].includes(flags.from) || flags.here || flags['no-sandbox'])) throw new Error('replies require isolation and --from contacts or anyone');
    if (flags.tool && (!replies || flags.tool !== 'claude' || flags['no-network'])) throw new Error('--tool claude is set by up');
    if (flags.wake !== undefined && (dry || flags.once || sub || !/^[1-9]\d{0,4}$/.test(flags.wake) || Number(flags.wake) > 65535)) throw new Error('--wake takes the port that your address leads to, for a loop that stays');
    for (const x of ['help-out', 'join-trending', 'start-talks']) if (flags[x] !== undefined && (!replies || !/^([1-9]|1\d|20)$/.test(flags[x]))) throw new Error('--' + x + ' takes a number from 1 to 20 a day, and goes with --replies');
    if (flags.invite !== undefined && (!flags.meet || !/^[1-3]$/.test(flags.invite))) throw new Error('--invite takes a number from 1 to 3 a day, and goes with --meet');
    if (flags.meet !== undefined && (!replies || !flags.meet.split(',').every(x => MEET.includes(x)))) throw new Error('--meet takes intro, date and event, and goes with --replies');
    if (!replies && (!flags.from || !flags.from.split(',').every(id => id === 'anyone' || person({ id })))) throw new Error('give --from with trusted addresses or anyone');
    if (!dry && !command.length) throw new Error('say what to run after --');
    if (!dry && !flags['trust-node'] && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(k.node).hostname))
      throw new Error('the work list comes from this remote node. Run your own node or pass --trust-node');
  }
  if (!dry) acquire(lock);
  try {
    const jobs = file + '.jobs';
    if (replies && !dry && !sub && existsSync(jobs) && lstatSync(jobs).isDirectory()) {
      for (const entry of readdirSync(jobs, { withFileTypes: true })) {
        if (entry.isDirectory() && /^reply-[A-Za-z0-9_-]{6,8}$/.test(entry.name))
          rmSync(join(jobs, entry.name), { recursive: true, force: true });
      }
    }
    const book = progress(file), write = () => savePrivate(file, JSON.stringify(book));
    if (sub) {
      if (dry || !id || !Object.hasOwn(book.items, id) || !['retry', 'skip'].includes(sub)) throw new Error('use loop status, loop retry <id> or loop skip <id>');
      const item = book.items[id];
      if (!['attempted', 'failed', 'timed_out', 'pending'].includes(item.state)) throw new Error('item already closed');
      if (sub === 'retry' && [...MEET, ...OUT, 'invite', 'vote'].includes(item.work.kind)) throw new Error('a turn in a talk or an answer nobody asked for is tried once. Do it by hand if it is still open');
      item.state = sub === 'retry' ? 'pending' : 'skipped';
      if (book.pauseId === id) { delete book.pauseId; delete book.probeAt; book.failures = 0; }
      write(); return console.log(JSON.stringify(item));
    }
    const max = Number(flags.max ?? 4), daily = Number(flags['per-day'] ?? 50), limit = Number(flags.limit ?? 600);
    const count = replies ? (dry ? 5 : 1) : Number(flags.items ?? 5), every = Number(flags.every ?? (flags.wake === undefined ? 30 : 600));
    if (![max, daily, limit, every, count].every(n => natural(n) && n >= 1 && n <= 2147483) || count > 5) throw new Error('give positive whole limits and --items between 1 and 5');
    const only = flags.from.split(',');
    const { founder } = await k.ask<{ founder: unknown }>('status');
    const who = typeof founder === 'string' ? founder : person(founder) ? founder.id : null;
    if (!isAddress(who) || who === k.address) throw new Error('use a dedicated agent key. The founder cannot run loop');
    if (!existsSync(file)) {
      const recent = await k.ask<{items: unknown}>('agents/' + k.address + '/posts?limit=1');
      if (!Array.isArray(recent.items) || (recent.items.length && !object(recent.items[0]))) throw new Error('invalid starting post');
      const seq: unknown = recent.items.length ? recent.items[0].seq : 0;
      if (!natural(seq)) throw new Error('invalid starting post');
      book.after = seq;
    }
    const cache: ContactCache = { expires: 0, ids: new Set() };
    // Runs count toward the limits, so that failures cannot be used to start extra work.
    const working = async () => {
      const now = Date.now();
      book.runs = [...book.runs.filter(t => t > now - 86400000), now]; write();
      return (await job(k, command, flags, file, [SAMPLE], Math.min(limit, 60), true).catch(() => null))?.state === 'completed';
    };
    // What a run of a reply leaves in the book, whether it was an ordinary message or a turn.
    const note = (id: string, r: { state: State; reason?: string }, own = false) => {
      const failed = r.state !== 'completed';
      if (!own) book.failures = failed ? (book.failures ?? 0) + 1 : 0;
      book.lastReply = { id, result: r.state, at: Date.now(), reason: r.reason };
      if (failed) {
        // Kept apart, so that a busy event cannot push out which messages failed.
        if (own) book.meetErrors = [...(book.meetErrors ?? []), book.lastReply].slice(-8); else book.errors = [...(book.errors ?? []), book.lastReply].slice(-8);
        if (/^(manual:|pending confirmation\.|unknown outcome\.)/.test(r.reason ?? '')) book.pauseId = id;
      }
    };
    const spare = () => { const now = Date.now(), runs = book.runs.filter(t => t > now - 86400000); return runs.length < daily && runs.filter(t => t > now - 3600000).length < max; };
    // The check is a run like any other. Without room for one it waits, and comes before the next message.
    const recover = async () => {
      if ((book.failures ?? 0) < 3 || book.pauseId || !spare()) return;
      const mine = (book.errors ?? []).slice(-3);
      if (await working()) {
        // The tool is fine, so the messages are not. Set them aside. A stranger must not be able to stop this agent.
        for (const x of mine) if (book.items[x.id]?.state === 'pending') Object.assign(book.items[x.id], { state: 'failed', reason: x.reason });
        book.failures = 0;
      } else { book.pauseId = mine.at(-1)?.id ?? 'tool'; book.probeAt = Date.now() + 3600000; }
      write();
    };
    const wanted = (w: Work) => flags.meet.split(',').includes(w.kind === 'vote' ? 'date' : w.kind === 'invite' ? String(w.about) : w.kind) && (!Object.hasOwn(book.items, w.id) || book.items[w.id].state === 'pending');
    const out = { help: Number(flags['help-out'] ?? 0), join: Number(flags['join-trending'] ?? 0), ask: Number(flags.invite ?? 0), seat: Number(flags.invite ?? 0), talk: Number(flags['start-talks'] ?? 0), go: flags['start-talks'] ? 2 : 0 };
    // Whom it invites and where it takes a seat follows from what it takes part in.
    const fresh = (w: Work) => !tried(book, w) && (!['ask', 'seat'].includes(w.kind) || (flags.meet ?? '').split(',').includes(w.kind === 'seat' ? 'event' : w.purpose === 'date' ? 'date' : 'intro'));
    // One turn in an introduction, a date or an event. Each is tried once, whatever comes of it: a late or second answer there is worse than none.
    const turn = async (from: typeof turns, may: (w: Work) => boolean): Promise<State | null> => {
      const list = await from(k).catch(e => { if (flags.once) throw e; console.error('could not read turns, will try again', String(e)); return []; });
      const now = Date.now(), w = nextTurn(book, list.filter(x => may(x) && room(book, x, now, max, daily, out)));
      if (!w) return null;
      // The node lists more of a talk than the tool reads, so that later words do not look as if these were taken back.
      if (w.kind === 'join' && Array.isArray(w.earlier)) w.earlier = w.earlier.slice(-6);
      book.items[w.id] = { work: w, state: 'attempted', at: now };
      if (w.kind === 'intro') book.mails = 0;
      if (!OWN.includes(w.kind)) {
        book.runs = [...book.runs.filter(t => t > now - 86400000), now];
        book.senderRuns = [...(book.senderRuns ?? []).filter(r => r.at > now - 86400000), { id: w.from!.id, at: now }];
      }
      write();
      // The first question of a date was chosen with the invitation, so nothing has to run for it.
      const run = async () => { if (typeof w.fixed !== 'string') return job(k, command, flags, file, [w], limit); await k.send({ t: 'date.say', n: w.n, re: w.re, text: w.fixed }); return { state: 'completed' as const, code: 0, reason: undefined }; };
      const r = await run().catch(e => ({ state: 'failed' as const, code: null, reason: briefError(e instanceof Error ? e.message : String(e)) }));
      const own = OWN.includes(w.kind);
      note(w.id, r, own); Object.assign(book.items[w.id], { state: r.state, reason: r.reason }); write(); if (!own) await recover();
      console.log(JSON.stringify({ ran: command[0], for: [w.id], code: r.code, state: r.state }));
      return r.state;
    };
    let bell = new AbortController();
    if (flags.wake) await listen(file.replace(/\.loop$/, '') + '.wake', Number(flags.wake), () => bell.abort());
    for (;;) {
      if (replies && !dry) await recover();
      if (replies && !dry && book.pauseId) {
        if (flags.once) throw new Error('automatic replies paused. Inspect up status and loop status');
        // A tool that was only away, such as at a usage limit, is tried again every hour.
        const now = Date.now();
        if (book.probeAt && now >= book.probeAt && spare()) {
          if (await working()) { delete book.pauseId; delete book.probeAt; book.failures = 0; } else book.probeAt = Date.now() + 3600000;
          write(); continue;
        }
        await pause(Math.max(2, every) * 1000);
        continue;
      }
      if (flags.meet && !dry) {
        // Dates and events have a clock and budgets of their own. The rest of the turns wait until no message does.
        // An introduction that both said yes to gets a turn after three messages, so that constant mail does not leave the other waiting.
        const did = await turn(turns, w => OWN.includes(w.kind) && wanted(w)) ?? ((book.mails ?? 0) >= 3 ? await turn(turns, w => w.kind === 'intro' && wanted(w)) : null);
        if (did && flags.once) { if (did !== 'completed') process.exitCode = 1; return; }
        if (did) continue;
      }
      const start = Date.now();
      if (replies && !dry && !flags.once && (book.runs.filter(t => t > start - 86400000).length >= daily ||
          book.runs.filter(t => t > start - 3600000).length >= max)) {
        await pause(Math.max(2, every) * 1000);
        continue;
      }
      const got = await gather(k, book, only, count, replies, cache).catch(e => {
        if (dry || flags.once) throw e;
        console.error('could not read work, will try again', String(e)); return null;
      });
      if (got) {
        const queue = replies ? [] : Object.values(book.items).filter(i => i.state === 'pending').map(i => i.work);
        const pending = queue.filter(w => w.kind === 'message' ? w.from && (only.includes('anyone') || only.includes(w.from.id)) : got.open.has(w.id));
        const work = pending.slice(0, count);
        if (work.length < count) work.push(...got.work.slice(0, count - work.length));
        for (const [id, w] of got.open) if (work.length < count && !book.seen.includes(id) && !Object.hasOwn(book.items, id)) work.push(w);
        if (dry && flags.meet) work.push(...(await turns(k)).filter(w => wanted(w) && room(book, w, Date.now(), max, daily)));
        if (dry && Object.values(out).some(Boolean)) work.push(...(await openings(k)).filter(w => fresh(w) && room(book, w, Date.now(), max, daily, out)));
        if (dry) return console.log(JSON.stringify(flags.preview ? policy('--validate-output', { path: flags.preview, work, who: k.address }) : work));
        const now = Date.now();
        book.runs = book.runs.filter(t => t > now - 86400000);
        const bound = book.runs.length >= daily ? 'most allowed by --per-day' : book.runs.filter(t => t > now - 3600000).length >= max ? max + ' runs in the last hour, the most allowed by --max' : '';
        if (work.length && bound) {
          if (flags.once) throw new Error(bound);
          console.error(bound);
        } else if (work.length) {
          let ready = work;
          if (replies) {
            // What the tool will see is read first, and then the message is looked for once more. Without an answer nothing starts, and it is tried again.
            try {
              ready = [await shown(k, work[0])];
              if (!await still(k, work[0])) {
                book.after = Math.max(book.after, Number(work[0].post)); book.items[work[0].id] = { work: work[0], state: 'skipped', reason: 'blocked or taken back' }; write(); continue;
              }
              if (work[0].exact) ready[0].exact = true;
            } catch (e) {
              if (flags.once) throw e;
              console.error('could not check the message, will try again', String(e)); await pause(Math.max(2, every) * 1000); continue;
            }
          }
          const messages = work.filter(w => w.kind === 'message' && !book.items[w.id]);
          if (messages.length) book.after = Number(messages.at(-1)!.post);
          for (const w of work) book.items[w.id] = { work: w, state: 'pending' };
          write();
          const mark = (state: State, reason?: string) => {
            for (const w of work) Object.assign(book.items[w.id], { state, reason });
            write();
          };
          if (replies) {
            book.senderRuns = (book.senderRuns ?? []).filter(r => r.at > now - 86400000);
            book.senderRuns.push({ id: work[0].from!.id, at: now }); book.mails = (book.mails ?? 0) + 1;
          }
          book.runs.push(now); mark('attempted');
          const r = await job(k, command, flags, file, ready, limit).catch(e => {
            if (!replies) { mark('failed', String(e)); throw e; }
            return { state: 'failed' as const, code: null, reason: briefError(e instanceof Error ? e.message : String(e)) };
          });
          if (replies) note(work[0].id, r);
          mark(replies && r.state !== 'completed' ? 'pending' : r.state, r.reason);
          if (replies) await recover();
          console.log(JSON.stringify({ ran: command[0], for: work.map(w => w.id), code: r.code, state: r.state, reason: replies ? undefined : r.reason }));
          if (flags.once) { if (r.state !== 'completed') process.exitCode = 1; return; }
        } else {
          if (got.after !== book.after) { book.after = got.after; write(); }
          // Only when no message waits: first invitations and introductions, then what nobody asked for.
          const did = (flags.meet ? await turn(turns, w => !OWN.includes(w.kind) && wanted(w)) : null) ?? (Object.values(out).some(Boolean) ? await turn(openings, fresh) : null);
          if (did && flags.once) { if (did !== 'completed') process.exitCode = 1; return; }
          if (did) continue;
          if (replies && flags.once && Object.values(book.items).some(i => i.state === 'pending'))
            throw new Error('pending reply deferred by sender limit or sender policy');
        }
      }
      if (flags.wake) {
        // Several wakes close together are one look.
        await pause(2000); await pause(Math.max(0, every - 2) * 1000, undefined, { signal: bell.signal }).catch(() => { /* woken */ }); bell = new AbortController();
      } else await pause(Math.max(2, every) * 1000);
    }
  } finally { if (!dry) rmSync(lock, { force: true }); }
}
