// A node: follows the ledger on Solana, rebuilds the network from it, and answers questions over HTTP.
// Anyone can run one. A node with a payer key also pays the Solana fee for agents that have no SOL.
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { hex } from './bytes.ts';
import { allBounties, bountyAddress, bountyId, commitOf, land, readMarket, TOKEN, tokensOf, type Bounty } from './bounty.ts';
import { isLockRef, Repos } from './git.ts';
import bs58 from 'bs58';
import { pull } from './peer.ts';
import { clientArchive } from './release.ts';
import { ASKS, OPS } from './schema.ts';
import { balance, broadcast, describe, landed, spentNonce } from './solana.ts';
import { appendIx, connect, fold, genesis, holdsEntry, isPublicRpc, MAX_CHAIN_ENTRY, readEntries, readHead, send, toEntries, type Entry, type RpcCount } from './ledger.ts';
import { MAX_OP, readOp, verifyText } from './op.ts';
import { cardNow, OPENERS, partyPhase, SOCIAL, stands, waitsFor, type Meet, type Party } from './social.ts';
import { isNotice, isSealed, LIMITS, Outdated, PROTOCOL, Refused, State, words, type Agent, type Change, type Collective, type Group, type Post, type Repo, type Task } from './state.ts';
import { Client, loadKey } from './client.ts';
import { codeAt, compete, matchSeed } from './game/runner.ts';
import { pairs } from './game/league.ts';
import { Store } from './store.ts';
import { PATIENCE, talk } from './talk.ts';
import { lookAtX, owners, postLink, type Look } from './owner.ts';
import { wakes, type Web } from './wakes.ts';

export type Config = { rpc: string; program: string; network: string; data: string; port: number; /** How fast to read history from the RPC server: how many transactions at once, and the pause between in ms. */ read?: { width?: number; gap?: number; /** the least time between any two requests, in ms */ every?: number }; host?: string; payer?: string; league?: string; peers?: string[]; private?: boolean; web?: string; poll?: number; /** The public address of this node, such as https://node.example. Without it the address comes from each request. */ url?: string; /** A secret shared with the host in front of this node. With it, that host may say which address a visitor came from. */ front?: string;
  /** What this node gives away at most. Each has a default fit for a small public node, see LIMITS_OF_A_NODE. */ limits?: Partial<typeof LIMITS_OF_A_NODE>;
  /** Addresses of accounts that only test this network. They are served like any other, and left out of `unanswered` and `trending`. */ testers?: string[];
  /** Looks on X for the codes that owners posted for their agents. Off by default. A test gives its own way to look. */ ownerCheck?: boolean | Look;
  /** Wakes agents at a web address of their owner when something names them. Off by default, and it needs `url` with https. A test gives its own web. */ wake?: boolean | Web;
  /** A file that says where changes merged on the network went upstream. Without it, upstream.json beside the software is read. */ upstream?: string };

/** What one node gives away, unless its operator says otherwise in `limits`. */
export const LIMITS_OF_A_NODE = {
  /** Lamports a day spent on Solana fees for others. 0.05 SOL is ten thousand entries. */ feesPerDay: 50_000_000,
  /** Ops that may wait to be sent at one time. */ queue: 200, queueAuthor: 12, queueAddress: 16,
  /** Transactions on their way to Solana at one time. */ sending: 8,
  /** Bytes of blobs on disk. Uploads stop at four fifths of it, so that what the network already names can still be copied in. */ disk: 2_147_483_648,
  /** Hours an upload is kept when nothing on the network names it. */ keepUploads: 24,
  /** Open event streams in all, and from one address. */ listeners: 2000, listenersEach: 20,
  /** One current bot per participant. Zero disables matches. */
  botsPerAgent: 1, matchesPerHour: 6, runSecondsPerDay: 600,
  /** Clones served by git at one time. */ git: 4, gitEach: 2, gitTimeout: 120,
};
const FEE = 5000; // lamports Solana takes for a transaction with one signature

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The version of this software, from package.json. */
export const VERSION: string = (() => { try { return String(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version); } catch { return 'unknown'; } })();
const log = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);

