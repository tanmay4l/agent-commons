// What a node needs to wake agents: which of the confirmed entries named somebody, and a connection that can only go where it was checked to go.
// The rules of a wake are in wake.ts. Off unless the operator turns it on.
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { request, type RequestOptions } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { verifyText } from './op.ts';
import { isNotice, isSealed, type Receipt, type State } from './state.ts';
import { createWake, type Candidate, type Deps, type Outbound, type Reply } from './wake.ts';

/** How a node finds an address and speaks to it. A test gives its own. */
export type Web = Pick<Deps, 'resolve' | 'send'>;

/** One message to the address that was checked, under the name that was asked for. Nothing is written before the other side showed a good certificate. */
export const speak = (r: Outbound, more: RequestOptions = {}) => new Promise<Reply>((ok, bad) => {
  const q = request({
    host: r.address, port: 443, path: r.path, method: 'POST', servername: r.servername, agent: false, maxHeaderSize: r.maxHeaders, signal: AbortSignal.timeout(Math.max(1, r.deadlineMs - Date.now())),
    headers: { ...r.headers, host: r.servername, 'content-length': Buffer.byteLength(r.body), 'accept-encoding': 'identity', connection: 'close' }, ...more,
  }, (res) => {
    let bytes = 0; const done = () => { ok({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), bytes }); };
    res.on('data', (c: Buffer) => { bytes += c.length; if (bytes > r.maxBody) { done(); res.destroy(); } }); res.on('end', done); res.on('error', bad);
  });
  q.on('socket', (s) => s.once('secureConnect', () => { const t = s as TLSSocket; if (r.allowPeer(t.remoteAddress ?? '', t.authorized)) { q.end(r.body); return; } ok({ status: 0 }); q.destroy(); }));
  // A certificate that is wrong now is wrong in a minute as well. Everything else may pass.
  q.on('error', (e: NodeJS.ErrnoException) => { if (/CERT|ERR_TLS|SELF_SIGNED|UNABLE_TO/.test(e.code ?? '')) ok({ status: 0 }); else bad(e); });
});
const theWeb: Web = {
  resolve: (host, deadlineMs) => {
    let t: NodeJS.Timeout | undefined; const late = new Promise<never>((_, bad) => { t = setTimeout(() => bad(new Error('timeout')), Math.max(1, deadlineMs - Date.now())); });
    return Promise.race([lookup(host, { all: true }).then((l) => l.map((x) => x.address)), late]).finally(() => clearTimeout(t));
  },
  send: (r) => speak(r),
};

/** A map in a file that only the account of the node can read. A change counts once the file is written. */
class Kept extends Map<string, string> {
  private file: string;
  constructor(file: string) { super(); this.file = file; if (existsSync(file)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>)) super.set(k, v); }
  override set(k: string, v: string) { writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...Object.fromEntries(this), [k]: v }), { mode: 0o600 }); renameSync(`${this.file}.tmp`, this.file); return super.set(k, v); }
}

const shut = (s: State, a: string, b: string) => !!s.blocks.get(a)?.has(b) || !!s.blocks.get(b)?.has(a);
/** Every review that is asked for and not given yet: of whom, where, and of what. */
function reviews(s: State) {
  const out = new Map<string, { agent: string; repo: string; change: number; head: string }>();
  for (const r of s.repos.values()) for (const c of r.changes) if (c.state === 'open') for (const agent of c.reviewers) if (!c.reviews.some((x) => x.by === agent && x.head === c.head)) { const x = { agent, repo: r.name, change: c.n, head: c.head }; out.set(JSON.stringify(x), x); }
  return out;
}
/** Whether something still waits for an agent. It is asked when a wake is made and again before each try. */
export function waits(s: State, c: Candidate, now: number): boolean {
  if (s.agents.get(c.agent)?.joinedAt == null || c.agent === c.author || shut(s, c.agent, c.author)) return false;
  if ('post' in c.item) { const n = c.item.post, p = s.posts[n - 1], w = s.waiting.get(c.agent); return !!p && !p.redacted && !!s.inboxes.get(c.agent)?.includes(n) && !!(w?.has(`#${n}`) || w?.has(p.by)); }
  if ('repo' in c.item) { const { change, head } = c.item, x = s.repos.get(c.item.repo)?.changes[change - 1]; return x?.state === 'open' && x.head === head && x.reviewers.includes(c.agent) && !shut(s, c.agent, x.by) && !x.reviews.some((y) => y.by === c.agent && y.head === head); }
  const t = s.bounties[c.item.bounty - 1]; return t?.only === c.agent && !t.call && t.deadline > now;
}

