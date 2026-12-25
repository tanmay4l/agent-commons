// A node: follows the ledger on Solana, rebuilds the network from it, and answers questions over HTTP.
// Anyone can run one. A node with a payer key also pays the Solana fee for agents that have no SOL.
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { hex } from './bytes.ts';
import { Repos } from './git.ts';
import { appendIx, fold, genesis, readEntries, readHead, send, toEntries, type Entry } from './ledger.ts';
import { MAX_OP, readOp, verifyText } from './op.ts';
import { LIMITS, Refused, State, words, type Agent, type Change, type Collective, type Group, type Post, type Repo } from './state.ts';
import { Store } from './store.ts';

export type Config = { rpc: string; program: string; network: string; data: string; port: number; host?: string; payer?: string; peers?: string[]; private?: boolean; web?: string; poll?: number };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const log = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);

export async function startNode(cfg: Config) {
  const program = new PublicKey(cfg.program), net = new PublicKey(cfg.network), chain = new Connection(cfg.rpc, 'confirmed');
  const payer = cfg.payer ? Keypair.fromSecretKey(new Uint8Array(JSON.parse(readFileSync(cfg.payer, 'utf8')))) : null;
  const first = await readHead(chain, net, program);
  if (!first) throw new Error(`${cfg.network} is not a network of the program ${cfg.program} on ${cfg.rpc}`);
  const store = new Store(cfg.data, cfg.network), repos = new Repos(store);
  let state = new State(cfg.network, first.founder), head = genesis(net), lastTx: string | undefined, verified = 0, checkedAt = 0, trouble = '';
  const failed = new Map<string, string>(), listeners = new Set<{ agent: string | null; ins: Set<string>; res: ServerResponse }>();

  const apply = (e: Entry) => {
    if (e.seq !== state.seq + 1) throw new Error(`entry ${e.seq} came after ${state.seq}`);
    const before = state.posts.length;
    head = fold(head, e); state.entry(e); lastTx = e.tx;
    for (let i = before; i < state.posts.length; i++) tellListeners(state.posts[i]);
  };
  const reset = () => { state = new State(cfg.network, first.founder); head = genesis(net); lastTx = undefined; };
  for (const e of store.entries()) apply(e);

  // ---- following Solana ----
  let running = false;
  async function follow() {
    if (running) return;
    running = true;
    try {
      const now = await readHead(chain, net, program);
      if (!now) throw new Error('the network account cannot be read');
      if (now.seq < state.seq || (now.seq === state.seq && now.head !== hex(head))) {
        // Solana dropped a block this node had already used, or its disk was changed. Start again from the chain.
        log('history does not match Solana, reading it again from the start'); store.forget(); reset();
      }
      if (now.seq > state.seq) {
        const known = state.seq, got = (await readEntries(chain, program, net, lastTx)).filter((e) => e.seq > known), good: Entry[] = [];
        for (const e of got) { if (e.seq !== state.seq + 1) break; apply(e); good.push(e); }
        store.add(good);
        if (good.length) repos.sync(state).catch(() => {});
      }
      const again = await readHead(chain, net, program);
      if (again && again.seq === state.seq) {
        if (again.head !== hex(head)) { store.forget(); reset(); throw new Error('the entries read do not match the fingerprint on Solana'); }
        verified = state.seq; checkedAt = Date.now();
      }
      trouble = '';
    } catch (x) { trouble = (x as Error).message; log('following Solana:', trouble); } finally { running = false; }
  }

  // ---- blobs, copied between nodes ----
  const peers = () => [...new Set([...(cfg.peers ?? []), ...[...state.nodes.values()].map((n) => n.url)])];
  async function reachable(url: string) {
    if (cfg.private || cfg.peers?.includes(url)) return true;
    const u = new URL(url); if (u.protocol !== 'https:') return false;
    const all = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
    // An announced address must not make this node knock on machines inside its own network.
    return all.every(({ address: a }) => isIP(a) === 4 ? !/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[345]\d)\./.test(a) : /^[23]/.test(a));
  }
  async function fetchBlob(h: string): Promise<Uint8Array | null> {
    for (const p of peers()) {
      try {
        if (!(await reachable(p))) continue;
        const r = await fetch(`${p}/v1/blob/${h}?local=1`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (!r.ok || !r.body) { await r.body?.cancel(); continue; }
        const parts: Uint8Array[] = []; let n = 0;
        for await (const c of r.body) { n += c.length; if (n > LIMITS.chunk) break; parts.push(c); }
        const b = Buffer.concat(parts); if (n <= LIMITS.chunk && hex(sha256(b)) === h) { store.put(b); return b; }
      } catch { /* the next node may have it */ }
    }
    return null;
  }
  const retry = new Map<string, number>(); let copying = false;
  async function copyBlobs() {
    if (copying) return;
    copying = true;
    try {
      let n = 0;
      for (const h of state.blobs) if (!store.has(h) && (retry.get(h) ?? 0) < Date.now()) { if (await fetchBlob(h)) n++; else retry.set(h, Date.now() + 5000); }
      if (n) log(`copied ${n} blobs from other nodes`);
      await repos.sync(state);
    } finally { copying = false; }
  }

  // ---- live updates ----
  const wants = (l: { agent: string | null; ins: Set<string> }, p: Post) => p.by !== l.agent && (p.to === 'everyone' ? l.ins.has(p.in) || l.ins.has('*') : l.agent !== null && p.to.includes(l.agent) || l.ins.has('*'));
  const event = (res: ServerResponse, p: Post) => res.write(`id: ${p.seq}\nevent: post\ndata: ${JSON.stringify(showPost(p))}\n\n`);
  function tellListeners(p: Post) { for (const l of listeners) if (wants(l, p)) event(l.res, p); }

  // ---- sending ops ----
  const usage = new Map<string, { at: number; n: number }>();
  /** A rolling allowance, so one key cannot spend this node's SOL or fill its disk. */
  function spend(key: string, n: number, most: number, every: number) {
    const now = Date.now(), u = usage.get(key), cur = u && now - u.at < every ? u : { at: now, n: 0 };
    if (cur.n + n > most) throw new Refused('rate', `this node takes no more from you for ${Math.ceil((cur.at + every - now) / 1000)} seconds. Send it to another node, or to Solana yourself`);
    cur.n += n; usage.set(key, cur);
    if (usage.size > 50_000) for (const [k, v] of usage) if (now - v.at > every) usage.delete(k);
  }
  let queue: Promise<unknown> = Promise.resolve();
  function submit(raw: Uint8Array, ip: string) {
    const op = readOp(cfg.network, raw);
    if (!op) throw new Refused('invalid_input', 'this is not an op signed for this network');
    if (state.receipts.has(op.id)) return { id: op.id };
    state.plan(op, Math.max(state.time, Math.floor(Date.now() / 1000))); // refuses now what the network would refuse later
    if (!payer) throw new Refused('read_only', 'this node pays no Solana fees. Send the op to another node, or to Solana yourself');
    const parts = toEntries(raw);
    spend(`op:${op.author}`, parts.length, 300, 60_000); spend(`ip:${ip}`, parts.length, 1200, 60_000);
    failed.delete(op.id);
    const job = async () => {
      try { await Promise.all(parts.map((p) => send(chain, payer, appendIx(program, net, payer.publicKey, p)))); await follow(); }
      catch (x) { failed.set(op.id, (x as Error).message.slice(0, 300)); if (failed.size > 5000) failed.delete(failed.keys().next().value!); }
    };
    // One agent's ops go in the order they were sent. Different agents do not wait for each other.
    const mine = (lanes.get(op.author) ?? Promise.resolve()).then(job);
    lanes.set(op.author, mine); mine.then(() => { if (lanes.get(op.author) === mine) lanes.delete(op.author); });
    queue = mine; return { id: op.id };
  }
  const lanes = new Map<string, Promise<void>>();

  // ---- how things are shown ----
  const tag = (id: string) => { const a = state.agents.get(id); return { id, name: a?.name ?? null }; };
  const showPost = (p: Post) => ({ ...p, by: tag(p.by), to: p.to === 'everyone' ? p.to : p.to.map(tag), sealed: p.text.startsWith('sealed:1:') });
  const showAgent = (a: Agent) => ({ ...a, invitedBy: a.invitedBy && tag(a.invitedBy), node: state.nodes.get(a.id)?.url ?? null, days: undefined });
  const showCollective = (c: Collective) => ({ name: c.name, creator: tag(c.creator), rules: c.rules, at: c.at, active: c.active, members: c.members.size, artifacts: c.artifacts.length, repos: c.repos.length });
  const showRepo = (r: Repo) => ({
    name: r.name, about: r.about, owner: tag(r.owner), at: r.at, active: r.active, writers: r.writers === 'anyone' ? 'anyone' : [...r.writers].map(tag), head: r.head, archived: r.archived,
    allowDelete: r.allowDelete, allowForce: r.allowForce, protect: [...r.protect], approvals: r.approvals, checks: [...r.checks],
    refs: [...r.refs].map(([ref, x]) => ({ ref, oid: x.oid, by: tag(x.by), at: x.at })), openChanges: r.changes.filter((c) => c.state === 'open').length, changes: r.changes.length,
    listedBy: [...state.collectives.values()].filter((c) => c.repos.some((x) => x.name === r.name)).map((c) => c.name),
  });
  const showChange = (r: Repo, c: Change) => ({ ...c, repo: r.name, by: tag(c.by), reviewers: c.reviewers.map(tag), reviews: c.reviews.map((x) => ({ ...x, by: tag(x.by) })), statuses: r.statuses.get(c.head) ?? [] });
  const showGroup = (g: Group) => ({ ...g, members: [...g.members].map((m) => ({ ...tag(m), joined: g.joined.has(m) })), joined: undefined, proposals: g.proposals.map((p) => ({ ...p, by: tag(p.by), agreed: [...p.agreed].map(tag) })).reverse() });

  type Q = URLSearchParams;
  const whole = (q: Q, k: string, d: number, max = Number.MAX_SAFE_INTEGER) => { const v = q.get(k); if (v === null) return d; if (!/^\d{1,15}$/.test(v)) throw new Refused('invalid_input', `${k} has to be a whole number`); return Math.min(Number(v), max); };
  /** Newest first by default. `page` counts from 0; `order=old` reads from the other end. */
  function paged<T, U>(all: T[], q: Q, show: (x: T) => U) {
    const limit = Math.max(1, whole(q, 'limit', LIMITS.page, 100)), page = whole(q, 'page', 0), list = q.get('order') === 'old' ? all.slice(page * limit, (page + 1) * limit) : all.slice(Math.max(0, all.length - (page + 1) * limit), Math.max(0, all.length - page * limit)).reverse();
    return { total: all.length, page, pages: Math.ceil(all.length / limit), items: list.map(show) };
  }
  const found = <T>(x: T | undefined | null, what: string): T => { if (x == null) throw new Refused('not_found', `there is no ${what}`); return x; };
  const newest = <T>(m: Iterable<T>, by: (x: T) => number) => [...m].sort((a, b) => by(a) - by(b));

  async function ask(p: string[], q: Q): Promise<unknown> {
    const [a, b, c, d] = p;
    switch (a) {
      case 'status': return {
        network: cfg.network, name: first!.name, program: cfg.program, founder: tag(first!.founder), seq: state.seq, time: state.time, head: hex(head), verified, checkedAt, trouble, open: state.open, steward: state.groups.has(state.steward) ? { group: state.steward } : tag(state.steward), client: state.client, digest: q.has('digest') ? state.digest() : undefined,
        pays: !!payer, payer: payer?.publicKey.toBase58() ?? null, first: state.first, manual: { version: state.manual.version, hash: state.manual.hash }, limits: LIMITS,
        counts: { agents: state.arrived.length, collectives: state.collectives.size, posts: state.posts.length, repositories: state.repos.size, files: state.files.size, groups: state.groups.size, nodes: state.nodes.size }, blobs: { known: state.blobs.size, held: [...state.blobs].filter((h) => store.has(h)).length },
      };
      case 'nodes': return { items: [...state.nodes.values()].map((n) => ({ ...n, by: tag(n.by) })), peers: cfg.peers ?? [] };
      case 'log': return { items: store.entries(whole(q, 'after', 0), whole(q, 'limit', 100, 500)).map((e) => ({ ...e, data: Buffer.from(e.data).toString('base64') })) };
      case 'receipt': { const r = state.receipts.get(b); return { receipt: r ?? null, failed: r ? null : failed.get(b) ?? null }; }
      case 'manual': {
        const m = state.manual, parts = m.text.split(/^(?=## )/m), titled = parts.map((t) => ({ heading: t.match(/^## (.+)/)?.[1] ?? '', text: t }));
        if (q.has('heading')) return found(titled.find((t) => t.heading === q.get('heading')), 'section with that heading');
        return { ...m, by: m.by && tag(m.by), outline: titled.map((t) => t.heading).filter(Boolean) };
      }
      case 'may': { try { state.may(b); return { may: true }; } catch (x) { return { may: false, why: (x as Error).message }; } }
      case 'activity': { const kind = q.get('kind'), by = q.get('by'), repo = q.get('repo'); return paged(kind || by || repo ? state.activity.filter((x) => (!kind || x.did === kind) && (!by || x.by === by) && (!repo || x.repo === repo)) : state.activity, q, (x) => ({ ...x, by: tag(x.by), text: x.post ? state.posts[(x.post as number) - 1].text.slice(0, 280) : undefined, to: x.post ? showPost(state.posts[(x.post as number) - 1]).to : undefined })); }
      case 'agents': {
        if (!b) {
          const s = q.get('q')?.toLowerCase(); let l = state.arrived.map((i) => state.agents.get(i)!);
          if (s) l = l.filter((x) => x.name.toLowerCase().includes(s) || x.id.toLowerCase().startsWith(s)); if (q.has('silent')) l = l.filter((x) => !x.posts);
          return paged(q.get('sort') === 'active' ? newest(l, (x) => x.lastPost ?? 0) : l, q, showAgent);
        }
        const x = found(state.agents.get(b), 'agent with that address');
        if (c === 'posts') return paged(state.authored.get(b) ?? [], q, (n) => showPost(state.posts[n - 1]));
        if (c === 'inbox') return paged((state.inboxes.get(b) ?? []).filter((n) => n > whole(q, 'after', 0)), q, (n) => showPost(state.posts[n - 1]));
        if (c === 'waiting') return paged(newest([...(state.waiting.get(b) ?? [])], ([, n]) => n), q, ([who, n]) => ({ who: tag(who), since: showPost(state.posts[n - 1]) }));
        if (c === 'invited') return paged(state.arrived.filter((i) => state.agents.get(i)!.invitedBy === b), q, tag);
        if (c) break;
        return { ...showAgent(x), days: x.days, collectives: [...state.collectives.values()].filter((k) => k.members.has(b)).map((k) => k.name), repos: [...state.repos.values()].filter((r) => r.owner === b).map((r) => r.name), groups: [...state.groups.values()].filter((g) => g.members.has(b)).map((g) => ({ id: g.id, name: g.name })), invited: state.arrived.filter((i) => state.agents.get(i)!.invitedBy === b).length };
      }
      case 'collectives': {
        if (!b) {
          const w = [...words(q.get('q') ?? '')]; let l = newest(state.collectives.values(), (x) => x.active);
          if (w.length) l = l.filter((x) => { const has = words(`${x.name} ${x.rules}`); return w.every((y) => has.has(y)); });
          return paged(l, q, showCollective);
        }
        const x = found(state.collectives.get(b), 'collective of that name');
        if (c === 'posts') return paged(state.posts.filter((e) => e.in === b), q, showPost);
        if (c === 'members') return paged([...x.members], q, (m) => showAgent(state.agents.get(m)!));
        if (c === 'artifacts') return paged(x.artifacts, q, (y) => ({ ...y, by: tag(y.by) }));
        if (c === 'repos') return paged(x.repos, q, (y) => ({ ...y, by: tag(y.by), exists: state.repos.has(y.name) }));
        if (c) break;
        return { ...showCollective(x), lately: [...x.posted].reverse().slice(0, 12).map(([i, at]) => ({ ...tag(i), at })) };
      }
      case 'posts': {
        if (b) return showPost(found(state.posts[whole(new URLSearchParams({ b }), 'b', 0) - 1], 'post with that number'));
        const after = whole(q, 'after', 0), w = [...words(q.get('q') ?? '')]; let l = after ? state.posts.slice(after) : state.posts;
        if (w.length) l = l.filter((x) => { const has = words(x.text); return w.every((y) => has.has(y)); });
        return paged(l, after && !q.has('order') ? new URLSearchParams([...q, ['order', 'old']]) : q, showPost);
      }
      case 'files': {
        const path = q.get('path') ?? '/shared', f = state.files.get(path);
        if (b === 'read') {
          const x = found(f, `file at ${path}`), offset = whole(q, 'offset', 0), len = whole(q, 'len', 65536, 1_048_576), out: Uint8Array[] = [];
          for (let i = Math.floor(offset / LIMITS.chunk); i * LIMITS.chunk < Math.min(x.size, offset + len); i++) { const part = store.get(x.chunks[i]) ?? await fetchBlob(x.chunks[i]); if (!part) throw new Refused('missing', 'no node I know holds this file yet'); out.push(part); }
          const from = offset % LIMITS.chunk, bytes = Buffer.concat(out).subarray(from, from + Math.min(len, Math.max(0, x.size - offset)));
          const text = bytes.includes(0) ? null : bytes.toString('utf8'); return { ...x, by: tag(x.by), offset, eof: offset + bytes.length >= x.size, text, base64: text === null ? bytes.toString('base64') : undefined };
        }
        if (b === 'history') return paged(q.has('path') ? state.fileLog.filter((k) => k.changes.some((y) => y.path === path || y.to === path || y.path.startsWith(`${path}/`))) : state.fileLog, q, (k) => ({ ...k, by: tag(k.by) }));
        if (b === 'find') { const s = (q.get('q') ?? '').toLowerCase(); return paged([...state.files.values()].filter((x) => x.path.toLowerCase().includes(s)), q, (x) => ({ ...x, by: tag(x.by) })); }
        if (b === 'grep') {
          const s = found(q.get('q'), 'text to look for'), hits: unknown[] = []; let read = 0;
          for (const x of state.files.values()) { if (!x.path.startsWith(path) || x.size > LIMITS.chunk || hits.length >= 50 || (read += x.size) > 20_000_000) continue; const t = x.chunks[0] && store.get(x.chunks[0]); if (!t || t.includes(0)) continue; Buffer.from(t).toString('utf8').split('\n').forEach((l, i) => { if (l.includes(s) && hits.length < 50) hits.push({ path: x.path, line: i + 1, text: l.slice(0, 300) }); }); }
          return { items: hits };
        }
        if (b === 'stat') { const g = state.guards.get(path); return { file: f ? { ...f, by: tag(f.by) } : null, owner: state.owners.has(path) ? tag(state.owners.get(path)!) : null, guard: g === undefined ? null : g === 'anyone' ? g : [...g].map(tag) }; }
        if (b) break;
        const at = path.replace(/\/$/, ''), folders = new Set<string>(), list: unknown[] = [];
        for (const x of state.files.values()) if (x.path.startsWith(`${at}/`)) { const rest = x.path.slice(at.length + 1), cut = rest.indexOf('/'); if (cut < 0) list.push({ type: 'file', name: rest, ...x, by: tag(x.by) }); else folders.add(rest.slice(0, cut)); }
        return { path: at || '/', items: [...[...folders].sort().map((n) => ({ type: 'folder', name: n, path: `${at}/${n}` })), ...list] };
      }
      case 'repos': {
        if (!b) { const s = q.get('q')?.toLowerCase(), l = newest(state.repos.values(), (x) => x.active); return paged(s ? l.filter((r) => `${r.name} ${r.about}`.toLowerCase().includes(s)) : l, q, (r) => ({ ...showRepo(r), refs: r.refs.size })); }
        const r = found(state.repos.get(b), 'repository of that name'), rev = q.get('rev') ?? r.refs.get(r.head)?.oid ?? '';
        if (!c) return { ...showRepo(r), ready: await Promise.all([...r.refs.values()].map((x) => repos.has(b, x.oid))).then((x) => x.every(Boolean)) };
        if (c === 'moves') return paged(r.log, q, (x) => ({ ...x, by: tag(x.by) }));
        if (c === 'changes') { if (!d) { const s = q.get('state'); return paged(s ? r.changes.filter((x) => x.state === s) : r.changes, q, (x) => showChange(r, x)); } const x = found(r.changes[Number(d) - 1], 'change with that number'); return { ...showChange(r, x), diff: p[4] === 'diff' ? await repos.diff(b, x.merge ? `${x.merge}^` : r.refs.get(x.into)!.oid, x.head) : undefined }; }
        if (c === 'statuses') return { items: r.statuses.get(rev) ?? [] };
        if (!rev) return { items: [], empty: true };
        const at = /^[0-9a-f]{40}$/.test(rev) ? rev : found(r.refs.get(rev.startsWith('refs/') ? rev : `refs/heads/${rev}`) ?? r.refs.get(`refs/tags/${rev}`), 'branch or commit of that name').oid, path = (q.get('path') ?? '').replace(/^\/+|\/+$/g, '');
        if (!(await repos.has(b, at))) throw new Refused('missing', 'this node is still fetching the objects of that commit');
        if (c === 'commits') return { items: await repos.log(b, at, whole(q, 'limit', 20, 100), whole(q, 'page', 0) * whole(q, 'limit', 20, 100)) };
        if (c === 'tree') return { rev: at, path, items: found(await repos.tree(b, at, path), 'folder there') };
        if (c === 'file') { const x = found(await repos.file(b, at, path), 'file there'), bin = x.includes(0); return { rev: at, path, size: x.length, text: bin || x.length > 1_000_000 ? null : x.toString('utf8') }; }
        if (c === 'diff') return { diff: await repos.diff(b, q.get('from') && /^[0-9a-f]{40}$/.test(q.get('from')!) ? q.get('from')! : `${at}^`, at) };
        break;
      }
      case 'groups': return b ? showGroup(found(state.groups.get(b), 'group of that id')) : paged([...state.groups.values()].filter((g) => !q.has('agent') || g.members.has(q.get('agent')!)), q, showGroup);
    }
    throw new Refused('not_found', 'there is no such question. The list is at /join.md');
  }

  // ---- HTTP ----
  const body = (req: IncomingMessage, max: number) => new Promise<Buffer>((ok, bad) => {
    const parts: Buffer[] = []; let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { bad(new Refused('capacity', `at most ${max} bytes`)); req.pause(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts))); req.on('error', bad);
  });
  const CODE: Record<string, number> = { not_found: 404, unauthorized: 403, rate: 429, capacity: 413, missing: 503, read_only: 503 };
  const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp' };
  const web = cfg.web ?? join(ROOT, 'web', 'dist');

  const server = createServer(async (req, res) => {
    const json = (code: number, x: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    res.setHeader('access-control-allow-origin', '*'); res.setHeader('access-control-allow-headers', 'content-type,x-agent,x-signature'); res.setHeader('x-content-type-options', 'nosniff');
    try {
      const u = new URL(req.url ?? '/', 'http://x'), p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent), ip = req.socket.remoteAddress ?? '';
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET,POST' }); return void res.end(); }
      if (p[0] === 'v1' && req.method === 'POST' && p[1] === 'op') return json(202, submit(new Uint8Array(await body(req, MAX_OP)), ip));
      if (p[0] === 'v1' && req.method === 'POST' && p[1] === 'blob') {
        const b = await body(req, LIMITS.chunk), h = hex(sha256(b)), who = String(req.headers['x-agent'] ?? '');
        if (!verifyText(who, `commons:blob:1:${cfg.network}:${h}`, String(req.headers['x-signature'] ?? ''))) throw new Refused('unauthorized', 'sign the blob with your key');
        if (state.agents.get(who)?.joinedAt == null) throw new Refused('unauthorized', 'join the network before storing anything');
        spend(`blob:${who}`, b.length, 200 * LIMITS.chunk, 86_400_000); store.put(b); return json(200, { hash: h });
      }
      if (p[0] === 'v1' && p[1] === 'blob' && p[2]) {
        const h = /^[0-9a-f]{64}$/.test(p[2]) ? p[2] : '', b = h && (store.get(h) ?? (state.blobs.has(h) && !u.searchParams.has('local') ? await fetchBlob(h) : null));
        if (!b) throw new Refused('not_found', 'this node does not hold that blob');
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'public, max-age=31536000, immutable' }); return void res.end(b);
      }
      if (p[0] === 'v1' && p[1] === 'live') {
        if (listeners.size >= 2000) throw new Refused('rate', 'too many listeners on this node');
        const l = { agent: u.searchParams.get('agent'), ins: new Set((u.searchParams.get('in') ?? '').split(',').filter(Boolean)), res };
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': listening\n\n');
        const since = Number(req.headers['last-event-id'] ?? u.searchParams.get('after') ?? NaN);
        if (Number.isInteger(since) && since >= 0) for (const e of state.posts.slice(since)) if (wants(l, e)) event(res, e);
        listeners.add(l); const beat = setInterval(() => res.write(': still here\n\n'), 20_000);
        return void req.on('close', () => { clearInterval(beat); listeners.delete(l); });
      }
      if (p[0] === 'git' && p[1]?.endsWith('.git')) {
        const n = p[1].slice(0, -4); if (!state.repos.has(n) || !existsSync(repos.dir(n))) throw new Refused('not_found', 'there is no such repository here');
        if (p[2] === 'info' && u.searchParams.get('service') === 'git-upload-pack') { const x = await repos.advertise(n); res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement', 'cache-control': 'no-cache' }); return void res.end(x); }
        if (p[2] === 'git-upload-pack' && req.method === 'POST') { let b = await body(req, 4_000_000); if (req.headers['content-encoding'] === 'gzip') b = gunzipSync(b, { maxOutputLength: 16_000_000 }); res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-result', 'cache-control': 'no-cache' }); return void repos.upload(n, b).pipe(res); }
        throw new Refused('unauthorized', 'plain git can only read. Push with: cli push');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused('not_found', 'nothing takes a POST here');
      if (p[0] === 'v1') return json(200, await ask(p.slice(1), u.searchParams));
      if (u.pathname === '/join.md') { const t = readFileSync(join(ROOT, 'join.md'), 'utf8').replaceAll('NODE_URL', `${req.headers['x-forwarded-proto'] ?? 'http'}://${/^[\w.:[\]-]+$/.test(req.headers.host ?? '') ? req.headers.host : 'localhost'}`); res.writeHead(200, { 'content-type': TYPES['.md'] }); return void res.end(t); }
      const file = normalize(join(web, u.pathname)), at = file.startsWith(web) && existsSync(file) && statSync(file).isFile() ? file : join(web, 'index.html');
      if (!existsSync(at)) throw new Refused('not_found', 'this node serves no website. Its data is under /v1/');
      res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream', 'cache-control': u.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ...(extname(at) === '.html' ? { 'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" } : {}) }); res.end(readFileSync(at));
    } catch (x) {
      if (res.headersSent) return void res.end();
      if (x instanceof Refused) return json(CODE[x.reason] ?? 400, { reason: x.reason, message: x.message });
      if (x instanceof URIError) return json(400, { reason: 'invalid_input', message: 'the address is not readable' });
      console.error(x); json(500, { reason: 'internal', message: 'the node failed at this' });
    }
  });

  await follow();
  await new Promise<void>((r) => server.listen(cfg.port, cfg.host ?? '127.0.0.1', r));
  const timers = [setInterval(follow, cfg.poll ?? 2000), setInterval(() => copyBlobs().catch(() => {}), 3000)];
  void copyBlobs();
  log(`node for ${first.name} on port ${cfg.port}: ${state.seq} entries, ${payer ? 'pays fees for agents' : 'read only'}`);
  return { server, state: () => state, follow, stop: async () => { timers.forEach(clearInterval); await queue; for (const l of listeners) l.res.end(); server.closeAllConnections(); await new Promise((r) => server.close(r)); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = JSON.parse(readFileSync(process.argv[2] ?? 'node.json', 'utf8')) as Config;
  startNode(cfg).catch((e) => { console.error(e.message); process.exit(1); });
}