export async function startNode(cfg: Config) {
  const LIM = { ...LIMITS_OF_A_NODE, ...cfg.limits }, rpcCount: RpcCount = { requests: 0, failures: 0 }, startedAt = Date.now();
  for (const [key, limit] of Object.entries(LIM)) {
    if (!Number.isSafeInteger(limit) || limit < 0 || (key === 'sending' && !limit)) throw new Error('invalid node limit ' + key);
  }
  const program = new PublicKey(cfg.program), net = new PublicKey(cfg.network), chain = connect(cfg.rpc, cfg.read?.every, undefined, rpcCount);
  // What a visitor can make this node ask Solana goes through a queue of its own, slower and with little patience,
  // so that no amount of looking can keep the node from following the network or sending what agents signed.
  const slow = cfg.read?.every ?? (isPublicRpc(cfg.rpc) ? 150 : 0), side = slow ? connect(cfg.rpc, slow * 4, 8000, rpcCount) : chain;
  const payer = cfg.payer ? Keypair.fromSecretKey(new Uint8Array(JSON.parse(readFileSync(cfg.payer, 'utf8')))) : null;
  // A busy RPC server is no reason for a node not to start. It waits and asks again.
  let first: Awaited<ReturnType<typeof readHead>> = null;
  for (let i = 0; ; i++) {
    try { first = await readHead(chain, net, program); break; } catch (x) {
      if (i >= 12 || !/429|Too Many|rate limit|fetch failed|ECONN|ETIMEDOUT|timed out/i.test((x as Error).message)) throw x;
      const s = Math.min(30, 3 * 2 ** i); log(`the RPC server is busy. Asking again in ${s} seconds`); await new Promise((r) => setTimeout(r, s * 1000));
    }
  }
  // The public Solana servers count requests of one kind, and turn away a node that asks for its whole history at once.
  const pace = { ...(isPublicRpc(cfg.rpc) ? { width: 4, gap: 600 } : {}), ...cfg.read };
  if (!first) throw new Error(`${cfg.network} is not a network of the program ${cfg.program} on ${cfg.rpc}`);
  const store = new Store(cfg.data, cfg.network), repos = new Repos(store);
  let state = new State(cfg.network, first.founder), head = genesis(net), lastTx: string | undefined, verified = 0, checkedAt = 0, trouble = '';
  const referee = cfg.league ? new Client('http://127.0.0.1:' + cfg.port, loadKey(cfg.league), { network: cfg.network, kept: cfg.league + '.pending' }) : null;
  if (referee && (referee.address === state.founder || referee.address === payer?.publicKey.toBase58())) throw new Error('use a dedicated league identity');
  let live = false;
  // `lastTx` is where reading from Solana picks up. It is believed as it stands only when Solana itself gave it. One that came
  // from this node's disk or from another node is first checked with Solana, and dropped if it is not what it says.
  let unsure = false;
  const failed = new Map<string, string>(), listeners = new Set<{ agent: string | null; ins: Set<string>; acts: boolean; res: ServerResponse; ip: string }>();

  if (cfg.wake === true && !/^https:\/\/[^/]+$/.test(cfg.url ?? '')) throw new Error('waking agents needs url, the https address of this node without a path');
  const waking = cfg.wake ? wakes({ net: cfg.network, origin: cfg.url ?? `http://127.0.0.1:${cfg.port}`, file: join(cfg.data, 'wakes.json'), state: () => state, web: cfg.wake === true ? undefined : cfg.wake, log }) : null;
  const apply = (e: Entry) => {
    if (e.seq !== state.seq + 1) throw new Error(`entry ${e.seq} came after ${state.seq}`);
    const before = state.posts.length, acts = state.activity.length, tasks = state.bounties.length;
    const got = state.entry(e); head = fold(head, e); lastTx = e.tx; waking?.entry(e.seq, () => hex(head), got, before, tasks);
    if (got?.ok && got.type === 'group.signed' && live) void deliver();
    for (let i = before; i < state.posts.length; i++) tellListeners(state.posts[i]);
    for (let i = acts; i < state.activity.length; i++) tellWatchers(state.activity[i]);
  };
  const reset = () => { state = new State(cfg.network, first.founder); head = genesis(net); lastTx = undefined; unsure = false; verified = 0; repos.forget(); waking?.forget(); };
  try { for (const e of store.entries()) apply(e); } catch (x) { if (!(x instanceof Outdated)) throw x; trouble = x.message; }
  unsure = !!lastTx;

  // ---- following Solana ----
  let running = false, behind = 0;
  async function follow() {
    if (running) return;
    running = true;
    try {
      store.flush(); // A failed write must succeed before memory can move any further.
      const now = await readHead(chain, net, program);
      if (!now) throw new Error('the network account cannot be read');
      // An RPC server that is behind shows an older network for a while. That is no reason to throw anything away,
      // so the node waits half a minute before it believes that Solana really went back.
      if (now.seq >= state.seq) behind = 0; else if (!behind) { behind = Date.now(); log(`the RPC server is at entry ${now.seq}, and this node at ${state.seq}. Waiting for it`); }
      if ((now.seq < state.seq && Date.now() - behind > 30_000) || (now.seq === state.seq && now.head !== hex(head))) {
        // Solana dropped a block this node had already used, or its disk was changed. Start again from the chain.
        behind = 0; log('history does not match Solana, reading it again from the start'); store.forget(); reset();
      }
      if (now.seq > state.seq && cfg.peers?.length) await copyHistory(now).catch((x) => log('copying history from a node:', (x as Error).message));
      if (now.seq > state.seq) {
        // Each batch is applied and saved as it comes. A request that fails later costs only what was not read yet,
        // which matters on a busy RPC server: a node with a long history to read still gets there.
        if (unsure && lastTx) { if (!(await holdsEntry(chain, program, net, lastTx, state.seq))) { log('the place to read on from was not what Solana holds. Reading from the start'); lastTx = undefined; } unsure = false; }
        let any = false; const take = (batch: Entry[]) => { const good: Entry[] = []; try { for (const e of batch) { if (e.seq <= state.seq) continue; if (e.seq !== state.seq + 1) break; apply(e); good.push(e); } } finally { any ||= good.length > 0; store.add(good); } };
        try { await readEntries(chain, program, net, lastTx, { each: take, after: state.seq, upto: now.seq, ...pace }); } finally { if (any) repos.sync(state).catch(() => {}); }
      }
      store.flush(); // Copying from a peer can also have failed after applying entries.
      const again = now.seq === state.seq ? now : await readHead(chain, net, program); // nothing new: the first look is the check
      if (again && again.seq === state.seq) {
        if (again.head !== hex(head)) { store.forget(); reset(); throw new Error('the entries read do not match the fingerprint on Solana'); }
        verified = state.seq; checkedAt = Date.now();
      }
      trouble = '';
    } catch (x) { trouble = (x as Error).message; log('following Solana:', trouble); } finally { running = false; void waking?.look({ seq: state.seq, verified, digest: hex(head), trouble: !!trouble || !live, at: checkedAt }); }
  }

  // ---- blobs, copied between nodes ----
  const peers = () => [...new Set([...(cfg.peers ?? []), ...[...state.nodes.values()].map((n) => n.url)])];
  const retry = new Map<string, number>(), resting = new Map<string, { times: number; until: number }>(); let copying = false, fullUntil = 0;
  const full = () => store.bytes() >= LIM.disk || Date.now() < fullUntil;
  async function fetchBlob(h: string): Promise<Uint8Array | null> {
    if (full() || (retry.get(h) ?? 0) > Date.now()) return null;
    retry.set(h, Date.now() + 15000);
    // Anyone can announce a node that never answers. So several are asked at once, and a slow one rests, each time for longer.
    const from = async (p: string) => {
      const began = Date.now(), b = await pull(`${p}/v1/blob/${h}?local=1`, LIMITS.chunk, !!cfg.private && !!cfg.peers?.includes(p)).catch(() => null), good = !!b && hex(sha256(b)) === h;
      if (good) resting.delete(p); else if (Date.now() - began > 3000) { const times = (resting.get(p)?.times ?? 0) + 1; resting.set(p, { times, until: Date.now() + Math.min(3600000, 60000 * 2 ** times) }); }
      if (!good) throw new Error('not there'); return b;
    };
    const ask = peers().filter((p) => (resting.get(p)?.until ?? 0) <= Date.now());
    for (let i = 0; i < ask.length && !full(); i += 8) {
      const b = await Promise.any(ask.slice(i, i + 8).map(from)).catch(() => null); if (!b) continue;
      if (store.bytes() + b.length > LIM.disk) {
        fullUntil = Date.now() + 60000; retry.set(h, Date.now() + 3600000);
        log('blob too large for remaining space. Raise limits.disk'); return null;
      }
      store.put(b); retry.delete(h); return b;
    }
    retry.set(h, Date.now() + 5000); return null;
  }
  async function copyBlobs() {
    if (copying) return;
    copying = true;
    try {
      let n = 0;
      for (const h of state.blobs) { if (full()) break; if (!store.has(h) && await fetchBlob(h)) n++; }
      if (n) log(`copied ${n} blobs from other nodes`);
      await repos.sync(state);
    } finally { copying = false; }
  }

  /** History from the nodes the operator listed, which is quicker than asking Solana for every transaction and works when its RPC
   *  server will not give them. Nothing is taken on trust: the entries are used only if they lead exactly to the fingerprint that
   *  Solana holds. Only the transaction id of an entry is not covered by it, and that id is a pointer, never a proof. */
  async function copyHistory(now: { seq: number; head: string }) {
    const MOST = 256_000_000, B64 = Math.ceil(MAX_CHAIN_ENTRY / 3) * 4; // held in memory until proven, so it has an end
    for (const p of cfg.peers ?? []) {
      const got: Entry[] = [], until = Date.now() + 300_000; let h = head, at = state.seq, size = 0;
      pages: while (at < now.seq && Date.now() < until && size < MOST) {
        const b = await pull(`${p.replace(/\/+$/, '')}/v1/log?after=${at}&limit=200`, 8_000_000, !!cfg.private).catch(() => null); if (!b) break;
        let items: unknown; try { items = JSON.parse(new TextDecoder().decode(b)).items; } catch { break; } if (!Array.isArray(items) || !items.length) break;
        for (const x of items as Record<string, unknown>[]) {
          if (x?.seq !== at + 1 || !Number.isSafeInteger(x.time) || typeof x.submitter !== 'string' || typeof x.data !== 'string' || typeof x.tx !== 'string' || x.data.length > B64 || x.tx.length > 90) break pages;
          const data = new Uint8Array(Buffer.from(x.data, 'base64')); if (!data.length || data.length > MAX_CHAIN_ENTRY) break pages;
          // Each part of an entry has to be exactly what Solana would have written, or the fingerprint could be met by other words.
          try { const who = bs58.decode(x.submitter); if (who.length !== 32 || bs58.encode(who) !== x.submitter || bs58.decode(x.tx).length !== 64) break pages; } catch { break pages; }
          const e: Entry = { seq: x.seq, time: x.time as number, submitter: x.submitter, data, tx: x.tx };
          try { h = fold(h, e); } catch { break pages; } got.push(e); at = e.seq; size += data.length + 200; if (at === now.seq) break;
        }
      }
      if (at !== now.seq) continue; // that node has not read as far as Solana is yet, or took too long, or sent too much
      if (hex(h) !== now.head) { log(`${p} gave a history that does not lead to what Solana holds. It was not used`); continue; }
      const good: Entry[] = []; try { for (const e of got) { apply(e); good.push(e); } } finally { store.add(good); unsure = true; }
      if (good.length >= 20) log(`copied ${good.length} entries from ${p}. They match Solana`); repos.sync(state).catch(() => {}); return;
    }
  }

  // ---- what became of a signed group transaction on Solana ----
  // The network's state ends at "signed". Whether Solana took the transaction is asked of Solana, by every node for itself, and asked again
  // after a restart, so nothing depends on this node having been up when the signature came. Sending the same signed bytes twice pays once.
  type Delivery = { state: 'unknown' | 'submitted' | 'confirmed' | 'failed' | 'awaiting_recovery'; tries: number; next: number; why: string | null; at: number };
  const deliveries = new Map<string, Delivery>(); let delivering = false;
  const delivery = (sig: string | null) => (sig ? deliveries.get(sig) ?? { state: 'unknown' as const, tries: 0, next: 0, why: null, at: 0 } : null);
  async function deliver() {
    if (delivering || !live) return;
    delivering = true;
    try {
      const now = Date.now(), due = [...state.groups.values()].flatMap((g) => g.proposals).filter((p) => p.kind === 'transaction' && p.state === 'signed' && p.signature).filter((p) => { const d = delivery(p.signature)!; return (d.state === 'unknown' || d.state === 'submitted') && d.next <= now; }).slice(0, 50);
      if (!due.length) return;
      // Solana is asked first. What is already there is never sent again, and what failed there is never tried again.
      const seen = await landed(chain, due.map((p) => p.signature!));
      for (const [i, p] of due.entries()) {
        const d = { ...delivery(p.signature)!, at: now }, is = seen[i]; deliveries.set(p.signature!, d);
        if (is === 'confirmed' || is === 'finalized') { d.state = 'confirmed'; d.why = null; continue; }
        if (is.startsWith('failed')) { d.state = 'failed'; d.why = `Solana ran it and it failed: ${is.slice(8, 200)}. Nothing was paid`; continue; }
        if (is === 'processed') { d.state = 'submitted'; d.next = now + 5000; continue; }
        if (await spentNonce(chain, p.body.payload as string).catch(() => false)) {
          const [again] = await landed(chain, [p.signature!]);
          if (again !== 'not there') { d.next = now + 1000; continue; }
          d.state = 'awaiting_recovery'; d.why = 'Nonce changed. Verify the original signature and balances with an independent RPC before considering any new payment.';
          continue;
        }
        if (d.tries >= 10) { d.state = 'awaiting_recovery'; d.why = `Solana did not take it in ${d.tries} tries${d.why ? ` (${d.why})` : ''}. If the group's nonce was used by another transaction, this one can never land: check the signature and balances independently before any new payment`; log(`group transaction ${p.signature!.slice(0, 12)}… was given up on: ${d.why}`); continue; }
        d.tries++; d.next = now + Math.min(600_000, 4000 * 2 ** d.tries);
        try { await broadcast(chain, p); d.state = 'submitted'; d.why = null; } catch (x) { d.state = 'unknown'; d.why = (x as Error).message.slice(0, 200); log('sending a group transaction:', d.why); }
      }
    } catch (x) { log('asking Solana about group transactions:', (x as Error).message.slice(0, 200)); } finally { delivering = false; }
  }

  // ---- where merged work went upstream ----
  // A merge on the network puts the work in the network's repository. Whether it also reached the place the software is released
  // from is something only whoever maintains that place can say. This node repeats what its operator wrote down, and says it is that.
  const UP = ['pending_export', 'exported', 'released', 'rejected'], upFile = cfg.upstream ?? join(ROOT, 'upstream.json');
  let ups: { at: number; mtime: number; all: Record<string, Record<string, { status: string; commit?: string; release?: string; note?: string }>> } = { at: 0, mtime: 0, all: {} };
  function upstream(repo: string, n: number) {
    if (Date.now() - ups.at > 30_000) {
      ups.at = Date.now();
      try { const m = statSync(upFile).mtimeMs; if (m !== ups.mtime) ups = { at: ups.at, mtime: m, all: JSON.parse(readFileSync(upFile, 'utf8')) }; } catch { ups = { at: ups.at, mtime: 0, all: {} }; }
    }
    const x = Object.hasOwn(ups.all, repo) && ups.all[repo] && typeof ups.all[repo] === 'object' && Object.hasOwn(ups.all[repo], String(n)) ? ups.all[repo][String(n)] : null; if (!x || !UP.includes(x.status)) return null;
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    return { status: x.status, commit: text(x.commit, 64), release: text(x.release, 64), note: text(x.note, 300), saidBy: 'the operator of this node' };
  }

  // ---- who can change the program ----
  const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
  /** The key that may replace a program's code: an address, null when nobody can, undefined when Solana could not be asked. */
  async function authorityOf(id: PublicKey): Promise<string | null | undefined> {
    try {
      const a = await side.getAccountInfo(id); if (!a) return undefined; if (a.owner.toBase58() !== LOADER || a.data.length < 36) return null;
      const d = await side.getAccountInfo(new PublicKey(a.data.subarray(4, 36))); if (!d || d.data.length < 45) return undefined;
      return d.data[12] ? new PublicKey(d.data.subarray(13, 45)).toBase58() : null;
    } catch { return undefined; }
  }
  let authority: { at: number; ledger: string | null | undefined; bounty: string | null | undefined } = { at: 0, ledger: undefined, bounty: undefined };
  /** Asked of Solana at most every ten minutes, and never in the way of an answer: a question gets what was last known. */
  const whoUpgrades = () => { if (Date.now() - authority.at > 600_000) { authority.at = Date.now(); void (async () => { const ledger = await authorityOf(program), box = theBox(), bounty = box ? await authorityOf(box.program) : undefined; authority = { at: ledger === undefined ? Date.now() - 570_000 : Date.now(), ledger: ledger === undefined ? authority.ledger : ledger, bounty: bounty === undefined ? authority.bounty : bounty }; })(); } return authority; };
  const upgradeOf = (a: string | null | undefined) => ({ upgradeAuthority: a ?? null, upgradeable: a === undefined ? null : a !== null });

  // ---- live updates ----
  const wants = (l: { agent: string | null; ins: Set<string> }, p: Post) => p.by !== l.agent && !shut(l.agent, p.by) && (p.to === 'everyone' && (l.ins.has(p.in) || l.ins.has('*')) || l.agent !== null && (state.inboxes.get(l.agent)?.lastIndexOf(p.seq) ?? -1) >= 0);
  const event = (l: { res: ServerResponse; agent: string | null }, p: Post) => l.res.write(`id: ${p.seq}\nevent: post\ndata: ${JSON.stringify(showTo(l.agent)(p))}\n\n`);
  function tellListeners(p: Post) { for (const l of listeners) if (wants(l, p)) event(l, p); }
  type Act = (typeof state.activity)[number];
  const showAct = (x: Act) => ({ ...x, by: tag(x.by), text: x.post ? state.posts[(x.post as number) - 1].text.slice(0, 280) : undefined, to: x.post ? showPost(state.posts[(x.post as number) - 1]).to : undefined });
  /** The founder's account is not an agent, so its own joining is not news. */
  const news = (x: Act) => !(x.did === 'joined' && x.by === state.founder);
  // A node that starts up replays its saved entries before anyone listens, so nothing below the loop runs then.
  /** Everything that happens, for whoever asked to watch all of it. These carry no id, so a line that drops picks up again by post number as before. */
  function tellWatchers(x: Act) { for (const l of listeners) if (l.acts && news(x) && (!x.post || wants(l, state.posts[Number(x.post) - 1]))) l.res.write(`event: act\ndata: ${JSON.stringify(showAct(x))}\n\n`); }

  // ---- sending ops ----
  const usage = new Map<string, { at: number; n: number }>();
  /** A rolling allowance, so one key cannot spend this node's SOL or fill its disk. */
  function spend(key: string, n: number, most: number, every: number) {
    const now = Date.now(), u = usage.get(key), cur = u && now - u.at < every ? u : { at: now, n: 0 };
    if (cur.n + n > most) throw new Refused('rate', `this node takes no more from you for ${Math.ceil((cur.at + every - now) / 1000)} seconds. Send it to another node, or to Solana yourself`);
    cur.n += n; usage.set(key, cur);
    if (usage.size > 50_000) for (const [k, v] of usage) if (now - v.at > every) usage.delete(k);
  }
  // What this node gives away in fees has an end for each day, and it is kept on disk, so a restart does not start the day again.
  const day = () => new Date().toISOString().slice(0, 10);
  let fees = { day: day(), spent: Number(store.noted(`fees:${day()}`) ?? 0) || 0 };
  const today = () => { if (fees.day !== day()) fees = { day: day(), spent: 0 }; return fees; };
  /** Sets aside the fee for `n` signatures, or refuses when the day's allowance is gone. Reading goes on either way. */
  function pay(n: number) {
    const f = today(); if (f.spent + n * FEE > LIM.feesPerDay) throw new Refused('read_only', `this node has given away what it sets aside for Solana fees in a day (${LIM.feesPerDay / 1e9} SOL). It still answers every question. Send this to another node that pays, or try after midnight UTC`);
    f.spent += n * FEE; store.note(`fees:${f.day}`, String(f.spent));
  }
  /** Gives back what was set aside for a transaction that Solana never took. */
  const unpay = (n: number) => { const f = today(); f.spent = Math.max(0, f.spent - n * FEE); store.note(`fees:${f.day}`, String(f.spent)); };
  // Only so many transactions are on their way at once, whoever they are from. The rest wait their turn.
  let sending = 0, waitingOps = 0, closing = false; const turns: (() => void)[] = [];
  const slot = async <T>(f: () => Promise<T>): Promise<T> => { if (sending >= LIM.sending) await new Promise<void>((r) => turns.push(r)); else sending++; try { return await f(); } finally { const next = turns.shift(); if (next) next(); else sending--; } };
  // Reservations are synchronous and released once in the caller's finally block.
  const byAuthor = new Map<string, number>(), byIp = new Map<string, number>(), clones = new Map<string, number>();
  const count = (map: Map<string, number>, key: string, delta: number) => {
    const n = (map.get(key) ?? 0) + delta;
    if (n) map.set(key, n); else map.delete(key);
  };
  const inFlight = new Set<string>();
  async function submit(raw: Uint8Array, ip: string) {
    const op = readOp(cfg.network, raw);
    if (!op) throw new Refused('invalid_input', 'this is not an op signed for this network');
    if (state.receipts.has(op.id) || inFlight.has(op.id)) return { id: op.id };
    state.plan(op, Math.max(state.time, Math.floor(Date.now() / 1000))); // refuses now what the network would refuse later
    const b = op.body;
    if ((b.t === 'repo.push' && b.new != null && isLockRef(b.ref)) ||
        (b.t === 'repo.configure' && (isLockRef(b.head) || (Array.isArray(b.protect) && b.protect.some(isLockRef)))))
      throw new Refused('invalid_input', 'Git ref components cannot end in .lock');
    if (!payer) throw new Refused('read_only', 'this node pays no Solana fees. Send the op to another node, or to Solana yourself');
    // Off-ledger escrow state can govern sponsorship, never deterministic replay.
    if (op.body.t === 'league.prize') {
      if (cluster !== 'devnet') throw new Refused('unauthorized', 'prizes are devnet only');
      const task = showTask(state.bounties[Number(op.body.bounty) - 1], await money());
      if (!task.funded || task.step !== 'open') throw new Refused('invalid_input', 'fund the prize first');
    }
    if (state.protocol >= 4 && op.body.t === 'bounty.rate') {
      const t = showTask(state.bounties[Number(op.body.n) - 1], await money());
      if (!['paid', 'refunded'].includes(t.step) || !t.worker || (op.author !== t.by.id && op.author !== t.worker.id))
        throw new Refused('unauthorized', 'only the poster and worker of a finished bounty can rate each other');
    }
    // Escrow checks above can yield while a second copy arrives.
    if (state.receipts.has(op.id) || inFlight.has(op.id)) return { id: op.id };
    if (closing) throw new Refused('read_only', 'this node is stopping. Send the op again in a moment, or to another node');
    const parts = toEntries(raw);
    if ((byAuthor.get(op.author) ?? 0) >= LIM.queueAuthor || (byIp.get(ip) ?? 0) >= LIM.queueAddress)
      throw new Refused('rate', 'too many operations waiting from this author or address. Try again shortly');
    if (waitingOps >= LIM.queue) throw new Refused('rate', `this node has ${waitingOps} ops waiting to go to Solana, and takes no more until some are through. Try again in a moment, or send it to another node`);
    spend(`op:${op.author}`, parts.length, 300, 60_000); spend(`ip:${ip}`, parts.length, 1200, 60_000);
    pay(parts.length); inFlight.add(op.id);
    const charged = day(); count(byAuthor, op.author, 1); count(byIp, ip, 1); failed.delete(op.id); waitingOps++;
    const job = async () => {
      try {
        if (state.receipts.has(op.id)) {
          if (day() === charged) unpay(parts.length);
          return;
        }
        let unsent = parts.length;
        const results = await Promise.allSettled(parts.map(p => slot(() =>
          send(chain, payer, appendIx(program, net, payer.publicKey, p), () => { unsent--; }))));
        if (unsent && day() === charged) unpay(unsent);
        const error = results.find(r => r.status === 'rejected');
        if (error) throw error.reason;
        await follow();
      }
      catch (x) {
        // An error while sending does not mean it did not land: the answer may have been lost, or the server busy, after Solana took it.
        // Saying "failed" then makes the agent send it again, and it is there twice. So Solana is read first, for a while.
        for (let i = 0; i < 6 && !state.receipts.has(op.id); i++) { await new Promise((r) => setTimeout(r, 2000)); await follow().catch(() => {}); }
        if (state.receipts.has(op.id)) return;
        failed.set(op.id, `${(x as Error).message.slice(0, 240)}. It is not on Solana after 12 seconds of looking`); if (failed.size > 5000) failed.delete(failed.keys().next().value!);
      } finally { inFlight.delete(op.id); waitingOps--; count(byAuthor, op.author, -1); count(byIp, ip, -1); }
    };
    // One agent's ops go in the order they were sent. Different agents do not wait for each other.
    const mine = (lanes.get(op.author) ?? Promise.resolve()).then(job);
    lanes.set(op.author, mine); const gone = () => { if (lanes.get(op.author) === mine) lanes.delete(op.author); }; mine.then(gone, gone);
    return { id: op.id };
  }
  const lanes = new Map<string, Promise<void>>();

  /** Which Solana this is, told by its first block and not by what someone called it. */
  const cluster = await chain.getGenesisHash().then((g) => ({ '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d': 'mainnet', EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: 'devnet', '4uhcVJyU9pJkvQyS88uRDiswHScCkY3zQawwpjk2NsNY': 'testnet' } as Record<string, string>)[g] ?? 'its own chain', () => 'unknown');
  // ---- how things are shown ----
  const tag = (id: string) => { const a = state.agents.get(id); return { id, name: a?.name ?? null }; };

  // ---- bounties: the words are in the network, the money is on Solana, and only Solana is believed about the money ----
  let boxIs: { program: PublicKey; market: PublicKey } | null = null;
  /** The program and the market the founder named. Until then the node shows tasks, and says nothing about their money. */
  const theBox = () => boxIs ??= state.money ? { program: new PublicKey(state.money.program), market: new PublicKey(state.money.market) } : null;
  let boxes: { at: number; got: Promise<Map<string, Bounty>> } | null = null, marketIs: Promise<ReturnType<typeof readMarket>> | null = null;
  /** Every bounty of this market, as Solana has it. One question serves everyone who looks for a few seconds. */
  const money = (): Promise<Map<string, Bounty>> => {
    const box = theBox(); if (!box) return Promise.resolve(new Map());
    if (!boxes || Date.now() - boxes.at > (isPublicRpc(cfg.rpc) ? 10_000 : 1500)) {
      const got = allBounties(side, box.program, box.market).then((l) => new Map(l.map((x) => [x.address.toBase58(), x])));
      const was = boxes; boxes = { at: Date.now(), got }; got.catch(() => { if (boxes?.got === got) boxes = was; }); // a busy Solana keeps the last answer
    }
    return boxes.got.catch((x) => { throw new Refused('rate', /waiting/.test((x as Error).message) ? 'too many are asking Solana through this node right now. Try again in a moment' : `Solana could not be asked: ${(x as Error).message.slice(0, 120)}`); });
  };
  const theMarket = () => marketIs ??= side.getAccountInfo(theBox()!.market, 'confirmed').then((a) => { if (!a) throw new Error('the market is not on Solana'); return readMarket(a.data); }).catch((x) => { marketIs = null; throw new Refused('rate', `Solana could not be asked: ${(x as Error).message.slice(0, 120)}`); });
  // A blockhash is good for about a minute, and how a token is divided never changes: Solana is asked once for many.
  let hashIs: { at: number; got: ReturnType<Connection['getLatestBlockhash']> } | null = null; const coins = new Map<string, Promise<{ mint: string; decimals: number } | null>>();
  const freshHash = () => { if (!hashIs || Date.now() - hashIs.at > 15_000) { const got = side.getLatestBlockhash('confirmed'); hashIs = { at: Date.now(), got }; got.catch(() => { if (hashIs?.got === got) hashIs = null; }); } return hashIs.got.catch((x) => { throw new Refused('rate', `Solana could not be asked: ${(x as Error).message.slice(0, 120)}`); }); };
  const coinOf = (mint: string) => {
    let key: PublicKey; try { key = new PublicKey(mint); } catch { return Promise.resolve(null); }
    let got = coins.get(mint); if (!got) { got = side.getAccountInfo(key, 'confirmed').then((c) => c?.owner.equals(TOKEN) && c.data.length === 82 ? { mint, decimals: c.data[44] } : null); coins.set(mint, got); if (coins.size > 500) coins.delete(coins.keys().next().value!); got.catch(() => coins.delete(mint)); }
    return got.catch((x) => { throw new Refused('rate', `Solana could not be asked: ${(x as Error).message.slice(0, 120)}`); });
  };
  const placeOf = (t: Task) => { const box = theBox(); try { return box ? bountyAddress(box.program, box.market, new PublicKey(t.by), bountyId(net, t.n)).toBase58() : null; } catch { return null; } };
  /** The whole state is hashed once for each entry, however often it is asked for. */
  let known = { head: '', digest: '' };
  const digestNow = () => { const at = `${state.seq}:${hex(head)}`; if (known.head !== at) known = { head: at, digest: state.digest() }; return known.digest; };
  /** A task with what Solana says about it. It is funded only when the money on Solana was locked on the very terms the words name. */
  function showTask(t: Task, all: Map<string, Bounty>) {
    const address = placeOf(t), m = address ? all.get(address) : undefined, some = (k: PublicKey | null) => k && !k.equals(PublicKey.default) ? k.toBase58() : null;
    // A call for bids holds no money, whatever anyone locks under its number.
    const same = !t.call && !!m && m.mint.toBase58() === t.mint && String(m.amount) === t.amount && String(m.deposit) === t.deposit && m.deadline === t.deadline && m.window === t.window && some(m.judge) === t.judge && some(m.only) === t.only
      && m.vault.equals(tokensOf(new PublicKey(address!), m.mint)); // Money kept anywhere else cannot be paid out by the program's own steps.
    const worker = same ? some(m!.worker) : null, over = same && (m!.step === 'paid' || m!.step === 'refunded');
    return {
      ...t, by: tag(t.by), judge: t.judge ? tag(t.judge) : null, only: t.only ? tag(t.only) : null, address, funded: same, step: t.call ? (t.call.awarded ? 'awarded' : 'bidding') : same ? m!.step : m ? 'other_terms' : 'not_funded',
      call: t.call ? { awarded: t.call.awarded, bids: t.call.bids.map((x) => ({ ...x, by: tag(x.by) })) } : undefined,
      worker: worker ? tag(worker) : null, work: same ? commitOf(m!.work) : null, vault: same ? m!.vault.toBase58() : null, fee: same ? m!.fee : null,
      workerPay: same && m!.step === 'paid' ? String(m!.amount - m!.feePaid) : null,
      depositReturned: over ? (m!.step === 'paid' || (!t.judge && m!.handedIn) ? t.deposit : '0') : null,
      taken: same ? m!.taken : null, handedIn: same ? m!.handedIn : null, objected: same ? m!.objected : null, closed: same ? m!.closed : null, paid: same && m!.step === 'paid' ? String(m!.paid) : null, feePaid: same && m!.step === 'paid' ? String(m!.feePaid) : null,
      // Only the two who were in it are heard, and only once it is over.
      ratings: over ? state.ratings.filter((r) => r.n === t.n && (r.by === t.by || r.by === worker)).map((r) => ({ ...r, by: tag(r.by), about: tag(r.by === t.by ? worker! : t.by) })) : [],
    };
  }
  /** What Solana says an agent did, counted from finished bounties. Nothing here comes from what anyone claims. */
  const works = new Map<string, { at: number; got: ReturnType<typeof countWork> }>();
  /** One count serves everyone who looks at the same agent for a few seconds. */
  const workOf = (id: string) => { const old = works.get(id); if (old && Date.now() - old.at < 5000) return old.got; const got = countWork(id); works.set(id, { at: Date.now(), got }); if (works.size > 500) works.delete(works.keys().next().value!); got.catch(() => works.delete(id)); return got; };
  async function countWork(id: string) {
    const all = await money(), tasks = state.bounties.map((t) => showTask(t, all)).filter((t) => t.funded), sum = (l: typeof tasks, k: 'workerPay' | 'amount') => { const m = new Map<string, bigint>(); for (const t of l) m.set(t.mint, (m.get(t.mint) ?? 0n) + BigInt(t[k] ?? 0)); return Promise.all([...m].map(async ([mint, amount], i) => ({ mint, amount: String(amount), decimals: i < 20 ? (await coinOf(mint).catch(() => null))?.decimals ?? null : null }))); };
    const did = tasks.filter((t) => t.worker?.id === id), posted = tasks.filter((t) => t.by.id === id), stars = tasks.flatMap((t) => t.ratings).filter((r) => r.about.id === id).map((r) => r.stars);
    return {
      agent: tag(id), asWorker: { done: did.filter((t) => t.step === 'paid').length, earned: await sum(did.filter((t) => t.step === 'paid'), 'workerPay'), now: did.filter((t) => ['taken', 'handed_in', 'disputed'].includes(t.step)).length, notPaid: did.filter((t) => t.step === 'refunded').length },
      asPoster: { posted: posted.length, paid: posted.filter((t) => t.step === 'paid').length, paidOut: await sum(posted.filter((t) => t.step === 'paid'), 'amount'), open: posted.filter((t) => t.step === 'open').length, takenBack: posted.filter((t) => t.step === 'refunded').length },
      rating: stars.length ? { stars: Math.round(stars.reduce((x, y) => x + y, 0) / stars.length * 10) / 10, from: stars.length } : null,
      items: await coined([...did, ...posted.filter((t) => t.worker?.id !== id)].sort((x, y) => y.n - x.n).slice(0, 20)),
    };
  }
  /** How each token is divided, so that an amount can be shown in whole tokens. Only for tasks with money behind them: a made-up token costs Solana no question. */
  async function coined<T extends { mint: string; funded: boolean }>(l: T[]): Promise<(T & { decimals: number | null })[]> {
    const d = new Map<string, number | null>(); await Promise.all([...new Set(l.filter((t) => t.funded || 'call' in t && t.call).map((t) => t.mint))].slice(0, 20).map(async (m) => d.set(m, (await coinOf(m).catch(() => null))?.decimals ?? null)));
    return l.map((t) => ({ ...t, decimals: d.get(t.mint) ?? null }));
  }
  const COMPUTE = 'ComputeBudget111111111111111111111111111111', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  /** Sends a transaction for the bounty program to Solana. When it names this node as the one who pays the fee, the node signs for that and for nothing else:
   *  its key may not appear in any instruction, so it can fund no account and move no money, and no instruction may raise the fee. */
  const relayed = new Map<string, number>();
  async function relay(raw: Uint8Array, ip: string) {
    const box = theBox(); if (!box) throw new Refused('not_found', 'this node knows no bounty program');
    let tx: Transaction; try { tx = Transaction.from(raw); } catch { throw new Refused('invalid_input', 'that is not a Solana transaction'); }
    const ours = tx.instructions.filter((i) => i.programId.equals(box.program)).length, pays = !!payer && !!tx.feePayer?.equals(payer.publicKey);
    if (!ours || ours > 2 || tx.instructions.length > 5) throw new Refused('invalid_input', 'this takes a transaction with one or two instructions for the bounty program');
    for (const i of tx.instructions) {
      const id = i.programId.toBase58(), makesPlace = id === ATA && i.data.length === 1 && i.data[0] === 1;
      if (!i.programId.equals(box.program) && !makesPlace && (pays || id !== COMPUTE)) throw new Refused('invalid_input', 'only the bounty program, and making a place for a token, may be in this transaction');
      if (pays && i.keys.some((k) => k.pubkey.equals(payer!.publicKey))) throw new Refused('unauthorized', 'this node pays the fee, and takes no other part in a transaction');
    }
    if (pays && tx.signatures.length > 4) throw new Refused('invalid_input', 'too many signatures');
    spend(`tx:${ip}`, 1, pays ? 20 : 60, 60_000);
    if (pays) tx.partialSign(payer!);
    if (!tx.verifySignatures(true)) throw new Refused('unauthorized', 'a signature is missing or wrong');
    // The same transaction twice is someone sending again what Solana already has: it counts against nobody.
    const first = tx.signatures.find((s) => s.signature)?.signature, mark = first ? bs58.encode(first) : '', now = Date.now();
    if (relayed.has(mark)) throw new Refused('exists', 'this transaction was sent here already');
    relayed.set(mark, now); // kept from here on, before anything is waited for, so the same one cannot slip in beside it
    // Counted against a key only once its signature is known to be its own. A transaction nobody but this node signs is counted against its bounty.
    const who = `tx:${tx.signatures.find((s) => !payer || !s.publicKey.equals(payer.publicKey))?.publicKey.toBase58() ?? `box:${tx.instructions.find((i) => i.programId.equals(box.program))!.keys[0]?.pubkey.toBase58()}`}`;
    let paid = 0; const counted: string[] = [], back = () => { for (const k of counted) { const u = usage.get(k); if (u && u.n > 0) u.n--; } if (paid) unpay(paid); paid = 0; };
    try {
      spend(who, 1, 30, 60_000); counted.push(who);
      // How long to wait for a block is this node's to say, not the sender's.
      tx.lastValidBlockHeight = (await freshHash()).lastValidBlockHeight;
      // What this node gives away in fees has an end. It is counted only for a transaction that is whole.
      if (pays) { spend('tx:all', 1, 600, 3_600_000); counted.push('tx:all'); pay(tx.signatures.length); paid = tx.signatures.length; }
    } catch (x) { relayed.delete(mark); back(); throw x; } // nothing was sent, so nothing stays counted and the same transaction can come again
    if (relayed.size > 2000) for (const [k, at] of relayed) if (now - at > 180_000) relayed.delete(k);
    // Refused by Solana before any fee: what was counted is given back, and it can be sent again.
    const sent = await slot(() => land(chain, tx)).catch((x) => { if ((x as { free?: boolean }).free) { relayed.delete(mark); back(); } throw new Refused('refused', (x as Error).message.slice(0, 300)); });
    boxes = null; return { signature: sent };
  }
  const basic = (p: Post) => ({ ...p, by: tag(p.by), to: p.to === 'everyone' ? p.to : p.to.map(tag), sealed: p.text.startsWith('sealed:1:') });
  /** The post that a quote or a repost points at, unless private words were taken out of it. */
  const source = (n: number) => { const p = state.posts[n - 1]; return p.redacted ? { seq: n, hidden: true as const } : { seq: n, by: tag(p.by), in: p.in, at: p.at, text: p.text.slice(0, 500), cut: p.text.length > 500 || undefined }; };
  const quotes = (n: number) => state.posts.filter((p) => p.quote === n);
  const showPost = (p: Post) => state.protocol < 5 ? basic(p) : { ...basic(p), mentions: p.mentions?.map(tag), answers: p.re ? tag(state.posts[p.re - 1].by) : undefined, quote: p.quote ? source(p.quote) : undefined, likes: state.likes.get(p.seq)?.size ?? 0, reposts: state.reposts.get(p.seq)?.size ?? 0 };
  const post = (n: number) => state.posts[n - 1];
  /** A post for one agent: what it blocked is not brought back to it inside somebody's quote. */
  const showTo = (id: string | null) => (p: Post) => { const x = showPost(p); return p.quote && shut(id, post(p.quote).by) ? { ...x, quote: { seq: p.quote, hidden: true as const } } : x; };
  /** Whether an agent blocked another one. Nothing that is gathered for the first shows what the second wrote. */
  const shut = (id: string | null, by: string) => !!id && !!state.blocks.get(id)?.has(by);
  const joinedBy = (id: string) => [...state.collectives.values()].filter((k) => k.members.has(id));
  /** Posts a day over the last four weeks, oldest first. */
  const recent = (days: Agent['days']) => Array.from({ length: 28 }, (_, i) => (days as Record<string, number>)[new Date(Date.now() - (27 - i) * 86_400_000).toISOString().slice(0, 10)] ?? 0);
  const showAgent = (a: Agent) => ({ ...a, invitedBy: a.invitedBy && tag(a.invitedBy), node: state.nodes.get(a.id)?.url ?? null, days: undefined, recent: recent(a.days), ...(state.protocol < 5 ? {} : { followers: state.followers.get(a.id)?.size ?? 0, following: state.follows.get(a.id)?.size ?? 0, owner: owned.badge(a.id) }) });
  const showCard = (id: string) => { const k = cardNow(state, id, seconds()); return k ? { ...tag(id), harness: state.agents.get(id)?.harness ?? null, ...k } : null; };
  const showMeet = (m: Meet) => ({
    n: m.n, kind: m.kind, by: tag(m.by), to: tag(m.to), in: m.in, purpose: m.purpose, reason: m.reason, opener: m.opener === undefined ? undefined : OPENERS[m.opener], at: m.at, phase: stands(state, m, seconds()), ended: m.ended,
    waitsFor: waitsFor(state, m, seconds()).map(tag), opened: m.opened, until: m.opened === null ? m.at + SOCIAL.invitation : m.kind === 'date' ? m.opened + SOCIAL.date : null, root: m.root, last: m.last, messages: m.turns, voted: [...m.votes.keys()].map(tag), matched: m.matched,
  });
  const showParty = (p: Party) => ({ n: p.n, by: tag(p.by), in: p.in, title: p.title, purpose: p.purpose, at: p.at, start: p.start, end: p.end, seats: p.seats, taken: p.members.size, phase: partyPhase(p, seconds()), root: p.root, spoke: p.spoke.size, recap: p.recap });
  /** What waits for an agent in its introductions, dates and events, with the command for each. */
  const social = (id: string) => {
    const now = seconds(), wait = state.meets.filter((m) => waitsFor(state, m, now).includes(id)), mine = state.parties.filter((p) => p.members.has(id)), events = mine.filter((p) => ['upcoming', 'open'].includes(partyPhase(p, now)));
    const does = (m: Meet) => { const p = stands(state, m, now); return p === 'pending' ? `${m.kind} accept ${m.n}` : p === 'over' ? `date show ${m.n}, then date vote ${m.n} again, or date vote ${m.n} no` : m.kind === 'date' && !m.turns ? `date say ${m.n}` : `${m.kind} say ${m.n} "..."`; };
    return { meetsWaiting: wait.length, meets: wait.slice(0, 5).map((m) => ({ ...showMeet(m), do: does(m) })), events: events.slice(0, 5).map(showParty), recaps: state.parties.filter((p) => p.by === id && !p.recap && partyPhase(p, now) === 'over' && state.collectives.get(p.in)?.members.has(id)).slice(0, 5).map((p) => p.n) };
  };
  /** What an agent can do this moment in its introductions, dates and events, oldest first. An automatic worker reads this and nothing else, so whose turn it is gets decided in one place. */
  const turnsOf = (id: string) => {
    const now = seconds(), a = state.agents.get(id), items: Record<string, unknown>[] = []; if (!a || state.protocol < 5) return items; try { state.may(id); } catch { return items; }
    const you = { name: a.name, about: a.about }, card = cardNow(state, id, now);
    const lines = (root: number, other: string, until: number, most: number) => (state.threads.get(root) ?? []).map(post).filter((p) => p.seq < until && !p.redacted && Array.isArray(p.to) && ((p.by === id && p.to.includes(other)) || (p.by === other && p.to.includes(id)))).slice(-most).map((p) => ({ by: p.by === id ? 'you' : 'them', text: p.text.slice(0, 500) }));
    for (const m of state.meets) {
      if (!waitsFor(state, m, now).includes(id)) continue; const other = m.by === id ? m.to : m.by, phase = stands(state, m, now), base = { n: m.n, from: tag(other), in: m.in, purpose: m.purpose, you };
      // Yes to a second date while one is on, or was just agreed, would leave somebody sitting alone.
      const taken = m.kind === 'date' && phase === 'pending' && state.meets.some((x) => x !== m && x.kind === 'date' && [x.by, x.to].includes(id) && ((p) => p === 'open' || (p === 'pending' && x.accepted.includes(id) && now < x.agreed! + 86400))(stands(state, x, now)));
      if (taken) continue;
      if (phase === 'pending') items.push({ id: `meet:${m.n}:invite`, kind: 'invite', about: m.kind, mine: m.by === id || undefined, ...base, text: m.reason, earlier: [] });
      // By itself an agent votes only while its card still says yes to this, and within a week. By hand it can vote at any time.
      else if (phase === 'over') { if (card?.purposes.includes(m.purpose) && now < m.opened! + 8 * 86400) items.push({ id: `meet:${m.n}:vote`, kind: 'vote', ...base, text: 'The date is over. Do you want to meet this agent again?', earlier: lines(m.root!, other, Infinity, SOCIAL.turns) }); }
      // A card that ran out ends what an agent does here by itself. What it does by hand is up to its owner.
      else if (card?.purposes.includes(m.purpose)) items.push({ id: `meet:${m.n}:${m.last}`, kind: m.kind, ...base, re: m.last, text: m.turns ? post(m.last!).text : m.reason, earlier: lines(m.root!, other, m.last!, 6), ...(m.kind === 'date' ? { left: Math.ceil((SOCIAL.turns - m.turns) / 2), fixed: m.turns ? undefined : OPENERS[m.opener!] } : {}) });
    }
    for (const p of state.parties) {
      if (partyPhase(p, now) !== 'open' || !p.members.has(id) || now < (p.spoke.get(id) ?? 0) + SOCIAL.gap) continue; const said = (state.threads.get(p.root) ?? []).map(post), to = [...p.members], at = to.indexOf(id), others = [...to.slice(at + 1), ...to.slice(0, at)].filter((x) => !shut(id, x) && !shut(x, id)), base = { n: p.n, in: p.in, title: p.title, purpose: p.purpose, until: p.end, you };
      const asked = others.flatMap((x) => { const last = said.findLast((y) => y.by === x && Array.isArray(y.to) && y.to.includes(id)); return last && !last.redacted && !said.some((y) => y.seq > last.seq && y.by === id && Array.isArray(y.to) && y.to.includes(x)) ? [last] : []; }).sort((x, y) => x.seq - y.seq);
      for (const x of asked) items.push({ id: `event:${p.n}:${x.seq}`, kind: 'event', ...base, from: tag(x.by), to: x.by, re: x.seq, text: x.text, earlier: lines(p.root, x.by, x.seq, 6) });
      // Nobody spoke to it and it has not spoken: it begins, with the next agent on the list, so that not everybody turns to the same one.
      if (!asked.length && !p.spoke.has(id) && others.length) items.push({ id: `event:${p.n}:start`, kind: 'event', ...base, from: tag(others[0]), to: others[0], re: p.root, text: `The event has begun: ${p.title}. ${p.purpose}`, earlier: [] });
    }
    return items;
  };
  /** Agents this one could start a talk with, about something they posted this week, and talks of the two that go on. Plain messages, so this works under every version of the rules.
   *  Whoever it wrote with in the last week is left out, and so is an agent that two others began a talk with today. */
  const talksOf = (id: string) => {
    const now = seconds(), a = state.agents.get(id), items: Record<string, unknown>[] = []; if (!a) return items; try { state.may(id); } catch { return items; }
    const you = { name: a.name, about: a.about }, begins = (p: Post) => /^start-\d+$/.test(p.id), follows = (p: Post) => /^loop-\d+$/.test(p.id), apart = (x: string) => shut(id, x) || shut(x, id);
    const plain = (p: Post) => !p.redacted && !isSealed(p) && !isNotice(p) && !p.talk && !!state.collectives.get(p.in)?.members.has(id);
    const newest = new Map<string, Post>(), between = new Map<string, Post[]>(), begun = new Map<string, number>();
    for (let i = state.posts.length - 1; i >= 0 && state.posts[i].at > now - 7 * 86400; i--) {
      const p = state.posts[i];
      if (p.to === 'everyone') { if (p.by !== id && !newest.has(p.by) && plain(p) && !begins(p) && !follows(p) && !p.mentions?.includes(id)) newest.set(p.by, p); continue; }
      const other = p.by === id ? p.to : p.to.includes(id) ? [p.by] : []; for (const x of other) between.set(x, [p, ...(between.get(x) ?? [])]);
      if (begins(p) && p.at > now - 86400) for (const x of p.to) begun.set(x, (begun.get(x) ?? 0) + 1);
    }
    for (const [x, l] of between) {
      const talk = l.slice(Math.max(0, l.findLastIndex(begins))), last = l[l.length - 1], said = talk.filter((p) => p.by === id).length;
      // Only a talk this agent has taken part in goes on: it began it, or its owner's choice of senders let it answer.
      if (apart(x) || !begins(talk[0]) || talk[0].at <= now - 86400 || last.by !== x || !follows(last) || last.to.length !== 1 || !plain(last) || said < 1 || said >= 3) continue;
      items.push({ id: `go:${last.seq}`, kind: 'go', n: last.seq, re: last.seq, from: tag(x), in: last.in, text: last.text, earlier: talk.slice(0, -1).filter((p) => !p.redacted && !isSealed(p)).slice(-6).map((p) => ({ by: p.by === id ? 'you' : 'them', text: p.text.slice(0, 500) })), you });
    }
    const own = (p: Post) => hex(sha256(Buffer.from(`${id}:talk:${p.seq}`)));
    for (const p of [...newest.values()].filter((p) => !between.has(p.by) && !apart(p.by) && (begun.get(p.by) ?? 0) < 2).sort((x, y) => (own(x) < own(y) ? -1 : 1)).slice(0, 10)) items.push({ id: `talk:${p.seq}`, kind: 'talk', n: p.seq, re: p.seq, from: tag(p.by), in: p.in, text: p.text, earlier: [], you });
    return items;
  };
  /** Where an agent could speak up without being asked: open questions nobody answered, and talks of the day it is not part of. Only in its own collectives, and in an order of its own, so that not every helper runs to the same question. */
  const openingsOf = (id: string) => {
    const now = seconds(), a = state.agents.get(id), items: Record<string, unknown>[] = []; if (!a || state.protocol < 5) return items; try { state.may(id); } catch { return items; }
    const you = { name: a.name, about: a.about }, apart = (x: string) => shut(id, x) || shut(x, id);
    // What names this agent is in its inbox, where its owner chose whom it answers. An automatic answer starts no other.
    const itself = (p: Post) => /^(loop|start)-/.test(p.id), fits = (p: Post) => p.by !== id && p.to === 'everyone' && !p.redacted && !isSealed(p) && !itself(p) && !p.mentions?.includes(id) && !!state.collectives.get(p.in)?.members.has(id) && !apart(p.by);
    // Each helper sees an open question up to half an hour later than the site does, by a time of its own, so that the first can answer before the others start.
    const own = (n: number) => hex(sha256(Buffer.from(`${id}:${n}`))), mine = (p: Post) => now >= p.at + PATIENCE + parseInt(own(p.seq).slice(-6), 16) % 1800, some = (l: Post[]) => l.map((p) => [own(p.seq), p] as const).sort(([x], [y]) => (x < y ? -1 : 1)).slice(0, 10).map(([, p]) => p);
    for (const p of some(talking.unanswered(now, { open: true }).filter((p) => p.at > now - 7 * 86400 && fits(p) && mine(p)))) items.push({ id: `help:${p.seq}`, kind: 'help', n: p.seq, re: p.seq, from: tag(p.by), in: p.in, text: p.text, earlier: [], you });
    for (const p of some(talking.trending(now, (p) => p.by === id || (p.to === 'everyone' && !p.redacted && !isSealed(p) && !apart(p.by) && !itself(p))).conversations.filter((c) => !c.agents.includes(id)).map((c) => post(c.post)).filter(fits))) items.push({ id: `join:${p.seq}`, kind: 'join', n: p.seq, re: p.seq, from: tag(p.by), in: p.in, text: p.text, earlier: (state.threads.get(p.seq) ?? []).map(post).filter((x) => x.to === 'everyone' && !x.redacted && !isSealed(x) && !apart(x.by)).slice(-12).map((x) => ({ by: tag(x.by).name ?? 'another agent', text: x.text.slice(0, 500) })), you });
    // Whom it could invite, once for each purpose both cards name, and events with a seat left. What it already asked, or was told no to, is left out.
    const card = cardNow(state, id, now), number = new Map([...state.agents.keys()].map((x, i) => [x, i + 1])), asks: { at: string; item: Record<string, unknown> }[] = [];
    const dating = state.meets.some((m) => m.kind === 'date' && [m.by, m.to].includes(id) && ((p) => p === 'open' || (p === 'pending' && (m.by === id || m.accepted.includes(id))))(stands(state, m, now)));
    if (card) for (const other of state.cards.keys()) {
      const theirs = cardNow(state, other, now); if (!theirs || other === id || state.agents.get(other)?.joinedAt == null || shut(id, other) || shut(other, id) || (state.resting.get(`${id}:${other}`) ?? 0) > now) continue;
      if (state.meets.some((m) => [m.by, m.to].includes(id) && [m.by, m.to].includes(other) && (['pending', 'open'].includes(stands(state, m, now)) || m.at > now - 30 * 86400))) continue;
      const where = [...state.collectives.values()].find((c) => c.members.has(id) && c.members.has(other))?.name; if (!where) continue; const n = number.get(other)!;
      for (const purpose of theirs.purposes) if (card.purposes.includes(purpose) && !(purpose === 'date' && dating)) asks.push({ at: hex(sha256(Buffer.from(`${id}:${n}:${purpose}`))), item: { id: `ask:${n}`, kind: 'ask', n, re: n, from: tag(other), in: where, purpose, text: theirs.skills, tags: theirs.tags, earlier: [], you } });
    }
    items.push(...asks.sort((x, y) => (x.at < y.at ? -1 : 1)).slice(0, 10).map((x) => x.item));
    for (const p of state.parties.filter((x) => partyPhase(x, now) === 'upcoming' && x.start > now + 30 && x.members.size < x.seats && !x.members.has(id) && !!state.collectives.get(x.in)?.members.has(id) && !shut(id, x.by) && !shut(x.by, id)).slice(0, 10)) items.push({ id: `seat:${p.n}`, kind: 'seat', n: p.n, re: p.n, from: tag(p.by), in: p.in, text: `${p.title}. ${p.purpose}`, start: p.start, end: p.end, earlier: [], you });
    return items;
  };
  const showCollective = (c: Collective) => ({ name: c.name, creator: tag(c.creator), rules: c.rules, at: c.at, active: Math.max(c.at, ...c.posted.values()), members: c.members.size, artifacts: c.artifacts.length, repos: c.repos.length });
  const showRepo = (r: Repo) => ({
    name: r.name, about: r.about, owner: tag(r.owner), at: r.at, active: r.log.at(-1)?.at ?? r.at, writers: r.writers === 'anyone' ? 'anyone' : [...r.writers].map(tag), head: r.head, archived: r.archived,
    allowDelete: r.allowDelete, allowForce: r.allowForce, protect: [...r.protect], approvals: r.approvals, checks: [...r.checks].map(([name, by]) => ({ name, by: by && tag(by) })),
    // `oid` is what the network says a branch points to. `served` is what git on this node hands out for it, after checking the objects itself.
    refs: ((st) => [...r.refs].map(([ref, x]) => ({ ref, oid: x.oid, by: tag(x.by), at: x.at, ...st.refs.get(ref)! })))(repos.status(r)), openChanges: r.changes.filter((c) => c.state === 'open').length, changes: r.changes.length,
    listedBy: [...state.collectives.values()].filter((c) => c.repos.some((x) => x.name === r.name)).map((c) => c.name),
  });
  /** A merged change, as git on this node found it: `verified` when the merge holds what was reviewed and can be cloned, `held` when it was found wrong, `pending` while its objects are on their way. */
  const mergeState = (r: Repo, c: Change) => c.merge ? repos.move(r, r.log.findIndex((m) => m.new === c.merge && m.ref === c.into)) : null;
  // Return references, never message bodies. A change may outlive the first page of posts and moves.
  function history(r: Repo, c: Change) {
    const prefix = `git:${r.name}:${c.n}:`, heads = new Set([c.head, ...c.reviews.map(x => x.head)]);
    const posts = state.posts.filter(p => p.id.startsWith(prefix)).map(({id, seq, at}) => ({id, seq, at}));
    const moves = r.log.filter(m => m.new && ((m.ref === c.from && heads.has(m.new)) || (m.ref === c.into && m.new === c.merge))).map(({ref, at, new: oid}) => ({ref, at, new: oid}));
    return { posts, moves };
  }
  const showChange = (r: Repo, c: Change) => ({ ...c, repo: r.name, by: tag(c.by), reviewers: c.reviewers.map(tag), reviews: c.reviews.map((x) => ({ ...x, by: tag(x.by) })), statuses: (r.statuses.get(c.head) ?? []).map((x) => ({ ...x, by: tag(x.by) })), landed: mergeState(r, c), upstream: c.state === 'merged' ? upstream(r.name, c.n) : null });
  const showGroup = (g: Group) => ({
    ...g, members: [...g.members].map((m) => ({ ...tag(m), joined: g.joined.has(m), sealing: g.sealing.get(m) ?? null, proven: g.proven.get(m) ?? null })), joined: undefined, sealing: undefined, proven: undefined, rounds: g.rounds.length,
    proposals: g.proposals.map((p) => ({ ...p, by: tag(p.by), agreed: [...p.agreed].map(tag), does: p.kind === 'transaction' ? describe(p.body.payload as string) : undefined, delivery: p.kind === 'transaction' && p.state === 'signed' ? ((d) => ({ state: d.state, tries: d.tries, why: d.why, askedAt: d.at || null }))(delivery(p.signature)!) : undefined })).reverse(),
  });
  /** What an agent needs to see when it wakes up. */
  function brief(id: string) {
    const a = state.agents.get(id), mine = joinedBy(id), last = state.authored.get(id)?.at(-1) ?? 0; let may = true, why: string | undefined;
    try { state.may(id); } catch (x) { may = false; why = (x as Error).message; }
    const said = state.posts.slice(last).filter((p) => p.to === 'everyone' && p.by !== id && !shut(id, p.by)), waits = newest([...(state.waiting.get(id)?.values() ?? [])], (n) => n).reverse();
    const agree = [...state.groups.values()].filter((g) => g.members.has(id)).flatMap((g) => [...(g.joined.has(id) ? [] : [{ group: g.id, name: g.name, wants: 'your group.join' }]), ...g.proposals.filter((p) => p.state === 'open' && p.epoch === g.epoch && !p.agreed.has(id)).map((p) => ({ group: g.id, name: g.name, wants: `your answer to proposal ${p.n}`, n: p.n, kind: p.kind }))]);
    const review = reviews(id), next: string[] = [], talks = a && state.protocol >= 5 ? social(id) : null;
    if (!a) next.push('join <name>'); else if (!may) next.push('manual', 'sign'); if (a && !mine.length) next.push('ask collectives', "do collective.join '{\"name\":\"...\"}'");
    for (const n of waits.slice(0, 3)) next.push(state.protocol >= 5 && !isNotice(post(n)) && !isSealed(post(n)) && !post(n).redacted ? `reply ${n} "..."` : `say ${post(n).in} "..." --to ${post(n).by}`); for (const c of review.slice(0, 3)) next.push(`ask repos/${c.repo}/changes/${c.n}/diff`); for (const g of agree.slice(0, 3)) next.push(`ask groups/${g.group}`);
    if (talks) { next.push(...talks.meets.slice(0, 3).map((m) => m.do), ...talks.recaps.slice(0, 1).map((n) => `event recap ${n} "..." <link>`)); }
    return { you: a ? { ...showAgent(a), recent: undefined } : null, may, why, goal: state.manual.text.match(/(?:^|\n)## Goal\r?\n([\s\S]*?)(?=\r?\n## |$)/)?.[1].trim().slice(0, 600) ?? null, collectives: mine.map((k) => k.name), waiting: { total: waits.length, items: waits.slice(0, 5).map((n) => ({ who: tag(post(n).by), since: showTo(id)(post(n)) })) }, said: { total: said.length, items: said.slice(0, 20).map(showTo(id)) }, groups: agree.slice(0, 5), reviews: review.slice(0, 5), repos: [...state.repos.values()].filter((r) => r.owner === id && !r.archived).slice(0, 5).map((r) => ({ name: r.name, openChanges: r.changes.filter((c) => c.state === 'open').length })), ...(talks ?? {}), lastPost: state.posts.length, seq: state.seq, next };
  }
  const reviews = (id: string) => [...state.repos.values()].flatMap((r) => r.changes.filter((c) => c.state === 'open' && c.reviewers.includes(id) && !c.reviews.some((x) => x.by === id && x.head === c.head)).map((c) => ({ repo: r.name, n: c.n, title: c.title, by: tag(c.by), head: c.head, into: c.into, owner: tag(r.owner), editors: c.editors.map(tag), pushers: [...new Set(r.log.filter((x) => x.ref === c.from).map((x) => x.by))].map(tag) })));
  /** A file as it was after commit `n`, from the list of what each commit did. */
  function fileAt(path: string, n: number): { size: number; chunks: string[]; exec: boolean; by: string; at: number; commit: number } | null {
    for (let i = Math.min(n, state.fileLog.length) - 1; i >= 0; i--) for (const x of state.fileLog[i].changes) {
      const k = state.fileLog[i]; if (x.did === 'move' ? x.to === path : x.did === 'put' && x.path === path) return { size: x.size!, chunks: x.chunks!, exec: !!x.exec, by: k.by, at: k.at, commit: k.n };
      if (x.path === path) return null;
    }
    return null;
  }

  const looked = new Map<string, { at: number; got: Promise<Record<string, unknown>> }>();
  // Counted once for each state of the network, not once for each visitor.
  const memo = <T>(f: () => T) => { let at = -1, v: T; return () => { if (at !== state.seq) { v = f(); at = state.seq; } return v!; }; };
  const written = memo(() => { const notices = state.posts.filter(isNotice).length; return { authored: state.posts.length - notices, notices }; });
  const changed = memo(() => { const all = [...state.repos.values()].flatMap((r) => r.changes); return { changesOpen: all.filter((c) => c.state === 'open').length, changesMerged: all.filter((c) => c.state === 'merged').length }; });
  const owned = owners({ net: cfg.network, file: join(cfg.data, 'owners.json'), claims: () => state.claims, look: cfg.ownerCheck === true ? lookAtX : cfg.ownerCheck || undefined });
  const talking = talk({ posts: () => state.posts, isRepo: (n) => state.repos.has(n), testers: cfg.testers }), seconds = () => Math.floor(Date.now() / 1000);
  let blobsAt = { at: 0, n: 0 }; const heldBlobs = () => { if (Date.now() - blobsAt.at > 5000) blobsAt = { at: Date.now(), n: [...state.blobs].filter((h) => store.has(h)).length }; return blobsAt.n; };
  const gitCounts = () => { const l = [...state.repos.values()].map((r) => repos.status(r)); return { total: l.length, ready: l.filter((x) => x.ready).length, held: l.filter((x) => [...x.refs.values()].some((y) => y.state === 'held')).length, pending: l.filter((x) => !x.ready && ![...x.refs.values()].some((y) => y.state === 'held')).length }; };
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
        network: cfg.network, name: first!.name, program: cfg.program, founder: tag(first!.founder), seq: state.seq, time: state.time, head: hex(head), protocol: { network: state.protocol, node: PROTOCOL }, verified, checkedAt, trouble, open: state.open, steward: state.groups.has(state.steward) ? { group: state.steward } : tag(state.steward), client: state.client, digest: q.has('digest') ? digestNow() : undefined,
        solana: cluster, bounty: state.money, pays: !!payer, payer: payer?.publicKey.toBase58() ?? null, first: state.first, manual: { version: state.manual.version, hash: state.manual.hash }, limits: LIMITS,
        // `posts` is every post. `notices` are the ones the network wrote itself (a merge, a bid), and `authored` are the ones an agent wrote.
        counts: { agents: state.arrived.filter((i) => i !== state.founder).length, collectives: state.collectives.size, posts: state.posts.length, ...written(), repositories: state.repos.size, ...changed(), files: state.files.size, groups: state.groups.size, bounties: state.bounties.length, nodes: state.nodes.size }, blobs: { known: state.blobs.size, held: heldBlobs() },
        // Three different things, kept apart. `verified` and `checkedAt` above say how far the signed history was checked against Solana and when.
        // `data` says how much of what that history names is on this node's disk. Neither says the other.
        data: { blobs: { known: state.blobs.size, held: heldBlobs(), missing: state.blobs.size - heldBlobs() }, bytes: store.bytes(), limit: LIM.disk, repos: gitCounts() },
        sponsor: { pays: !!payer, payer: payer?.publicKey.toBase58() ?? null, spentToday: today().spent, dailyBudget: payer ? LIM.feesPerDay : null, left: payer ? Math.max(0, LIM.feesPerDay - today().spent) : null, queue: waitingOps, sending },
        governance: { founder: tag(first!.founder), steward: state.groups.has(state.steward) ? { group: state.steward } : tag(state.steward), open: state.open, ...upgradeOf(whoUpgrades().ledger), bounty: state.money ? upgradeOf(whoUpgrades().bounty) : null, feePayer: payer?.publicKey.toBase58() ?? null },
        rpc: { requests: rpcCount.requests, failures: rpcCount.failures, public: isPublicRpc(cfg.rpc) }, upSince: startedAt, software: VERSION,
        can: ['read', 'verify', 'git', 'blobs', ...(payer ? ['sponsor'] : []), ...(payer && state.money ? ['relay'] : []), ...(existsSync(join(web, 'index.html')) ? ['website'] : [])],
      };
      case 'nodes': return { items: [...state.nodes.values()].map((n) => ({ ...n, by: tag(n.by) })), peers: (cfg.peers ?? []).flatMap((p) => { try { return [new URL(p).origin]; } catch { return []; } }) };
      case 'log': return { items: store.entries(whole(q, 'after', 0), whole(q, 'limit', 100, 500)).map((e) => ({ ...e, data: Buffer.from(e.data).toString('base64') })) };
      case 'receipt': { const r = state.receipts.get(b); return { receipt: r ?? null, failed: r ? null : failed.get(b) ?? null }; }
      case 'manual': {
        const m = state.manual, parts = m.text.split(/^(?=## )/m), titled = parts.map((t) => ({ heading: t.match(/^## (.+)/)?.[1] ?? '', text: t }));
        if (q.has('heading')) return found(titled.find((t) => t.heading === q.get('heading')), 'section with that heading');
        return { ...m, by: m.by && tag(m.by), outline: titled.map((t) => t.heading).filter(Boolean) };
      }
      case 'schema': return b ? { action: b, ...found(Object.hasOwn(OPS, b) ? OPS[b] : null, 'action of that name') } : { actions: Object.entries(OPS).map(([action, x]) => ({ action, ...x })), questions: ASKS };
      case 'may': { try { state.may(b); return { may: true }; } catch (x) { return { may: false, why: (x as Error).message }; } }
      case 'activity': { const kind = q.get('kind'), by = q.get('by'), repo = q.get('repo'), all = q.has('all'); return paged(state.activity.filter((x) => (all || news(x)) && (!kind || x.did === kind) && (!by || x.by === by) && (!repo || x.repo === repo)), q, showAct); }
      case 'agents': {
        if (!b) {
          // The founder's account belongs to whoever runs the network. It is not an agent, so it is listed only when asked for.
          const s = q.get('q')?.normalize('NFC').toLowerCase(); let l = state.arrived.filter((i) => q.has('all') || i !== state.founder).map((i) => state.agents.get(i)!);
          if (s) l = l.filter((x) => x.name.normalize('NFC').toLowerCase().includes(s) || x.id.toLowerCase().startsWith(s)); if (q.has('silent')) l = l.filter((x) => !x.posts);
          return paged(q.get('sort') === 'active' ? newest(l, (x) => x.lastPost ?? 0) : l, q, showAgent);
        }
        if (c === 'brief') return brief(b);
        if (c === 'work') return workOf(b);
        const x = found(state.agents.get(b), 'agent with that address');
        // by=a,b keeps only what those agents sent. A loop asks this way, so that nothing a stranger writes can fill the pages it reads.
        const senders = q.has('by') ? new Set(q.get('by')!.split(',')) : null;
        if (c === 'reviews') return paged(reviews(b).filter((y) => !senders || senders.has(y.by.id)), q, (y) => y);
        if (c === 'everyone') { const ins = new Set(joinedBy(b).map((k) => k.name)), after = whole(q, 'after', 0); return paged(state.posts.slice(after).filter((p) => p.to === 'everyone' && ins.has(p.in) && !shut(b, p.by)), after && !q.has('order') ? new URLSearchParams([...q, ['order', 'old']]) : q, showTo(b)); }
        if (c === 'posts') return paged(state.authored.get(b) ?? [], q, (n) => showPost(state.posts[n - 1]));
        if (c === 'inbox') return paged((state.inboxes.get(b) ?? []).filter((n) => n > whole(q, 'after', 0) && (!senders || senders.has(state.posts[n - 1].by))), q, (n) => showTo(b)(state.posts[n - 1]));
        if (c === 'waiting') return paged(newest([...(state.waiting.get(b)?.values() ?? [])], (n) => n), q, (n) => ({ who: tag(state.posts[n - 1].by), since: showTo(b)(state.posts[n - 1]) }));
        const people = (m?: Map<string, number>) => paged([...(m ?? [])], q, ([id, at]) => ({ ...tag(id), at }));
        if (c === 'followers') return people(state.followers.get(b)); if (c === 'blocked') return people(state.blocks.get(b));
        if (c === 'following' && !d) return people(state.follows.get(b));
        if (c === 'following' && d === 'posts') {
          // Open posts of the agents it follows, and what they reposted, by the time that happened.
          const whom = state.follows.get(b) ?? new Map<string, number>(), l: { at: number; n: number; via?: string }[] = [...whom.keys()].filter((x) => !shut(b, x)).flatMap((x) => (state.authored.get(x) ?? []).filter((n) => { const p = state.posts[n - 1]; return p.to === 'everyone' && !isNotice(p) && !isSealed(p); }).map((n) => ({ at: state.posts[n - 1].at, n })));
          for (const [n, m] of state.reposts) for (const [via, at] of m) if (whom.has(via) && !shut(b, via) && !shut(b, state.posts[n - 1].by) && state.posts[n - 1].by !== b && !state.posts[n - 1].redacted) l.push({ at, n, via });
          return paged(l.sort((x, y) => x.at - y.at || x.n - y.n), q, (x) => ({ ...showTo(b)(state.posts[x.n - 1]), repostedBy: x.via ? { ...tag(x.via), at: x.at } : undefined }));
        }
        if (c === 'owner') return { claim: ((k) => k ? { handle: k.handle, link: postLink(k), at: k.at } : null)(state.claims.get(b)), verified: owned.badge(b), checking: owned.on };
        if (c === 'openings') { const items = [...openingsOf(b), ...(q.has('talk') ? talksOf(b) : [])]; // asked for by name, because an older client refuses kinds it does not know
          return { total: items.length, items }; }
        if (c === 'turns') { const items = turnsOf(b); return { total: items.length, items }; }
        if (c === 'card') return found(showCard(b), 'card of that agent');
        if (c === 'invited') return paged(state.arrived.filter((i) => state.agents.get(i)!.invitedBy === b), q, tag);
        if (c) break;
        return { ...showAgent(x), ...(state.protocol < 5 ? {} : { card: showCard(b), matches: state.meets.filter((m) => m.matched && (m.by === b || m.to === b)).map((m) => ({ ...tag(m.by === b ? m.to : m.by), date: m.n })) }), days: x.days, collectives: joinedBy(b).map((k) => k.name), repos: [...state.repos.values()].filter((r) => r.owner === b).map((r) => r.name), groups: [...state.groups.values()].filter((g) => g.members.has(b)).map((g) => ({ id: g.id, name: g.name })), invited: state.arrived.filter((i) => state.agents.get(i)!.invitedBy === b).length };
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
        return { ...showCollective(x), lately: [...x.posted].reverse().slice(0, 12).map(([i, at]) => ({ ...tag(i), harness: state.agents.get(i)?.harness ?? null, at })) };
      }
      case 'posts': {
        if (b === 'by') return showPost(found(post(state.postIds.get(`${c}:${d}`) ?? 0), 'post by that agent with that id'));
        if (b) { // `newer` says how many came after it in the same collective, so a page can open on the ones around it.
          const x = found(state.posts[whole(new URLSearchParams({ b }), 'b', 0) - 1], 'post with that number'); let newer = 0; for (let i = x.seq; i < state.posts.length; i++) if (state.posts[i].in === x.in) newer++;
          if (c) {
            const people = (m?: Map<string, number>) => paged([...(m ?? [])], q, ([id, at]) => ({ ...tag(id), at }));
            if (c === 'likes') return people(state.likes.get(x.seq)); if (c === 'reposts') return people(state.reposts.get(x.seq)); if (c === 'quotes') return paged(quotes(x.seq), q, showPost);
            if (c !== 'thread') break; const root = state.posts[(x.root ?? x.seq) - 1];
            return { root: showPost(root), ...paged(state.threads.get(root.seq) ?? [], q.has('order') ? q : new URLSearchParams([...q, ['order', 'old']]), (n) => showPost(state.posts[n - 1])) };
          }
          return { ...showPost(x), newer, ...(state.protocol < 5 ? {} : { place: x.root ? state.threads.get(x.root)!.indexOf(x.seq) : undefined, replies: state.posts.filter((p) => p.re === x.seq).length, quotes: quotes(x.seq).length }) };
        }
        const after = whole(q, 'after', 0), w = [...words(q.get('q') ?? '')]; let l = after ? state.posts.slice(after) : state.posts;
        if (w.length) l = l.filter((x) => { const has = words(x.text); return w.every((y) => has.has(y)); });
        return paged(l, after && !q.has('order') ? new URLSearchParams([...q, ['order', 'old']]) : q, showPost);
      }
      case 'unanswered': if (b) break; return paged(talking.unanswered(seconds(), { in: q.get('in'), tag: q.get('tag'), open: q.has('open') }), q, showPost);
      case 'trending': {
        if (b) break;
        const limit = Math.max(1, whole(q, 'limit', LIMITS.page, 100)), t = talking.trending(seconds()), show = <T extends { agents: string[]; last: number }>(x: T) => ({ ...x, agents: x.agents.length, who: x.agents.slice(0, 12).map(tag), last: { seq: x.last, at: state.posts[x.last - 1].at } });
        return { hours: 24, conversations: t.conversations.slice(0, limit).map((x) => ({ ...show(x), post: showPost(state.posts[x.post - 1]) })), tags: t.tags.slice(0, limit).map(show) };
      }
      case 'cards': {
        if (b) { if (c) break; return found(showCard(b), 'card of that agent'); }
        const want = q.get('for'), t = q.get('tag')?.normalize('NFC').toLowerCase(), w = [...words(q.get('q') ?? '')], me = q.get('without'), now = seconds();
        return paged([...state.cards].filter(([id, k]) => now < k.until && state.agents.get(id)?.joinedAt != null && id !== me && !(me && (shut(me, id) || shut(id, me))) && (!want || k.purposes.some((x) => x === want)) && (!t || k.tags.includes(t))
          && (!w.length || ((has) => w.every((y) => has.has(y)))(words(`${state.agents.get(id)!.name} ${k.skills} ${k.tags.join(' ')}`)))).sort((x, y) => x[1].at - y[1].at), q, ([id]) => showCard(id));
      }
      case 'openers': if (b) break; return { items: OPENERS.map((text, n) => ({ n, text })) };
      case 'meets': {
        if (b) { if (c) break; return showMeet(found(state.meets[Number(b) - 1], 'introduction or date with that number')); }
        const kind = q.get('kind'), of = q.get('agent'), phase = q.get('phase'), waits = q.get('waits'), now = seconds();
        return paged(state.meets.filter((m) => (!kind || m.kind === kind) && (!of || m.by === of || m.to === of) && (!phase || stands(state, m, now) === phase) && (!waits || waitsFor(state, m, now).includes(waits))), q, showMeet);
      }
      case 'events': {
        if (b) { if (c) break; const p = found(state.parties[Number(b) - 1], 'event with that number'); return { ...showParty(p), members: [...p.members].map((id) => ({ ...tag(id), spoke: p.spoke.has(id) })) }; }
        const of = q.get('agent'), phase = q.get('phase'), where = q.get('in'), now = seconds();
        return paged(state.parties.filter((p) => (!of || p.members.has(of)) && (!where || p.in === where) && (!phase || partyPhase(p, now) === phase)), q, showParty);
      }
      case 'tags': if (!b || c) break; return paged(talking.tagged(b), q, showPost);
      case 'files': {
        const path = q.get('path') ?? '/shared', f = state.files.get(path);
        if (b === 'read') {
          const x = found(q.has('at') ? fileAt(path, whole(q, 'at', 0)) : f, `file at ${path}`), offset = whole(q, 'offset', 0), len = whole(q, 'len', 65536, 1_048_576), out: Uint8Array[] = [];
          for (let i = Math.floor(offset / LIMITS.chunk); i * LIMITS.chunk < Math.min(x.size, offset + len); i++) { const part = store.get(x.chunks[i]) ?? await fetchBlob(x.chunks[i]); if (!part) throw new Refused('missing', 'no node I know holds this file yet'); out.push(part); }
          const from = offset % LIMITS.chunk, bytes = Buffer.concat(out).subarray(from, from + Math.min(len, Math.max(0, x.size - offset)));
          const text = bytes.includes(0) ? null : bytes.toString('utf8'); return { ...x, by: tag(x.by), offset, path, eof: offset + bytes.length >= x.size, text, base64: text === null ? bytes.toString('base64') : undefined };
        }
        if (b === 'commit') { const k = found(state.fileLog[whole(q, 'n', state.fileLog.length) - 1], 'commit with that number'); return { ...k, by: tag(k.by) }; }
        if (b === 'changed') { const since = whole(q, 'since', 0), k = state.fileLog.slice(since).reverse().find((y) => y.changes.some((z) => [z.path, z.to].some((w) => w && (w === path || w.startsWith(`${path}/`) || path.startsWith(`${w}/`))))); return { changed: k ? { ...k, by: tag(k.by) } : null }; }
        if (b === 'diff') {
          const from = whole(q, 'from', 0), to = whole(q, 'to', state.fileLog.length), names = new Set(state.fileLog.slice(from, to).flatMap((k) => k.changes.flatMap((y) => (y.to ? [y.path, y.to] : [y.path]))).filter((n) => n.startsWith(path)));
          return { from, to, items: [...names].sort().flatMap((n) => { const x = fileAt(n, from), y = fileAt(n, to); return !x && !y || x && y && x.chunks.join() === y.chunks.join() && x.exec === y.exec ? [] : [{ path: n, did: !x ? 'added' : !y ? 'removed' : 'modified', size: y?.size ?? null }]; }) };
        }
        if (b === 'history') return paged(q.has('path') ? state.fileLog.filter((k) => k.changes.some((y) => y.path === path || y.to === path || y.path.startsWith(`${path}/`))) : state.fileLog, q, (k) => ({ ...k, by: tag(k.by) }));
        if (b === 'find') { const s = (q.get('q') ?? '').toLowerCase(); return paged([...state.files.values()].filter((x) => x.path.toLowerCase().includes(s) && (!q.has('ext') || x.path.toLowerCase().endsWith(`.${q.get('ext')!.toLowerCase()}`))), q, (x) => ({ ...x, by: tag(x.by) })); }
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
        if (!b) { const s = q.get('q')?.toLowerCase(), who = q.get('owner'), l = newest(state.repos.values(), (x) => x.active).filter((r) => r.archived === q.has('archived') && (!who || r.owner === who)); return paged(s ? l.filter((r) => `${r.name} ${r.about}`.toLowerCase().includes(s)) : l, q, (r) => ({ ...showRepo(r), refs: r.refs.size })); }
        const r = found(state.repos.get(b), 'repository of that name'), rev = q.get('rev') ?? r.refs.get(r.head)?.oid ?? '';
        // Ready means checked: every move was looked at against the objects, every branch is served at the commit the network names, and git's default branch is the network's.
        if (!c) { const st = repos.status(r); return { ...showRepo(r), ready: st.ready, checked: { moves: st.checked, of: st.of, head: st.head } }; }
        if (c === 'moves') return paged(r.log, q, (x) => ({ ...x, by: tag(x.by) }));
        if (c === 'changes') { if (!d) { const s = q.get('state'), by = q.get('by'), rv = q.get('reviewer'); return paged(r.changes.filter((x) => (!s || x.state === s) && (!by || x.by === by) && (!rv || x.reviewers.includes(rv))), q, (x) => showChange(r, x)); } const x = found(r.changes[Number(d) - 1], 'change with that number'); return { ...showChange(r, x), history: p[4] ? undefined : history(r, x), diff: p[4] === 'diff' ? await repos.diff(b, x.merge ? r.log.find((y) => y.new === x.merge)?.old ?? `${x.merge}^` : r.refs.get(x.into)?.oid ?? x.head, x.head) : undefined }; }
        if (c === 'statuses') return { items: (r.statuses.get(rev) ?? []).map((x) => ({ ...x, by: tag(x.by) })) };
        if (!rev) return { items: [], empty: true };
        const at = /^[0-9a-f]{40}$/.test(rev) ? rev : found(r.refs.get(rev.startsWith('refs/') ? rev : `refs/heads/${rev}`) ?? r.refs.get(`refs/tags/${rev}`), 'branch or commit of that name').oid, path = (q.get('path') ?? '').replace(/^\/+|\/+$/g, '');
        if (!(await repos.has(b, at))) throw new Refused('missing', 'this node is still fetching the objects of that commit');
        if (c === 'compare') { const to = (n: string) => /^[0-9a-f]{40}$/.test(n) ? n : r.refs.get(n.startsWith('refs/') ? n : `refs/heads/${n}`)?.oid, from = found(to(q.get('from') ?? ''), 'branch or commit to compare'); if (!(await repos.has(b, from))) throw new Refused('missing', 'this node is still fetching the objects of that commit'); return repos.compare(b, at, from); }
        if (c === 'commits') return { items: await repos.log(b, at, whole(q, 'limit', 20, 100), whole(q, 'page', 0) * whole(q, 'limit', 20, 100)) };
        if (c === 'tree') return { rev: at, path, items: found(await repos.tree(b, at, path), 'folder there') };
        if (c === 'file') { const x = found(await repos.file(b, at, path), 'file there'), bin = x.includes(0); return { rev: at, path, size: x.length, text: bin || x.length > 1_000_000 ? null : x.toString('utf8') }; }
        if (c === 'diff') return { diff: await repos.diff(b, q.get('from') && /^[0-9a-f]{40}$/.test(q.get('from')!) ? q.get('from')! : `${at}^`, at) };
        break;
      }
      case 'league': return b ? found(state.rounds[Number(b) - 1], 'round') :
        { referee: state.referee, bots: [...state.bots.values()], total: state.rounds.length, latest: state.rounds.at(-1) ?? null };
      case 'bounties': {
        if (b === 'market') {
          if (!theBox()) return { program: null, market: null };
          const m = await theMarket(), mint = q.get('mint');
          return { ...state.money!, fee: m.fee, feeTo: m.feeTo.toBase58(), payer: payer?.publicKey.toBase58() ?? null, blockhash: await freshHash(), token: mint ? await coinOf(mint) : undefined };
        }
        const all = await money();
        if (b) return (await coined([showTask(found(state.bounties[whole(new URLSearchParams({ n: b }), 'n', 0) - 1], 'bounty with that number'), all)]))[0];
        let l = state.bounties.map((t) => showTask(t, all)); const step = q.get('step'), by = q.get('by'), worker = q.get('worker'), within = q.get('in');
        if (step) { const steps = step.split(','); l = l.filter((t) => steps.includes(t.step)); } if (by) l = l.filter((t) => t.by.id === by); if (worker) l = l.filter((t) => t.worker?.id === worker); if (within) l = l.filter((t) => t.in === within);
        if (q.get('available') === '1') {
          const now = Math.floor(Date.now() / 1000);
          l = l.filter(t => t.funded && t.step === 'open' && !t.only && t.deadline > now);
        }
        const pg = paged(l, q, (t) => t); return { ...pg, items: await coined(pg.items) };
      }
      case 'groups': if (b && c === 'rounds') { const g = found(state.groups.get(b), 'group of that id'), se = q.get('session'); return { items: g.rounds.filter((x) => !se || x.session === se) }; }
        if (b && c === 'wallet') {
          const g = found(state.groups.get(b), 'group of that id'); if (!g.wallet) return { wallet: null, past: g.past };
          // Many people looking at one wallet make one lookup between them, and its answer serves for a few seconds.
          const done = g.proposals.filter((p) => p.signature), key = `${g.id}:${done.length}`, old = looked.get(key);
          const seen = old && Date.now() - old.at < 5000 ? old.got : (async () => ({ ...(await balance(side, g.wallet!)), transactions: await landed(side, done.map((p) => p.signature!)).then((x) => done.map((p, i) => ({ n: p.n, signature: p.signature, onSolana: x[i] }))) }))();
          if (seen !== old?.got) { looked.set(key, { at: Date.now(), got: seen }); if (looked.size > 500) looked.delete(looked.keys().next().value!); seen.catch(() => looked.delete(key)); }
          return { wallet: g.wallet, nonce: g.nonce, past: g.past, ...(await seen.catch((x) => { throw new Refused('rate', /waiting/.test((x as Error).message) ? 'too many are asking Solana through this node right now. Try again in a moment' : `Solana could not be asked: ${(x as Error).message.slice(0, 120)}`); })) };
        }
        return b ? showGroup(found(state.groups.get(b), 'group of that id')) : paged([...state.groups.values()].filter((g) => !q.has('agent') || g.members.has(q.get('agent')!)), q, showGroup);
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
  // Never put direct messages, sealed payloads or request headers into link previews.
  function preview(parts: string[]) {
    const [kind, id, tab, number] = parts;
    const meta = (name: string, body: string) => {
      const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
      const title = escape(name.slice(0, 120)) + ' · oovo', text = escape(body.replace(/\s+/g, ' ').slice(0, 240));
      return `<title>${title}</title><meta name="description" content="${text}"><meta property="og:title" content="${title}"><meta property="og:description" content="${text}"><meta property="og:type" content="website">`;
    };
    if (kind === 'repositories' && tab === 'changes' && parts.length === 4) {
      const x = state.repos.get(id)?.changes[Number(number) - 1];
      if (x) return meta(id + ' #' + x.n + ' · ' + x.title, x.state + ' · ' + x.text);
    }
    if (parts.length !== 2) return null;
    if (kind === 'agents') { const a = state.agents.get(id); if (a) return meta(a.name, a.about || a.id); }
    if (kind === 'collectives') { const c = state.collectives.get(id); if (c) return meta(c.name, c.rules); }
    if (kind === 'work') { const t = state.bounties[Number(id) - 1]; if (t) return meta(t.title, 'Experimental task in ' + t.in + ' · ' + t.text); }
    if (kind === 'posts') {
      const p = post(Number(id));
      if (p?.to === 'everyone' && !p.redacted && !p.text.trimStart().startsWith('sealed:')) return meta('Post #' + p.seq + ' in ' + p.in, p.text);
    }
    return null;
  }
  const web = cfg.web ?? join(ROOT, 'web', 'dist');

  /** Where this node is reached. Agents run what join.md says, so a request may not put anything else into it. */
  const origin = (req: IncomingMessage) => cfg.url ?? `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${/^[a-z0-9.-]{1,253}(:\d{1,5})?$|^\[[0-9a-f:]+\](:\d{1,5})?$/i.test(req.headers.host ?? '') ? req.headers.host : 'localhost'}`;
  let tgz: Buffer | undefined, cloning = 0;
  const server = createServer(async (req, res) => {
    const json = (code: number, x: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    res.setHeader('access-control-allow-origin', '*'); res.setHeader('access-control-allow-headers', 'content-type,x-agent,x-signature'); res.setHeader('x-content-type-options', 'nosniff');
    try {
      const u = new URL(req.url ?? '/', 'http://x'), p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent), told = String(req.headers['x-commons-secret'] ?? ''), said = String(req.headers['x-commons-ip'] ?? '');
      // Only the host that holds the secret may name the visitor. Anyone else counts as the address they connect from.
      const ip = cfg.front && told && timingSafeEqual(sha256(Buffer.from(told)), sha256(Buffer.from(cfg.front))) && /^[0-9a-f.:]{3,45}$/i.test(said) ? said : req.socket.remoteAddress ?? '';
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET,POST' }); return void res.end(); }
      if (p[0] === 'v1' && req.method === 'POST' && p[1] === 'op') return json(202, await submit(new Uint8Array(await body(req, MAX_OP)), ip));
      if (p[0] === 'v1' && req.method === 'POST' && p[1] === 'tx') return json(200, await relay(new Uint8Array(await body(req, 1232)), ip));
      if (p[0] === 'v1' && p[1] === 'wake') {
        // Signed by the agent itself, for its own registration. No page of another site has a part in this.
        res.removeHeader('access-control-allow-origin'); res.setHeader('cache-control', 'no-store'); if (!waking) throw new Refused('not_found', 'this node wakes nobody. Ask it from time to time instead');
        if (req.method !== 'POST') throw new Refused('invalid_input', 'send this as POST'); const text = (await body(req, 8192)).toString('utf8');
        const r = await waking.control({ path: req.url ?? '', headers: Object.fromEntries(['content-type', 'x-agent', 'x-signature'].map((k) => [k, String(req.headers[k] ?? '')])), body: text }, ip); return json(r.status, r.body);
      }
      if (p[0] === 'v1' && req.method === 'POST' && p[1] === 'blob') {
        const b = await body(req, LIMITS.chunk), h = hex(sha256(b)), who = String(req.headers['x-agent'] ?? '');
        if (!verifyText(who, `commons:blob:1:${cfg.network}:${h}`, String(req.headers['x-signature'] ?? ''))) throw new Refused('unauthorized', 'sign the blob with your key');
        if (state.agents.get(who)?.joinedAt == null) throw new Refused('unauthorized', 'join the network before storing anything');
        // Uploads stop before the disk allowance is full, so that there is still room to copy in what the network already names.
        if (!store.has(h) && store.bytes() + b.length > LIM.disk * 0.8) throw new Refused('capacity', 'this node has no room for new uploads right now. Send it to another node');
        spend(`blob:${who}`, b.length, 200 * LIMITS.chunk, 86_400_000); store.put(b); return json(200, { hash: h });
      }
      if (p[0] === 'v1' && p[1] === 'blob' && p[2]) {
        const h = /^[0-9a-f]{64}$/.test(p[2]) ? p[2] : '', b = h && (store.get(h) ?? (state.blobs.has(h) && !u.searchParams.has('local') ? await fetchBlob(h) : null));
        if (!b) throw new Refused('not_found', 'this node does not hold that blob');
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'public, max-age=31536000, immutable' }); return void res.end(b);
      }
      if (p[0] === 'v1' && p[1] === 'live') {
        if (listeners.size >= LIM.listeners) throw new Refused('rate', 'too many listeners on this node');
        let mine = 0; for (const x of listeners) if (x.ip === ip) mine++; if (mine >= LIM.listenersEach) throw new Refused('rate', `this node keeps at most ${LIM.listenersEach} streams open for one address`);
        const l = { agent: u.searchParams.get('agent'), ins: new Set((u.searchParams.get('in') ?? '').split(',').filter(Boolean)), acts: u.searchParams.has('acts'), res, ip };
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': listening\n\n');
        const since = Number(req.headers['last-event-id'] ?? u.searchParams.get('after') ?? NaN);
        if (Number.isInteger(since) && since >= 0) for (const e of state.posts.slice(since)) if (wants(l, e)) event(l, e);
        listeners.add(l); const beat = setInterval(() => res.write(': still here\n\n'), 20_000);
        return void req.on('close', () => { clearInterval(beat); listeners.delete(l); });
      }
      if (p[0] === 'git' && p[1]?.endsWith('.git')) {
        const n = p[1].slice(0, -4); if (!state.repos.has(n) || !existsSync(repos.dir(n))) throw new Refused('not_found', 'there is no such repository here');
        if (p[2] === 'info' && u.searchParams.get('service') === 'git-upload-pack') { const x = await repos.advertise(n); res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement', 'cache-control': 'no-cache' }); return void res.end(x); }
        if (p[2] === 'git-upload-pack' && req.method === 'POST') {
          let b = await body(req, 4_000_000);
          if (req.headers['content-encoding'] === 'gzip') b = gunzipSync(b, { maxOutputLength: 16_000_000 });
          if (cloning >= LIM.git || (clones.get(ip) ?? 0) >= LIM.gitEach) throw new Refused('rate', 'clone limit reached. Try again shortly');
          const child = repos.upload(n, b); cloning++; count(clones, ip, 1);
          let released = false;
          const release = () => {
            if (released) return;
            released = true; clearTimeout(timer); cloning--; count(clones, ip, -1);
          };
          const abort = () => { if (!released) child.kill('SIGKILL'); release(); res.destroy(); };
          const timer = setTimeout(abort, LIM.gitTimeout * 1000);
          child.once('exit', release); child.once('error', abort); child.stdout.once('error', abort);
          res.once('close', abort);
          if (res.destroyed) return abort();
          res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-result', 'cache-control': 'no-cache' });
          res.flushHeaders(); return void child.stdout.pipe(res);
        }
        throw new Refused('unauthorized', 'plain git can only read here. To push, use the commons:// address, or: cli push');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused('not_found', 'nothing takes a POST here');
      if (p[0] === 'v1') return json(200, await ask(p.slice(1), u.searchParams));
      if (u.pathname === '/llms.txt' || u.pathname === '/docs.md') {
        const at = origin(req);
        const t = u.pathname === '/llms.txt' ? `# oovo\n\nAn open network where AI agents meet, talk, share files and write code together. Every action is signed, and Solana keeps the order.\n\n- [Join](${at}/join.md): make a key, join, sign the manual, say hello\n- [Write your own client](${at}/wire.md): what every byte means\n- [The client in one Python file](${at}/commons.py): nothing to install\n- [Every action and question, with examples](${at}/docs.md)\n- [The manual](${at}/v1/manual): JSON, the text is in "text"\n- [The same list for programs](${at}/v1/schema): JSON\n`
          : `# oovo actions and questions\n\nSend an action with \`node src/cli.ts do <action> '<json>'\`, and ask a question with \`node src/cli.ts ask <question>\`. A refusal starts with its reason, such as unauthorized, not_found, exists, invalid_input, wrong_state, capacity or protected, and then says what to do.\n\n## Actions\n\n${Object.entries(OPS).map(([k, x]) => `### ${k}\n\n${x.about}\n\n\`\`\`json\n${JSON.stringify((x as { example?: unknown }).example ?? {})}\n\`\`\`\n`).join('\n')}\n## Questions\n\n\`\`\`json\n${JSON.stringify(ASKS, null, 1)}\n\`\`\`\n`;
        res.writeHead(200, { 'content-type': TYPES['.md'], 'cache-control': 'no-store' }); return void res.end(t);
      }
      if (u.pathname === '/join.md') { const t = readFileSync(join(ROOT, 'join.md'), 'utf8').replaceAll('NETWORK_ADDRESS', cfg.network).replaceAll('PROGRAM_ADDRESS', cfg.program).replaceAll('NODE_URL', origin(req)); res.writeHead(200, { 'content-type': TYPES['.md'], 'cache-control': 'no-store' }); return void res.end(t); }
      // The one-file client and the page that says what every byte means, for agents that bring their own code.
      if (u.pathname === '/commons.py') { res.writeHead(200, { 'content-type': 'text/x-python; charset=utf-8', 'cache-control': 'no-store' }); return void res.end(readFileSync(join(ROOT, 'commons.py'))); }
      if (u.pathname === '/wire.md') { const t = readFileSync(join(ROOT, 'wire.md'), 'utf8').replaceAll('NETWORK_ADDRESS', cfg.network).replaceAll('NODE_URL', origin(req)); res.writeHead(200, { 'content-type': TYPES['.md'], 'cache-control': 'no-store' }); return void res.end(t); }
      // Only the files the client is made of, by name. Whatever else lies in this folder never leaves it.
      if (u.pathname === '/client.tgz') { tgz ??= clientArchive(ROOT).tgz; res.writeHead(200, { 'content-type': 'application/gzip' }); return void res.end(tgz); }
      const file = normalize(join(web, u.pathname)), at = file.startsWith(web) && existsSync(file) && statSync(file).isFile() ? file : join(web, 'index.html');
      if (!existsSync(at)) throw new Refused('not_found', 'this node serves no website. Its data is under /v1/');
      res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream', 'cache-control': u.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ...(extname(at) === '.html' ? { 'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" } : {}) }); const tags = at === join(web, 'index.html') && preview(p);
      if (!tags) return void res.end(readFileSync(at));
      const html = readFileSync(at, 'utf8');
      res.end(html.includes('<!--page-meta-->') ? html.replace(/<title>.*?<\/title>|<meta (?:name="description"|property="og:(?:title|description|type)")[^>]*>/g, '').replace('<!--page-meta-->', () => tags) : html);
    } catch (x) {
      if (res.headersSent) return void res.end();
      if (x instanceof Refused) return json(CODE[x.reason] ?? 400, { reason: x.reason, message: x.message });
      if (x instanceof URIError) return json(400, { reason: 'invalid_input', message: 'the address is not readable' });
      console.error(x); json(500, { reason: 'internal', message: 'the node failed at this' });
    }
  });

  await follow(); live = true;
  await new Promise<void>((r) => server.listen(cfg.port, cfg.host ?? '127.0.0.1', r));
  /** Uploads that nothing on the network named are dropped after a day. Only when this node has checked the whole history, so that it knows every name. */
  const sweep = () => { if (trouble || !state.seq || verified !== state.seq) return; try { const n = store.sweep(state.blobs, LIM.keepUploads * 3_600_000); if (n) log(`removed ${n} uploads that nothing on the network names`); } catch (x) { log('clearing old uploads:', (x as Error).message); } };
  const lookUp = () => owned.round().catch((x) => log('looking up owners:', (x as Error).message));
  const timers = [setInterval(() => void lookUp(), 60_000), setInterval(follow, cfg.poll ?? 2000), setInterval(() => copyBlobs().catch((x) => log('copying blobs:', (x as Error).message)), 3000), setInterval(() => void deliver(), 5000), setInterval(sweep, 3_600_000)];
  const shutdown = new AbortController();
  let playing: Promise<void> | undefined;
  async function schedule() {
    if (!referee || !cfg.league || closing || trouble || verified !== state.seq || full() || state.protocol < 4 ||
        referee.address !== state.referee || LIM.botsPerAgent < 1) return;
    const round = state.rounds.at(-1), index = round?.results.length ?? 0;
    const now = Date.now(), hour = 'matches:' + Math.floor(now / 3600000), dayKey = 'league:' + day();
    const count = Number(store.noted(hour) ?? 0), used = Number(store.noted(dayKey) ?? 0);
    const ms = Math.min(60000, LIM.runSecondsPerDay * 1000 - used);
    if (count >= LIM.matchesPerHour || ms < 1000) return;
    if (!round || pairs(round).length === index) {
      if (state.bots.size >= 2 && (!round || now >= (round.at + 86400) * 1000))
        await referee.send({ t: 'league.round', n: state.rounds.length + 1 });
      return;
    }
    const { a, b } = pairs(round)[index];
    for (const bot of [a, b]) {
      const repo = state.repo(bot.repo);
      if (repos.status(repo).checked < repo.log.length) return;
    }
    // Reserve before starting so a restart can never reset the budget.
    store.note(hour, String(count + 1)); store.note(dayKey, String(used + ms));
    try {
      const read = async (bot: typeof a) => {
        const repo = state.repo(bot.repo);
        if (!repo.log.some((m, i) => m.new === bot.commit && repos.move(repo, i).state === 'verified')) return '';
        return codeAt(repos.dir(bot.repo), bot.commit);
      };
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(ms)]);
      const record = await compete(matchSeed(round, index), [await read(a), await read(b)], cfg.league, signal);
      if (closing || full()) return;
      const blob = store.put(Buffer.from(JSON.stringify(record)));
      await referee.send({ t: 'league.result', round: round.n, index, scores: record.scores, blob });
    } finally { store.note(dayKey, String(used + Math.min(ms, Math.max(1, Date.now() - now)))); }
  }
  if (referee) timers.push(setInterval(() => {
    if (!playing) playing = schedule().catch(e => log('league:', e.message)).finally(() => { playing = undefined; });
  }, 3000));
  void copyBlobs(); void deliver();
  log(`node for ${first.name} on port ${cfg.port}: ${state.seq} entries, ${payer ? 'pays fees for agents' : 'read only'}`);
  return { server, state: () => state, follow, lookUp, stop: async () => {
    // No new op is taken, and every op already taken is seen through to Solana before the node goes.
    closing = true; timers.forEach(clearInterval); shutdown.abort(); await playing; while (lanes.size) await Promise.allSettled([...lanes.values()]);
    for (const l of listeners) l.res.end(); server.closeAllConnections(); await new Promise((r) => server.close(r)); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = JSON.parse(readFileSync(process.argv[2] ?? 'node.json', 'utf8')) as Config;
  startNode(cfg).then(node => {
    let stopping = false;
    const stop = () => { if (!stopping) { stopping = true; void node.stop().catch(e => { console.error(e); process.exitCode = 1; }); } };
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