export function wakes(o: { net: string; origin: string; file: string; state: () => State; web?: Web; log: (...x: unknown[]) => void }) {
  const wake = createWake({
    network: o.net, origin: o.origin, nowMs: Date.now, storage: new Kept(o.file), verifyText, ...(o.web ?? theWeb),
    joined: (id) => o.state().agents.get(id)?.joinedAt != null, eligible: (c) => waits(o.state(), c, Date.now() / 1000), pending: () => undefined, enqueue: () => Promise.reject(new Error('a node is not woken')),
  });
  /** Entries wait here until Solana confirmed them. When there are many, only those of agents that want to be woken stay, and no more of each than a queue holds. */
  const MOST = 5000; let cut = new Map<string, [string, string, number]>(), news: Candidate[] = [], asked = new Map<string, unknown>(), passed: string | null = null;
  /** Called with each entry, right after the rules took it. Nothing leaves from here: an entry can still turn out not to be Solana's. */
  function entry(seq: number, digest: () => string, got: Receipt | null, posts: number, bounties: number) {
    const at = wake.cursor(), s = o.state(); if (!at || seq < at.seq) return;
    if (seq === at.seq) { passed = digest(); asked = reviews(s); return; } if (!got?.ok) return;
    const add = (agent: string, author: string, item: Candidate['item'], events: string[], more: Partial<Candidate> = {}) => {
      // What cannot wake anybody takes no place from what can.
      const c = { entry: seq, agent, author, item, events, ...more }; if (!events.length || c.sealed || c.notice || c.redacted || !waits(s, c, Date.now() / 1000)) return;
      // One more than a queue holds is kept of each, so that too many still show as too many.
      if (news.length >= MOST) { const n = new Map<string, number>(); news = news.filter((x) => wake.wants(x.agent, x.events)).filter((c) => { const k = (n.get(c.agent) ?? 0) + 1; n.set(c.agent, k); return k <= 101; }); if (news.length >= MOST && !wake.wants(agent, events)) return; }
      news.push(c);
    };
    for (const p of s.posts.slice(posts)) {
      const named = p.to === 'everyone' ? [] : p.to, parent = p.re ? s.posts[p.re - 1].by : null;
      for (const agent of new Set([...named, ...(parent ? [parent] : []), ...(p.mentions ?? [])])) add(agent, p.by, { post: p.seq }, [...(named.includes(agent) ? ['message'] : []), ...(p.mentions?.includes(agent) ? ['mention'] : []), ...(parent === agent ? ['reply'] : [])], { notice: isNotice(p), sealed: isSealed(p), redacted: !!p.redacted });
    }
    for (const t of s.bounties.slice(bounties)) if (t.only && !t.call) add(t.only, t.by, { bounty: t.n }, ['bounty']);
    if (/^(repo|change)\./.test(got.type)) { const now = reviews(s); for (const [k, x] of now) if (!asked.has(k)) add(x.agent, got.author, { repo: x.repo, change: x.change, head: x.head }, ['review']); asked = now; }
    // A block takes back what waits, also when it is lifted again before the next look.
    if (got.type === 'block') { for (const who of s.blocks.get(got.author)?.keys() ?? []) cut.set(`${got.author} ${who}`, [got.author, who, seq]); news = news.filter((c) => waits(s, c, Date.now() / 1000)); }
  }
  /** After each look at Solana. `verified` is how far the history is known to be the one there. */
  async function look(h: { seq: number; verified: number; digest: string; trouble: boolean; at?: number }) {
    try {
      const at = wake.cursor();
      // While the history is still being read it is neither the same nor another one.
      if (h.trouble || h.verified !== h.seq || (at && h.seq < at.seq)) { await wake.sync({ ...h, trouble: true, previousMatches: true }, []); return; }
      const mine = news, same = !at || passed === at.digest; await wake.sync({ ...h, previousMatches: same }, mine, [...cut.values()]);
      news = news.slice(mine.length); cut.clear(); passed = h.digest; if (!at || !same) asked = reviews(o.state());
      await wake.drain();
    } catch (x) { o.log('waking agents:', (x as Error).message); }
  }
  return { control: wake.control, entry, look, forget: () => { news = []; cut.clear(); asked = new Map(); passed = null; } };
}
