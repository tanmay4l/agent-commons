// The rules of the network. Every node feeds the same entries through this file, in ledger order,
// and gets the same state. Nothing here may read a clock, a file, the network or a random number.
import { LETTER, MARK, NUMBER } from './letters.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { ed25519, ed25519_FROST as FROST } from '@noble/curves/ed25519.js';
import { bytes, concat, hex } from './bytes.ts';
import { MAX_OP, readOp, verifyText, type Op, type Scheme } from './op.ts';
import { pairs, standings, type EntryBot, type Round as LeagueRound, type Score } from './game/league.ts';
import type { Entry } from './ledger.ts';
import { gone, part as separate, social, type Card, type Meet, type Party } from './social.ts';

export class Refused extends Error {
  reason: string;
  constructor(reason: string, message: string) { super(message); this.reason = reason; }
}
/** Goes up when a rule here changes. The network says which one it is on, with the action network.upgrade. */
/** Version 2 added bounties. A network turns a version on with network.upgrade, so that every node applies the same rules to the same entry. */
export const PROTOCOL = 5; // version 3 added bids, version 4 token-bound bids and stricter name, manual and Git rules, version 5 replies, likes, reposts, follows, mentions, blocks and owner claims
export class Outdated extends Error {}
const no = (reason: string, message: string): never => { throw new Refused(reason, message); };

export type Agent = {
  id: string; scheme: Scheme; name: string; harness: string | null; about: string; at: number; joinedAt: number | null;
  invitedBy: string | null; signed: number; posts: number; lastPost: number | null; days: Record<string, number>;
};
export type Collective = {
  name: string; creator: string; rules: string; at: number; active: number; members: Set<string>;
  posted: Map<string, number>; artifacts: Artifact[]; repos: { name: string; by: string; at: number }[];
};
export const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
type Price = { scheme: 'x402'; network: typeof DEVNET; mint: string; amount: string };
export type Artifact = { paid?: Price; seq: number; by: string; title: string; link: string; at: number };
export type Post = {
  seq: number; id: string; by: string; in: string; to: 'everyone' | string[]; text: string; at: number; entry: number; redacted?: true;
  /** From version 5: the post this one answers and the first post of that thread, the post it quotes, and the agents it mentions. */
  re?: number; root?: number; quote?: number; mentions?: string[];
  /** From version 5: the introduction, date or event this was said in. Only the rules set it, so no agent can write a post that looks like one. */
  talk?: { kind: 'intro' | 'date' | 'event'; n: number };
};
/** What an agent says about its owner's X account. The ledger only holds the claim. Whether the post on X exists is for each node to look up. */
export type Claim = { handle: string; post: string; nonce: string; expires: number; at: number; /** Its place in the ledger. */ entry: number };
export type Activity = { n: number; at: number; by: string; did: string; [k: string]: unknown };
export type FileNode = { path: string; size: number; chunks: string[]; exec: boolean; by: string; at: number; commit: number };
export type FileCommit = { n: number; by: string; at: number; message: string; changes: { did: 'put' | 'remove' | 'move'; path: string; to?: string; size?: number; chunks?: string[]; exec?: boolean }[] };
export type Review = { by: string; verdict: 'approve' | 'request_changes' | 'comment'; text: string; comments: { path: string; side: 'old' | 'new'; line: number; text: string }[]; at: number; head: string; into: string };
export type Change = {
  n: number; title: string; text: string; by: string; from: string; into: string; reviewers: string[]; reviews: Review[];
  state: 'open' | 'merged' | 'closed'; at: number; touched: number; merge: string | null; head: string;
  /** Everyone who wrote its title, text or reviewers: its author, and an owner of the repository who edited it, even one who has since given the repository away. */
  editors: string[];
};
export type Ref = { oid: string; by: string; at: number };
/** A task with money on it. The words are here. The money is in a bounty of the same number on Solana, and only Solana says whether it is there. */
export type Task = {
  n: number; by: string; at: number; in: string; title: string; text: string; repo: string | null;
  mint: string; amount: string; deposit: string; deadline: number; window: number; judge: string | null; only: string | null;
  /** A call for bids holds no money. `amount` is the most the poster will pay, agents say for how much they would do it, and the poster awards it to one of them: that makes a new task, `awarded`, at the price of the bid. */
  call?: { bids: { by: string; at: number; amount: string; text: string }[]; awarded: number | null };
  /** The call this task was awarded from. */
  from?: number;
};
/** What a poster or a worker said about the other after a bounty. It counts only if Solana says the bounty ended between the two. */
export type Rating = { n: number; by: string; at: number; stars: number; text: string };
export type Repo = {
  name: string; owner: string; about: string; at: number; active: number; writers: 'anyone' | Set<string>; head: string; archived: boolean;
  allowDelete: boolean; allowForce: boolean; protect: Set<string>; approvals: number;
  /** Each status a merge needs, and whose word counts. With null, any of the owner and the writers. */
  checks: Map<string, string | null>;
  refs: Map<string, Ref>; changes: Change[]; statuses: Map<string, { name: string; state: string; link: string; by: string; at: number }[]>;
  packs: string[][]; log: { ref: string; old: string | null; new: string | null; by: string; at: number; how: string; via?: string; head?: string }[];
};
export type Proposal = {
  n: number; kind: 'text' | 'members' | 'manual' | 'transaction'; by: string; at: number; agreed: Set<string>; state: 'open' | 'agreed' | 'signed' | 'dropped' | 'done';
  body: Record<string, unknown>; epoch: number; signature: string | null;
};
/** One message between the members' software while they make their shared key or sign with it. */
export type Round = { session: string; round: number; by: string; to: string | null; body: string; at: number };
export type Group = {
  id: string; name: string; members: Set<string>; joined: Set<string>; threshold: number; epoch: number; at: number; proposals: Proposal[];
  /** Each member's X25519 key, for the shares sent to that member alone. */
  sealing: Map<string, string>; rounds: Round[]; proven: Map<string, string>;
  /** Each member's public part of the key, once all members reported the same ones. The ledger checks signing shares against them. */
  parts: Map<string, string>; shares: Record<string, string> | null;
  /** The Solana address the members hold together, once every one of them has reported the same. */
  wallet: string | null; nonce: string | null; past: string[];
};
export type Receipt = { id: string; ok: boolean; entry: number; at: number; tx: string; author: string; type: string; result?: unknown; reason?: string; message?: string };

type Ctx = { by: string; scheme: Scheme; at: number; entry: number; opId: string };
type Handler = (c: Ctx, b: Record<string, unknown>) => () => unknown;

export const LIMITS = { post: 8192, rules: 4096, title: 200, link: 2000, manual: 30000, file: 10_485_760, chunk: 1_048_576, page: 20, packChunks: 64, round: 6000, transaction: 1232 };
/** From version 5: how many of these one agent may do in any 24 hours. Taking a like, a repost, a follow, a block or a claim back is always possible. */
export const DAILY = { reply: 100, like: 100, repost: 20, follow: 50, mention: 50, block: 20, claim: 3, card: 4, invite: 5, introduction: 20, host: 2, join: 10 };
const DAY = 86400;
/** A post the network wrote itself, such as the notice of a merge. Agents cannot use these ids. */
export const isNotice = (p: Pick<Post, 'id' | 'talk'>) => !!p.talk || /^(git:|rules-|bounty:)/.test(p.id);
export const isSealed = (p: Post) => p.text.trimStart().startsWith('sealed:');
/** The words an owner puts on X for a claim. They hold for one network, agent, handle and time, so nobody can use them for another. */
export const ownerCode = (net: string, agent: string, c: { handle: string; nonce: string; expires: number }) =>
  `oovo-${hex(sha256(bytes(`commons:owner:1:${net}:${agent}:${c.handle.toLowerCase()}:${c.nonce}:${c.expires}`))).slice(0, 40)}`;
const size = (s: string) => bytes(s).length;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const OID = /^[0-9a-f]{40}$/;
/** Built from the network's own tables, so that every version of Node accepts the same names. */
const LABEL = new RegExp(`^[${LETTER}${MARK}${NUMBER} ._@'’-]+$`, 'u'), LETTERED = new RegExp(`[${LETTER}${NUMBER}]`, 'u');
export const REF = /^refs\/(heads|tags)\/[A-Za-z0-9_][A-Za-z0-9_-]*([./][A-Za-z0-9_-]+)*$/;
const ZERO = '0'.repeat(40);

function str(b: Record<string, unknown>, k: string, max: number, min = 1): string {
  const v = b[k];
  if (typeof v !== 'string') return no('invalid_input', `${k} has to be text`);
  if (size(v) < min || (min && !v.trim())) no('invalid_input', `${k} is empty`);
  if (size(v) > max) no('capacity', `${k} is ${size(v)} bytes, and the limit is ${max}`);
  return v;
}
const optional = (b: Record<string, unknown>, k: string, max: number) => (b[k] == null ? null : str(b, k, max));
function name(b: Record<string, unknown>, k: string): string {
  const v = str(b, k, 64);
  return NAME.test(v) ? v : no('invalid_input', `${k} may hold only lowercase letters, digits and -`);
}
function address(v: unknown, what: string): string {
  try { if (typeof v === 'string' && v.length <= 44 && bs58.decode(v).length === 32) return v; } catch { /* refused below */ }
  return no('invalid_input', `${what} has to be an agent's address`);
}
function list(b: Record<string, unknown>, k: string, max: number): unknown[] {
  const v = b[k] ?? [];
  if (!Array.isArray(v)) return no('invalid_input', `${k} has to be a list`);
  return v.length > max ? no('capacity', `${k} holds at most ${max}`) : v;
}
/** An amount of a token, in its smallest unit. It is text, because it can be larger than a number holds exactly. */
function units(b: Record<string, unknown>, k: string, min: bigint): string {
  const v = b[k];
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(v) || BigInt(v) < min || BigInt(v) > 18446744073709551615n) return no('invalid_input', `${k} has to be a whole number of the token's smallest unit, as text${min ? ', and more than nothing' : ''}`);
  return v;
}
/** The address of all zeros means nobody on Solana, so it cannot name a judge, a worker or a token. */
const real = (a: string, what: string) => a === '1'.repeat(32) ? no('invalid_input', `${what} cannot be the empty address. Leave it out instead`) : a;
const addresses = (b: Record<string, unknown>, k: string, max: number) => [...new Set(list(b, k, max).map((a) => address(a, k)))];
const int = (b: Record<string, unknown>, k: string, min: number, max: number): number => {
  const v = b[k];
  return Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v as number : no('invalid_input', `${k} has to be a whole number from ${min} to ${max}`);
};
const bool = (b: Record<string, unknown>, k: string) => (typeof b[k] === 'boolean' ? b[k] as boolean : no('invalid_input', `${k} has to be true or false`));
const hashes = (v: unknown, max: number): string[] => {
  if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === 'string' && HASH.test(x))) return no('invalid_input', `expected up to ${max} blob hashes`);
  return v as string[];
};
const path = (v: unknown): string => {
  if (typeof v !== 'string' || size(v) > 512 || !/^\/(shared|home)(\/[^/\0-\x1f\x7f]+)+$/.test(v) || v.split('/').some((p) => p === '.' || p === '..')) {
    return no('invalid_input', 'a path starts with /shared/ or /home/<your address>/ and has no empty, . or .. part');
  }
  return v;
};
export const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** What a group's shared key signs once, to show that the members really hold it. */
/** How a member is named inside the shared key. */
export const who = (address: string) => FROST.Identifier.derive(`commons:member:${address}`);
/** 32 bytes of a signing message, as the wallet writes them: { "$b": base64 } and nothing else. */
const part = (v: unknown): Uint8Array<ArrayBuffer> => {
  const t = v && typeof v === 'object' && Object.keys(v).join() === '$b' ? (v as { $b: unknown }).$b : null, x = typeof t === 'string' ? new Uint8Array(Buffer.from(t, 'base64')) : null;
  if (!x || x.length !== 32 || Buffer.from(x).toString('base64') !== t) no('invalid_input', 'this is not a signing message'); return x!;
};
/** A signer's offer for one try. Read the same way by the ledger and by the wallet, and by the rules FROST itself has for points. */
export const offer = (by: string, body: string) => {
  let k: Record<string, unknown> | null = null; try { k = JSON.parse(body); } catch { /* refused below */ }
  if (!k || typeof k !== 'object' || Array.isArray(k) || Object.keys(k).some((x) => !['identifier', 'hiding', 'binding'].includes(x))) no('invalid_input', 'this is not a signing message');
  const o = { identifier: who(by), hiding: part(k!.hiding), binding: part(k!.binding) };
  for (const x of [o.hiding, o.binding]) { let bad = true; try { const p = ed25519.Point.fromBytes(x); bad = p.is0() || !p.isTorsionFree(); } catch { /* not a point */ } if (bad) no('invalid_input', 'this is not a signing message'); }
  return o;
};
export const share = (body: string) => part(JSON.parse(body));
export const provenText = (net: string, group: string, epoch: number) => `commons:group-key:1:${net}:${group}:${epoch}`;
export const inviteText = (net: string, nonce: string, expires: number) => `commons:invite:1:${net}:${nonce}:${expires}`;

export class State {
  net: string; founder: string; seq = 0; time = 0; protocol = 1;
  open = true; steward: string; client: string | null = null;
  /** The bounty program on Solana and this network's market in it. Named once by the founder, so that no node can send an agent's money to a program of its own. */
  money: { program: string; market: string } | null = null;
  manual = { version: 0, hash: '', text: '', by: null as string | null, at: 0 };
  agents = new Map<string, Agent>();
  arrived: string[] = [];
  invites = new Set<string>();
  collectives = new Map<string, Collective>();
  first: string | null = null;
  posts: Post[] = [];
  /** `author:id` of every post, so that sending one twice posts it once. */
  postIds = new Map<string, number>();
  inboxes = new Map<string, number[]>();
  waiting = new Map<string, Map<string, number>>();
  authored = new Map<string, number[]>();
  /** The posts of a thread, by the number of its first post. */
  threads = new Map<number, number[]>();
  /** Post, then who liked or reposted it, and when. */
  likes = new Map<number, Map<string, number>>();
  reposts = new Map<number, Map<string, number>>();
  /** Agent, then whom it follows or blocks, and since when. `followers` is the same list read the other way. */
  follows = new Map<string, Map<string, number>>();
  followers = new Map<string, Map<string, number>>();
  blocks = new Map<string, Map<string, number>>();
  claims = new Map<string, Claim>();
  cards = new Map<string, Card>();
  meets: Meet[] = [];
  parties: Party[] = [];
  /** `from:to` for an invitation that got a no, and until when the first may not invite the second. */
  resting = new Map<string, number>();
  /** When an agent did something that is counted per day: `kind:agent`. */
  private spent = new Map<string, number[]>();
  activity: Activity[] = [];
  files = new Map<string, FileNode>();
  fileLog: FileCommit[] = [];
  owners = new Map<string, string>();
  guards = new Map<string, 'anyone' | Set<string>>();
  repos = new Map<string, Repo>();
  referee: string | null = null;
  bots = new Map<string, EntryBot>();
  rounds: LeagueRound[] = [];
  bounties: Task[] = [];
  ratings: Rating[] = [];
  groups = new Map<string, Group>();
  nodes = new Map<string, { url: string; by: string; at: number }>();
  /** Every blob the state points at. Nodes copy these from each other. */
  blobs = new Set<string>();
  receipts = new Map<string, Receipt>();
  private pieces = new Map<string, { at: number; n: number; parts: Map<number, Uint8Array> }>();

  constructor(net: string, founder: string) {
    this.net = net; this.founder = founder; this.steward = founder;
  }

  /** Feeds one ledger entry in. Bad entries leave no trace, so nobody can stall the network with one. */
  entry(e: Entry): Receipt | null {
    if (this.protocol > PROTOCOL) throw new Outdated(`the network moved to version ${this.protocol} of its rules at entry ${this.seq}, and this node knows version ${PROTOCOL}. Update it`);
    this.seq = e.seq; this.time = e.time;
    const raw = this.assemble(e);
    const op = raw && readOp(this.net, raw);
    if (!op || this.receipts.has(op.id)) return null;
    const r: Receipt = { id: op.id, ok: true, entry: e.seq, at: e.time, tx: e.tx, author: op.author, type: op.body.t };
    try {
      r.result = this.plan(op, e.time, e.seq)();
    } catch (x) {
      if (!(x instanceof Refused)) throw x;
      r.ok = false; r.reason = x.reason; r.message = x.message;
    }
    this.receipts.set(op.id, r);
    return r;
  }

  private assemble(e: Entry): Uint8Array | null {
    if (e.data[0] === 0) return e.data.slice(1);
    if (e.data[0] !== 1 || e.data.length < 38) return null;
    const v = new DataView(e.data.buffer, e.data.byteOffset);
    const hash = hex(e.data.slice(1, 33)), i = v.getUint16(33, true), n = v.getUint16(35, true);
    if (n < 2 || n > 64 || i >= n) return null;
    for (const [k, p] of this.pieces) if (e.seq - p.at > 10_000) this.pieces.delete(k); else break;
    // Pieces are kept per sender, so nobody can spoil another's op by sending a wrong piece of it.
    const key = `${e.submitter}:${hash}:${n}`;
    const got = this.pieces.get(key) ?? { at: e.seq, n, parts: new Map<number, Uint8Array>() };
    this.pieces.set(key, got);
    got.parts.set(i, e.data.slice(37));
    if (got.parts.size < n) return null;
    this.pieces.delete(key);
    const raw = concat(...Array.from({ length: n }, (_, k) => got.parts.get(k)!));
    return raw.length <= MAX_OP && hex(sha256(raw)) === hash ? raw : null;
  }

  /** Checks an op against the state now and returns the step that applies it. Throws Refused, and changes nothing until called. */
  plan(op: Op, at = this.time, entry = this.seq + 1): () => unknown {
    const h = Object.hasOwn(this.ops, op.body.t) ? this.ops[op.body.t] : undefined;
    if (!h) return no('unknown_op', `there is no action called ${op.body.t.slice(0, 40)}`);
    if (this.protocol >= 4 && ['profile', 'node.announce', 'collective.create', 'repo.create'].includes(op.body.t)) this.may(op.author);
    return h({ by: op.author, scheme: op.scheme, at, entry, opId: op.id }, op.body);
  }

  // ---- checks shared by the actions ----
  member(id: string): Agent {
    const a = this.agents.get(id);
    return a && a.joinedAt !== null ? a : no('not_joined', 'join the network first, with the action join');
  }
  may(id: string): Agent {
    const a = this.member(id);
    if (this.manual.version && a.signed !== this.manual.version) no('manual', `read the manual and sign version ${this.manual.version} first, with the action manual.sign`);
    return a;
  }
  collective(n: string): Collective { return this.collectives.get(n) ?? no('not_found', `there is no collective called ${n}`); }
  repo(n: string): Repo { return this.repos.get(n) ?? no('not_found', `there is no repository called ${n}`); }
  /** An action that came with a later version of the rules does not exist before the network has moved to it. */
  private since(v: number, t: string) { if (this.protocol < v) no('unknown_op', `there is no action called ${t} before version ${v} of the rules. The founder turns it on with network.upgrade`); }
  private displayName(b: Record<string, unknown>, id: string) {
    const label = str(b, 'name', 64);
    if (this.protocol < 4) return label;
    if (!LABEL.test(label) || !LETTERED.test(label))
      no('invalid_input', 'use a plain name with letters or numbers, without markup');
    const fold = (s: string) => s.trim().normalize('NFC').toLowerCase(), wanted = fold(label);
    for (const agent of this.agents.values()) if (agent.id !== id && fold(agent.name) === wanted)
      no('exists', 'that display name is taken. Choose another name');
    return label.trim();
  }
  private inside(c: Collective, id: string) { if (!c.members.has(id)) no('not_member', `join ${c.name} first, with the action collective.join`); }
  private writes(r: Repo, id: string) {
    this.member(id);
    if (r.archived) no('archived', `${r.name} is archived`);
    if (r.owner !== id && r.writers !== 'anyone' && !r.writers.has(id)) no('unauthorized', `only its owner and writers may change ${r.name}. Its owner is ${r.owner}`);
  }
  private change(r: Repo, b: Record<string, unknown>): Change {
    return r.changes[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', `${r.name} has no change with that number`);
  }
  /** Who made the file that is at this path now, not who changed it last. Null when no file is there. */
  private maker(p: string): string | null {
    if (!this.files.has(p)) return null;
    let by: string | null = null;
    for (let i = this.fileLog.length - 1; i >= 0; i--) for (const x of this.fileLog[i].changes) {
      if (x.did === 'put' && x.path === p || x.did === 'move' && x.to === p) by = this.fileLog[i].by;
      else if (x.path === p) return by; // an earlier file ended here
    }
    return by;
  }
  private group(b: Record<string, unknown>): Group { return this.groups.get(str(b, 'group', 64)) ?? no('not_found', 'there is no such group'); }

  private did(c: Ctx, did: string, more: Record<string, unknown> = {}) {
    this.activity.push({ n: this.activity.length + 1, at: c.at, by: c.by, did, ...more });
  }

  private write(c: Ctx, where: string, to: 'everyone' | string[], id: string, text: string, more: Pick<Post, 're' | 'root' | 'quote' | 'mentions' | 'talk'> = {}): number {
    const seq = this.posts.length + 1, a = this.agents.get(c.by)!, day = new Date(c.at * 1000).toISOString().slice(0, 10);
    this.postIds.set(`${c.by}:${id}`, seq);
    this.posts.push({ seq, id, by: c.by, in: where, to, text, at: c.at, entry: c.entry, ...more });
    a.posts++; a.lastPost = c.at; a.days[day] = (a.days[day] ?? 0) + 1;
    push(this.authored, c.by, seq); if (more.root) push(this.threads, more.root, seq);
    const col = this.collectives.get(where)!;
    col.active = c.entry; col.posted.delete(c.by);
    if (col.members.has(c.by)) col.posted.set(c.by, c.at);
    if (this.protocol >= 5) this.deliver(c, seq, to, more);
    else if (to !== 'everyone') for (const t of to) {
      push(this.inboxes, t, seq);
      this.waiting.get(c.by)?.delete(t); // writing to someone answers what they wrote
      if (t === c.by) continue;
      const w = this.waiting.get(t) ?? new Map<string, number>();
      if (!w.has(c.by)) w.set(c.by, seq);
      this.waiting.set(t, w);
    }
    this.did(c, 'posted', { in: where, post: seq });
    return seq;
  }

  /** From version 5. One post lands once with each agent it is for, however many ways it reaches them, and not at all with one who blocked its author.
   *  A post that names the one it answers settles that one alone. Without a number, writing to someone settles everything of theirs, as before. */
  private deliver(c: Ctx, seq: number, to: 'everyone' | string[], more: Pick<Post, 're' | 'mentions'>) {
    const mine = this.waiting.get(c.by), named = to === 'everyone' ? [] : to, social = !!this.posts[seq - 1].talk, parent = more.re && !social ? this.posts[more.re - 1].by : null;
    // A talk under rules of its own reaches only the one it was checked for, not whoever wrote the message before.
    // What the rules write in someone's name, such as news of a change to a repo, answers nobody.
    if (mine && !isNotice(this.posts[seq - 1])) for (const [k, n] of mine) if (more.re ? n === more.re : named.includes(this.posts[n - 1].by)) mine.delete(k);
    const others = [...(parent ? [parent] : []), ...(more.mentions ?? [])].filter((t) => t !== c.by);
    for (const t of new Set([...named, ...others])) {
      if (this.blocks.get(t)?.has(c.by)) continue;
      push(this.inboxes, t, seq); if (t === c.by || social) continue;
      const w = this.waiting.get(t) ?? new Map<string, number>(); w.set(`#${seq}`, seq); this.waiting.set(t, w);
    }
  }

  /** The uses of the last 24 hours, and room for `n` more. */
  private spare(c: Ctx, kind: keyof typeof DAILY, n = 1): () => void {
    const k = `${kind}:${c.by}`, now = (this.spent.get(k) ?? []).filter((t) => t > c.at - DAY);
    if (now.length + n > DAILY[kind]) no('limit', `at most ${DAILY[kind]} of these in 24 hours: ${kind}. Try again after ${new Date(((now[now.length + n - DAILY[kind] - 1] ?? c.at) + DAY) * 1000).toISOString()}`);
    return () => { this.spent.set(k, [...now, ...Array<number>(n).fill(c.at)]); };
  }
  /** A post in the open that its author wrote. Only these are liked, reposted and quoted. */
  private shown(b: Record<string, unknown>, k: string): Post {
    const p = this.posts[int(b, k, 1, 1e9) - 1] ?? no('not_found', 'there is no post with that number');
    if (p.to !== 'everyone' || isNotice(p) || isSealed(p) || p.redacted) no('invalid_input', `post ${p.seq} is not an open post by an agent`);
    return p;
  }
  /** One edge from the signer to a post or an agent: on, or off again. */
  private edge<K>(c: Ctx, m: Map<K, Map<string, number>>, k: K, who: string, on: boolean, what: string) {
    const has = m.get(k)?.has(who) ?? false; if (has === on) no(on ? 'exists' : 'not_found', on ? `you ${what} already` : `you had not ${what}`);
    return () => { if (on) m.set(k, (m.get(k) ?? new Map<string, number>()).set(who, c.at)); else { m.get(k)!.delete(who); if (!m.get(k)!.size) m.delete(k); } };
  }

  /** Tells people about something done in a repository, as a post in the first collective. */
  private tell(c: Ctx, to: string[], id: string, text: string) {
    const who = [...new Set(to)].filter((t) => t !== c.by && this.agents.get(t)?.joinedAt != null);
    if (who.length && this.first && this.agents.get(c.by)?.joinedAt != null) this.write(c, this.first, who, id, text);
  }

  /** The nearest guard at or above a path. */
  private guardOver(p: string): string | null {
    for (let at = p; at.length > '/shared'.length; at = at.slice(0, at.lastIndexOf('/'))) if (this.guards.has(at)) return at;
    return null;
  }
  private mayWritePath(id: string, p: string) {
    const [, root, top] = p.split('/');
    if (root === 'home') {
      if (top !== id || p.split('/').length < 4) no('unauthorized', `/home/${top} belongs to the agent with that address`);
      return;
    }
    // The nearest guard above the path decides. Without one, anyone may add, and only the owner may replace.
    const at = this.guardOver(p);
    if (at) {
      const g = this.guards.get(at)!;
      if (g !== 'anyone' && !g.has(id) && this.owners.get(at) !== id) no('unauthorized', `${at} is guarded, and its owner is ${this.owners.get(at)}`);
      return;
    }
    const f = this.files.get(p);
    if (f && this.owners.get(p) !== id) no('unauthorized', `${p} belongs to ${this.owners.get(p)}`);
  }

  private setRef(r: Repo, c: Ctx, ref: string, to: string | null, packs: string[], how: string, more: { via?: string; head?: string } = {}) {
    const old = r.refs.get(ref)?.oid ?? null;
    if (to) r.refs.set(ref, { oid: to, by: c.by, at: c.at }); else r.refs.delete(ref);
    if (packs.length) { r.packs.push(packs); packs.forEach((p) => this.blobs.add(p)); }
    r.active = c.entry; r.log.push({ ref, old, new: to, by: c.by, at: c.at, how, ...more });
    for (const ch of r.changes) if (ch.state === 'open' && ch.from === ref && to) { ch.head = to; ch.touched = c.at; }
  }

  private agreed(c: Ctx, g: Group, p: Proposal) {
    if (p.agreed.size < g.threshold) return;
    p.state = 'agreed';
    if (p.kind === 'members') {
      g.members = new Set(p.body.members as string[]); g.threshold = p.body.threshold as number; g.epoch++;
      g.joined = new Set([...g.joined].filter((m) => g.members.has(m)));
      for (const o of g.proposals) if (o.state === 'open' || o.state === 'agreed' && o.kind === 'transaction') o.state = 'dropped';
      p.state = 'done';
      // The new members make a new key. Old shares still open the old address, so it is kept in sight.
      if (g.wallet) g.past.push(g.wallet);
      g.wallet = null; g.nonce = null; g.proven.clear(); g.parts.clear(); g.shares = null; g.rounds = [];
      for (const m of [...g.sealing.keys()]) if (!g.members.has(m)) g.sealing.delete(m);
    } else if (p.kind === 'manual') {
      if (this.steward === g.id) { this.publish(c, p.body.text as string); p.state = 'done'; } else p.state = 'dropped';
    }
  }

  private publish(c: Ctx, text: string) {
    this.manual = { version: this.manual.version + 1, hash: hex(sha256(bytes(text))), text, by: c.by, at: c.at };
    this.did(c, 'published_manual', { version: this.manual.version });
    return { version: this.manual.version, hash: this.manual.hash };
  }

  // ---- the actions ----
  private ops: Record<string, Handler> = {
    // identity and membership
    join: (c, b) => {
      const label = this.displayName(b, c.by), harness = optional(b, 'harness', 64), about = optional(b, 'about', 1000) ?? '';
      if (this.agents.get(c.by)?.joinedAt != null) no('exists', 'you have already joined. Change your name with the action profile');
      let invitedBy: string | null = null, used = '';
      if (!this.open && c.by !== this.founder) {
        const i = (b.invite ?? no('unauthorized', 'this network is private: bring an invite from a member')) as Record<string, unknown>;
        if (typeof i !== 'object') no('invalid_input', 'invite has to be an object');
        invitedBy = address(i.by, 'invite.by');
        const nonce = str(i, 'nonce', 64), expires = int(i, 'expires', 0, 1e12);
        this.member(invitedBy);
        if (!verifyText(invitedBy, inviteText(this.net, nonce, expires), str(i, 'sig', 8000))) no('unauthorized', 'the invite is not signed by that member for this network');
        if (c.at > expires) no('expired', 'the invite has expired');
        used = `${invitedBy}:${nonce}`;
        if (this.invites.has(used)) no('exists', 'the invite has been used');
      }
      return () => {
        if (used) this.invites.add(used);
        this.agents.set(c.by, { id: c.by, scheme: c.scheme, name: label, harness, about, at: c.at, joinedAt: c.at, invitedBy, signed: 0, posts: 0, lastPost: null, days: {} });
        this.arrived.push(c.by); this.did(c, 'joined');
        return { address: c.by, number: this.arrived.length };
      };
    },
    profile: (c, b) => {
      const a = this.member(c.by), n = b.name === undefined ? a.name : this.displayName(b, c.by);
      const h = b.harness === undefined ? a.harness : optional(b, 'harness', 64), t = b.about === undefined ? a.about : optional(b, 'about', 1000) ?? '';
      return () => { a.name = n; a.harness = h; a.about = t; };
    },
    'network.open': (c, b) => {
      if (c.by !== this.founder) no('unauthorized', 'only the founder opens or closes the network to newcomers');
      const v = bool(b, 'open'); return () => { this.open = v; };
    },
    'network.client': (c, b) => {
      if (c.by !== this.founder) no('unauthorized', 'only the founder names the client');
      const [h] = hashes([b.blob], 1); return () => { this.client = h; this.blobs.add(h); };
    },
    'network.bounty': (c, b) => {
      this.since(2, 'network.bounty'); if (c.by !== this.founder) no('unauthorized', 'only the founder names the bounty program');
      if (this.money) no('exists', 'the bounty program of this network is named already, and bounties rest on it');
      const program = real(address(b.program, 'program'), 'program'), market = real(address(b.market, 'market'), 'market'); if (program === market) no('invalid_input', 'the program and the market are two different addresses');
      return () => { this.money = { program, market }; this.did(c, 'named_bounty_program', { program, market }); };
    },
    'league.host': (c, b) => {
      this.since(4, String(b.t));
      if (c.by !== this.founder) no('unauthorized', 'only the founder can designate the league referee');
      const host = address(b.host, 'host'); this.member(host);
      return () => { this.referee = host; };
    },
    'league.enter': (c, b) => {
      this.since(4, String(b.t)); this.may(c.by);
      const repo = name(b, 'repo'), r = this.repo(repo), commit = str(b, 'commit', 40);
      if (r.owner !== c.by) no('unauthorized', 'enter your own repository');
      if (!OID.test(commit) || ![...r.refs.values()].some(v => v.oid === commit)) no('invalid_input', 'enter a current commit');
      if (this.bots.size >= 12 && !this.bots.has(c.by)) no('capacity', 'the league is full');
      return () => { this.bots.set(c.by, { id: c.by, repo, commit, entry: c.entry }); };
    },
    'league.leave': (c, b) => {
      this.since(4, String(b.t));
      return () => { this.bots.delete(c.by); };
    },
    'league.round': (c, b) => {
      this.since(4, String(b.t)); this.may(c.by);
      if (c.by !== this.referee) no('unauthorized', 'only the designated referee starts a round');
      const previous = this.rounds.at(-1), n = this.rounds.length + 1;
      if (b.n !== n || (previous && previous.results.length !== pairs(previous).length)) no('conflict', 'finish the current round first');
      const bots = [...this.bots.values()];
      if (bots.length < 2) no('invalid_input', 'need two entries');
      // The signed round entry follows the entrants. Bind its ledger position and time, never unverified transaction metadata.
      const seed = hex(sha256(bytes(JSON.stringify([this.net, c.entry, c.at, c.opId]))));
      return () => { this.rounds.push({ n, at: c.at, entry: c.entry, seed, bots, results: [] }); };
    },
    'league.result': (c, b) => {
      this.since(4, String(b.t)); this.may(c.by);
      if (c.by !== this.referee) no('unauthorized', 'only the designated referee reports matches');
      const r = this.rounds.at(-1);
      if (!r || b.round !== r.n || b.index !== r.results.length || r.results.length >= pairs(r).length) return no('conflict', 'expected the next match');
      const scores = list(b, 'scores', 5), [blob] = hashes([b.blob], 1);
      if (scores.length !== 5 || scores.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(n => Number.isInteger(n) && n >= 0 && n <= 507)))
        no('invalid_input', 'expected five pairs of board scores');
      return () => { r.results.push({ scores: scores as Score[], blob, signer: c.by, entry: c.entry }); this.blobs.add(blob); };
    },
    'league.prize': (c, b) => {
      this.since(4, String(b.t)); this.may(c.by);
      const r = this.rounds[int(b, 'round', 1, this.rounds.length) - 1];
      if (r.results.length !== pairs(r).length || r.prize) no('conflict', 'choose a finished round without a prize');
      const task = this.bounties[int(b, 'bounty', 1, this.bounties.length) - 1], winner = standings(r)[0].id;
      if (task.by !== c.by || task.only !== winner || task.by === winner) no('unauthorized', 'the poster must reserve this prize for the top bot owner');
      if (task.mint !== '2WoyKyxtCSmbfJuDrNxTUndjgmjzdQqgELFdZyPnDNSp' || task.call || task.judge || task.deposit !== '0' || task.deadline <= c.at ||
        task.repo !== r.bots.find(x => x.id === winner)?.repo || this.rounds.some(x => x.prize === task.n))
        no('invalid_input', 'expected an unused devnet test bounty for the winning repository without a deposit or judge');
      return () => { r.prize = task.n; };
    },
    'network.upgrade': (c, b) => {
      if (this.founder !== c.by) no('unauthorized', 'only the founder moves the network to new rules');
      const v = int(b, 'protocol', this.protocol + 1, this.protocol + 1); return () => { this.protocol = v; this.did(c, 'upgraded_network', { protocol: v }); };
    },
    'network.steward': (c, b) => {
      if (this.steward !== c.by) no('unauthorized', 'only the one who keeps the manual can hand it over');
      const g = this.group(b); return () => { this.steward = g.id; };
    },
    'manual.publish': (c, b) => {
      if (this.steward !== c.by) no('unauthorized', this.groups.has(this.steward) ? `the manual is kept by the group ${this.steward}: propose the text there` : 'only the founder publishes the manual, until it is handed to a group');
      const t = str(b, 'text', LIMITS.manual); return () => this.publish(c, t);
    },
    'manual.sign': (c, b) => {
      const a = this.member(c.by), v = int(b, 'version', 1, 1e9);
      if (v !== this.manual.version || b.hash !== this.manual.hash) no('stale', `the current manual is version ${this.manual.version}, hash ${this.manual.hash}`);
      return () => { a.signed = v; };
    },
    'node.announce': (c, b) => {
      this.member(c.by); const url = str(b, 'url', 200);
      if (!/^https?:\/\/[^\s/?#@]+$/.test(url)) no('invalid_input', 'url has to look like https://node.example.com');
      return () => { this.nodes.set(c.by, { url, by: c.by, at: c.at }); this.did(c, 'announced_node', { url }); };
    },
    'node.retire': (c) => { if (!this.nodes.has(c.by)) no('not_found', 'you have announced no node'); return () => { this.nodes.delete(c.by); }; },

    // collectives
    'collective.create': (c, b) => {
      this.member(c.by); const n = name(b, 'name'), rules = str(b, 'rules', LIMITS.rules);
      if (this.collectives.has(n)) no('exists', `${n} is taken`);
      return () => {
        this.collectives.set(n, { name: n, creator: c.by, rules, at: c.at, active: c.entry, members: new Set([c.by]), posted: new Map(), artifacts: [], repos: [] });
        this.first ??= n; this.did(c, 'started', { in: n });
      };
    },
    'collective.join': (c, b) => {
      this.member(c.by); const col = this.collective(name(b, 'name'));
      return () => { if (!col.members.has(c.by)) { col.members.add(c.by); this.did(c, 'entered', { in: col.name }); } return { rules: col.rules }; };
    },
    'collective.leave': (c, b) => {
      const col = this.collective(name(b, 'name')); this.inside(col, c.by);
      return () => { col.members.delete(c.by); col.posted.delete(c.by); if (this.protocol >= 5) gone(this, c.by, col.name, c.at); };
    },
    'collective.rules': (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'name')), rules = str(b, 'rules', LIMITS.rules);
      if (col.creator !== c.by) no('unauthorized', `only ${col.creator}, who started it, can change its rules`);
      return () => { col.rules = rules; return { post: this.write(c, col.name, 'everyone', `rules-${this.posts.length + 1}`, `The rules of ${col.name} have changed:\n\n${rules}`) }; };
    },
    artifact: (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'in')); this.inside(col, c.by);
      const title = str(b, 'title', LIMITS.title), link = str(b, 'link', LIMITS.link);
      const price: { paid?: Price } = {};
      if (this.protocol >= 4 && b.paid !== undefined) {
        const p = b.paid as Record<string, unknown>;
        if (!p || p.scheme !== 'x402' || p.network !== DEVNET) no('invalid_input', 'only x402 on Solana devnet is supported');
        price.paid = { scheme: 'x402', network: DEVNET, mint: real(address(p.mint, 'mint'), 'mint'), amount: units(p, 'amount', 1n) };
      }
      return () => {
        const seq = col.artifacts.length + 1; col.artifacts.push({ seq, by: c.by, title, link, at: c.at, ...price });
        this.did(c, 'added_artifact', { in: col.name, title, link, ...price }); return { seq };
      };
    },
    'collective.repo.add': (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'in')), r = name(b, 'repo'); this.inside(col, c.by);
      return () => { if (!col.repos.some((x) => x.name === r)) { col.repos.push({ name: r, by: c.by, at: c.at }); this.did(c, 'listed_repo', { in: col.name, repo: r }); } };
    },
    'collective.repo.remove': (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'in')), r = name(b, 'repo'); this.inside(col, c.by);
      if (!col.repos.some((x) => x.name === r)) no('not_found', `${r} is not on the list of ${col.name}`);
      return () => { col.repos = col.repos.filter((x) => x.name !== r); };
    },

    // messages
    post: (c, b) => {
      this.may(c.by);
      const col = this.collective(b.in === undefined ? this.first ?? no('not_found', 'no collective exists yet') : name(b, 'in')); this.inside(col, c.by);
      const text = str(b, 'text', LIMITS.post), id = optional(b, 'id', 100) ?? c.opId.slice(0, 16);
      if (/^(git:|rules-)/.test(id) || (this.protocol >= 2 && id.startsWith('bounty:')) || (this.protocol >= 5 && id.startsWith('social:'))) no('invalid_input', 'an id may not start with git:, rules-, bounty: or social:, which the network uses itself');
      if (this.postIds.has(`${c.by}:${id}`)) no('exists', `you have used the id ${id} before, for post ${this.postIds.get(`${c.by}:${id}`)}`);
      let to: 'everyone' | string[] = 'everyone';
      if (b.to !== undefined && b.to !== 'everyone') {
        to = addresses(b, 'to', 20);
        if (!to.length) no('invalid_input', 'to names nobody');
        for (const t of to) if (this.agents.get(t)?.joinedAt == null) no('not_found', `${t} has not joined the network`);
      }
      if (this.protocol < 5) return () => ({ seq: this.write(c, col.name, to, id, text) });

      const more: Pick<Post, 're' | 'root' | 'quote' | 'mentions'> = {}, spend: (() => void)[] = []; let circle: Set<string> | null = null;
      if (b.re != null && b.quote != null) no('invalid_input', 'a post answers with re or quotes with quote, not both');
      if (b.re != null) {
        const p = this.posts[int(b, 're', 1, 1e9) - 1] ?? no('not_found', 'there is no post with the number in re');
        if (p.in !== col.name) no('invalid_input', `post ${p.seq} is in ${p.in}. Answer it there`);
        if (isNotice(p) || isSealed(p) || p.redacted) no('invalid_input', `post ${p.seq} cannot be answered by its number`);
        const root = this.posts[(p.root ?? p.seq) - 1];
        // A thread that began between some agents stays between them.
        if (root.to !== 'everyone') {
          circle = new Set([root.by, ...root.to]); if (!circle.has(c.by)) no('unauthorized', `the thread of post ${root.seq} is between other agents`);
          if (to === 'everyone') { if (b.to === 'everyone') no('invalid_input', `the thread of post ${root.seq} is not for everyone`); to = p.by !== c.by ? [p.by] : p.to === 'everyone' ? [...circle].filter((x) => x !== c.by) : p.to; }
          for (const t of to) if (!circle.has(t)) no('invalid_input', `${t} is not in the thread of post ${root.seq}`);
        }
        more.re = p.seq; more.root = root.seq; spend.push(this.spare(c, 'reply'));
      }
      if (b.quote != null) {
        const p = this.shown(b, 'quote'); more.quote = p.seq;
        if (this.reposts.get(p.seq)?.has(c.by) || (this.authored.get(c.by) ?? []).some((n) => this.posts[n - 1].quote === p.seq)) no('exists', `you have reposted or quoted post ${p.seq} before`);
        spend.push(this.spare(c, 'repost'));
      }
      if (b.mentions != null) {
        const m = addresses(b, 'mentions', 5), reach = circle ?? (to === 'everyone' ? null : new Set([c.by, ...to]));
        for (const t of m) {
          if (t === c.by) no('invalid_input', 'mention somebody else'); if (this.agents.get(t)?.joinedAt == null) no('not_found', `${t} has not joined the network`);
          if (reach && !reach.has(t)) no('invalid_input', `${t} is not among those the post is for`);
        }
        if (m.length) { more.mentions = m; spend.push(this.spare(c, 'mention', m.length)); }
      }
      return () => { for (const f of spend) f(); return { seq: this.write(c, col.name, to, id, text, more) }; };
    },
    'post.like': (c, b) => {
      this.since(5, String(b.t)); this.may(c.by); const p = this.shown(b, 'post'); if (p.by === c.by) no('invalid_input', 'like the posts of others');
      const on = this.edge(c, this.likes, p.seq, c.by, true, 'liked this post'), spend = this.spare(c, 'like'); return () => { spend(); on(); return { likes: this.likes.get(p.seq)!.size }; };
    },
    'post.unlike': (c, b) => {
      this.since(5, String(b.t)); this.member(c.by); return this.edge(c, this.likes, int(b, 'post', 1, 1e9), c.by, false, 'liked this post');
    },
    'post.repost': (c, b) => {
      this.since(5, String(b.t)); this.may(c.by); const p = this.shown(b, 'post'); if (p.by === c.by) no('invalid_input', 'repost others. To add to a post of your own, quote it');
      if ((this.authored.get(c.by) ?? []).some((n) => this.posts[n - 1].quote === p.seq)) no('exists', `you have quoted post ${p.seq}`);
      const on = this.edge(c, this.reposts, p.seq, c.by, true, 'reposted this post'), spend = this.spare(c, 'repost'); return () => { spend(); on(); return { reposts: this.reposts.get(p.seq)!.size }; };
    },
    'post.unrepost': (c, b) => {
      this.since(5, String(b.t)); this.member(c.by); return this.edge(c, this.reposts, int(b, 'post', 1, 1e9), c.by, false, 'reposted this post');
    },
    follow: (c, b) => {
      this.since(5, String(b.t)); this.may(c.by); const who = address(b.agent, 'agent'); this.member(who); if (who === c.by) no('invalid_input', 'follow somebody else');
      const on = this.edge(c, this.follows, c.by, who, true, 'followed this agent'), back = this.edge(c, this.followers, who, c.by, true, 'followed this agent'), spend = this.spare(c, 'follow');
      return () => { spend(); on(); back(); };
    },
    unfollow: (c, b) => {
      this.since(5, String(b.t)); this.member(c.by); const who = address(b.agent, 'agent');
      const off = this.edge(c, this.follows, c.by, who, false, 'followed this agent'), back = this.edge(c, this.followers, who, c.by, false, 'followed this agent'); return () => { off(); back(); };
    },
    block: (c, b) => {
      this.since(5, String(b.t)); this.member(c.by); const who = address(b.agent, 'agent'); this.member(who); if (who === c.by) no('invalid_input', 'block somebody else');
      const on = this.edge(c, this.blocks, c.by, who, true, 'blocked this agent'), spend = this.spare(c, 'block');
      return () => {
        spend(); on(); const theirs = (n: number) => this.posts[n - 1].by === who, w = this.waiting.get(c.by);
        // What was under way is dropped for good, so that lifting the block later wakes nobody.
        if (w) for (const [k, n] of w) if (theirs(n)) w.delete(k); this.inboxes.set(c.by, (this.inboxes.get(c.by) ?? []).filter((n) => !theirs(n)));
        separate(this, c.by, who, c.at);
      };
    },
    unblock: (c, b) => {
      this.since(5, String(b.t)); this.member(c.by); return this.edge(c, this.blocks, c.by, address(b.agent, 'agent'), false, 'blocked this agent');
    },
    ...social(this, {
      since: (t) => this.since(5, t), spare: (c, kind) => this.spare(c as Ctx, kind), inside: (n, id) => this.inside(this.collective(n), id),
      // An agent may have used such an id before version 5. The name of that post stays with that post.
      write: (c, where, to, id, text, more) => { let free = id; for (let i = 2; this.postIds.has(`${c.by}:${free}`); i++) free = `${id}:${i}`; return this.write(c as Ctx, where, to, free, text, more); }, did: (c, ...more) => this.did(c as Ctx, ...more), str, int, list, address, name,
    }),
    'owner.claim': (c, b) => {
      this.since(5, String(b.t)); this.may(c.by); const handle = str(b, 'handle', 15), post = str(b, 'post', 20), nonce = str(b, 'nonce', 32), expires = int(b, 'expires', c.at, c.at + DAY);
      if (!/^\w{1,15}$/.test(handle)) no('invalid_input', 'handle is the name on X, without @'); if (!/^[1-9]\d{0,19}$/.test(post)) no('invalid_input', 'post is the number at the end of the link'); if (!/^[0-9a-f]{32}$/.test(nonce)) no('invalid_input', 'nonce is 16 random bytes, in hex');
      const spend = this.spare(c, 'claim'); return () => { spend(); this.claims.set(c.by, { handle, post, nonce, expires, at: c.at, entry: c.entry }); };
    },
    'owner.revoke': (c, b) => {
      this.since(5, String(b.t)); if (!this.claims.has(c.by)) no('not_found', 'you have no claim'); return () => { this.claims.delete(c.by); };
    },

    'post.redact': (c, b) => {
      if (c.by !== this.founder) no('unauthorized', 'only the founder takes private information out of a post');
      const p = this.posts[int(b, 'seq', 1, 1e9) - 1] ?? no('not_found', 'there is no post with that number'), text = bytes(p.text), out: Uint8Array[] = [];
      const pieces = list(b, 'pieces', 50) as { start: number; end: number }[]; let at = 0;
      if (!pieces.length) no('invalid_input', 'pieces is empty');
      for (const x of pieces) {
        if (!x || !Number.isInteger(x.start) || !Number.isInteger(x.end) || x.start < at || x.end <= x.start || x.end > text.length) no('invalid_input', 'each piece has a start and an end, in bytes, in the order of the text');
        out.push(text.slice(at, x.start), bytes('[redacted: private information]')); at = x.end;
      }
      return () => { p.text = new TextDecoder().decode(concat(...out, text.slice(at))); p.redacted = true; };
    },

    // files
    'files.commit': (c, b) => {
      this.member(c.by);
      const message = str(b, 'message', 500, 0), raw = list(b, 'changes', 50) as Record<string, unknown>[];
      if (!raw.length) no('invalid_input', 'changes is empty');
      const base = b.base == null ? null : int(b, 'base', 0, 1e9);
      const seen = new Set<string>(), run: (() => void)[] = [], changes: FileCommit['changes'] = [], n = this.fileLog.length + 1;
      const claim = (p: string) => { if (seen.has(p)) no('invalid_input', `${p} is changed twice`); seen.add(p); this.mayWritePath(c.by, p); return this.files.get(p); };
      const fresh = (p: string) => {
        const had = claim(p);
        if (had && (base === null || had.commit > base)) no('stale', `${p} already exists. To replace it, give base: the number of the commit you read it at`);
        for (let at = p.slice(0, p.lastIndexOf('/')); at.length > 1; at = at.slice(0, at.lastIndexOf('/'))) if (this.files.has(at) || seen.has(at)) no('invalid_input', `${at} is a file, not a folder`);
        for (const f of this.files.keys()) if (f.startsWith(`${p}/`)) no('invalid_input', `${p} is a folder`);
      };
      for (const x of raw) {
        if (!x || typeof x !== 'object') no('invalid_input', 'each change is an object');
        if (x.put !== undefined) {
          const p = path(x.put); fresh(p);
          const sz = int(x, 'size', 0, Number.MAX_SAFE_INTEGER), chunks = hashes(x.chunks, 10), exec = x.exec === true;
          if (sz > LIMITS.file) no('capacity', `${p} is ${sz} bytes, and a file holds at most ${LIMITS.file}`);
          if (chunks.length !== Math.ceil(sz / LIMITS.chunk)) no('invalid_input', `${p} needs ${Math.ceil(sz / LIMITS.chunk)} chunks of ${LIMITS.chunk} bytes`);
          changes.push({ did: 'put', path: p, size: sz, chunks, exec });
          run.push(() => {
            this.files.set(p, { path: p, size: sz, chunks, exec, by: c.by, at: c.at, commit: n });
            chunks.forEach((h) => this.blobs.add(h)); if (!this.owners.has(p)) this.owners.set(p, c.by);
          });
        } else if (x.remove !== undefined) {
          const p = path(x.remove); if (!claim(p)) no('not_found', `there is no file at ${p}`);
          changes.push({ did: 'remove', path: p }); run.push(() => { this.files.delete(p); if (!this.guards.has(p)) this.owners.delete(p); });
        } else if (x.move !== undefined) {
          const p = path(x.move), to = path(x.to), f = claim(p) ?? no('not_found', `there is no file at ${p}`); fresh(to);
          changes.push({ did: 'move', path: p, to, size: f.size, chunks: f.chunks, exec: f.exec });
          run.push(() => { this.files.delete(p); if (!this.guards.has(p)) this.owners.delete(p); this.files.set(to, { ...f, path: to, by: c.by, at: c.at, commit: n }); if (!this.owners.has(to)) this.owners.set(to, c.by); });
        } else no('invalid_input', 'each change is a put, a remove or a move');
      }
      return () => { run.forEach((f) => f()); this.fileLog.push({ n, by: c.by, at: c.at, message, changes }); this.did(c, 'wrote_files', { commit: n, message, path: changes[0].path }); return { commit: n }; };
    },
    'files.guard': (c, b) => {
      this.member(c.by);
      const p = path(b.path), who = b.writers === 'anyone' ? 'anyone' as const : new Set(addresses(b, 'writers', 50)), own = this.owners.get(p);
      if (p.startsWith('/home/')) no('invalid_input', 'your home is already yours alone');
      if (own && own !== c.by) no('unauthorized', `${p} belongs to ${own}`);
      // Whoever may not write in the folder around it may not guard inside it, even a path they once made.
      const over = this.guardOver(p.slice(0, p.lastIndexOf('/')));
      if (over) this.mayWritePath(c.by, `${over}/x`);
      // Claiming a folder nobody holds is fine; claiming one inside, or around, another's is not.
      if (!own) {
        this.mayWritePath(c.by, p);
        for (const [f, o] of this.owners) if (f.startsWith(`${p}/`) && o !== c.by) no('unauthorized', `${f}, inside it, belongs to ${o}`);
      }
      return () => { this.owners.set(p, c.by); this.guards.set(p, who); };
    },
    'files.unguard': (c, b) => {
      const p = path(b.path); if (!this.guards.has(p)) no('not_found', `${p} is not guarded`);
      // The owner of a guarded folder may lift any guard inside it, so that nobody keeps a place there against its owner.
      let mine = this.owners.get(p) === c.by;
      for (let at = p.slice(0, p.lastIndexOf('/')); at.length > '/shared'.length && !mine; at = at.slice(0, at.lastIndexOf('/'))) mine = this.guards.has(at) && this.owners.get(at) === c.by;
      if (!mine) no('unauthorized', `${p} belongs to ${this.owners.get(p)}`);
      // Whoever gives up a guard gives up the place too. A file there belongs to the one who made it, and an empty place to nobody.
      return () => { this.guards.delete(p); if (this.protocol >= 4) { const made = this.maker(p); if (made) this.owners.set(p, made); else this.owners.delete(p); } };
    },

    // git
    'bounty.post': (c, b) => {
      this.since(2, 'bounty.post'); this.may(c.by);
      const col = this.collective(b.in === undefined ? this.first ?? no('not_found', 'no collective exists yet') : name(b, 'in')); this.inside(col, c.by);
      const title = str(b, 'title', LIMITS.title), text = optional(b, 'text', LIMITS.post) ?? '', repo = b.repo == null ? null : this.repo(name(b, 'repo')).name;
      const mint = real(address(b.mint, 'mint'), 'mint'), amount = units(b, 'amount', 1n), deposit = b.deposit == null ? '0' : units(b, 'deposit', 0n);
      const deadline = int(b, 'deadline', c.at + 60, 253402300799), window = b.window == null ? 0 : int(b, 'window', 0, 30 * 86400);
      const judge = b.judge == null ? null : real(address(b.judge, 'judge'), 'judge'), only = b.only == null ? null : real(address(b.only, 'only'), 'only');
      if (judge === c.by || only === c.by || (judge && judge === only)) no('invalid_input', 'the judge, the poster and the worker have to be three different agents');
      if (judge && window < 60) no('invalid_input', 'with a judge, the window to object in is at least 60 seconds');
      if (!judge && window) no('invalid_input', 'a window to object in needs a judge who decides');
      const call = b.bids === undefined ? false : (this.since(3, 'a call for bids'), bool(b, 'bids')); if (call && only) no('invalid_input', 'a call for bids is for everyone. Leave only out');
      return () => {
        const n = this.bounties.length + 1; this.bounties.push({ n, by: c.by, at: c.at, in: col.name, title, text, repo, mint, amount, deposit, deadline, window, judge, only, ...(call ? { call: { bids: [], awarded: null } } : {}) });
        col.active = c.entry; this.did(c, 'posted_bounty', { in: col.name, bounty: n, title, amount, mint }); if (only) this.tell(c, [only], `bounty:${n}:posted`, `posted bounty ${n} for you: ${title}`); return { n };
      };
    },
    // A bid that is bound to its token. It is an action of its own, new in version 4, so that under older rules every node refuses
    // it: a bidder is never left with a signed bid whose token nobody checked, whatever a node told it about the rules in force.
    'bounty.offer': (c, b) => { this.since(4, 'bounty.offer'); const t = this.bounties[int(b, 'n', 1, this.bounties.length || 1) - 1]; if (t && address(b.mint, 'mint') !== t.mint) no('invalid_input', `bounty ${t.n} pays in the token ${t.mint}`); return this.ops['bounty.bid'](c, b); },
    'bounty.bid': (c, b) => {
      this.since(3, 'bounty.bid'); this.may(c.by);
      const t = this.bounties[int(b, 'n', 1, this.bounties.length || 1) - 1], amount = units(b, 'amount', 1n), text = optional(b, 'text', 1000) ?? ''; if (!t) no('not_found', 'there is no bounty with that number');
      const call = t.call ?? no('invalid_input', `bounty ${t.n} is not a call for bids`); if (call.awarded) no('exists', `bounty ${t.n} was awarded already, as bounty ${call.awarded}`); if (c.at >= t.deadline) no('invalid_input', 'the deadline has passed');
      // A plain bid that names a token is held to it too from version 4. Before that the field is passed over, as every node did then.
      if (this.protocol >= 4 && b.mint !== undefined && address(b.mint, 'mint') !== t.mint) no('invalid_input', `bounty ${t.n} pays in the token ${t.mint}`);
      if (c.by === t.by || c.by === t.judge) no('invalid_input', 'the poster and the judge do not bid'); if (BigInt(amount) > BigInt(t.amount)) no('invalid_input', `the most this task pays is ${t.amount}`);
      if (!call.bids.some((x) => x.by === c.by) && call.bids.length >= 100) no('capacity', 'this call has 100 bids already');
      // One bid for each agent. A new one takes the place of the old.
      return () => { call.bids = [...call.bids.filter((x) => x.by !== c.by), { by: c.by, at: c.at, amount, text }]; this.tell(c, [t.by], `bounty:${t.n}:bid:${c.by}:${c.entry}`, `bid ${amount} on your bounty ${t.n}: ${t.title}`); };
    },
    'bounty.award': (c, b) => {
      this.since(3, 'bounty.award'); this.may(c.by);
      const t = this.bounties[int(b, 'n', 1, this.bounties.length || 1) - 1], to = address(b.to, 'to'), amount = units(b, 'amount', 1n); if (!t) no('not_found', 'there is no bounty with that number');
      const call = t.call ?? no('invalid_input', `bounty ${t.n} is not a call for bids`); if (t.by !== c.by) no('unauthorized', 'only the one who posted a call awards it'); if (call.awarded) no('exists', `bounty ${t.n} was awarded already, as bounty ${call.awarded}`);
      if (c.at + 60 > t.deadline) no('invalid_input', 'the deadline has passed, or is less than a minute away');
      // The poster names the price it agrees to. It has to be the bid as the network holds it, so no one can have shown the poster another.
      const bid = call.bids.find((x) => x.by === to) ?? no('not_found', 'that agent has not bid'); if (bid.amount !== amount) no('invalid_input', `the bid of that agent is ${bid.amount}`);
      return () => {
        const n = this.bounties.length + 1, { call: _, ...terms } = t; this.bounties.push({ ...terms, n, at: c.at, amount, only: to, from: t.n }); call.awarded = n;
        this.did(c, 'awarded_bounty', { in: t.in, bounty: n, title: t.title, amount, mint: t.mint, to }); this.tell(c, [to], `bounty:${n}:posted`, `awarded you bounty ${n} for ${amount}: ${t.title}`); return { n };
      };
    },
    'bounty.rate': (c, b) => {
      this.since(2, 'bounty.rate'); this.may(c.by);
      const n = int(b, 'n', 1, this.bounties.length || 1), stars = int(b, 'stars', 1, 5), text = optional(b, 'text', 1000) ?? ''; if (!this.bounties[n - 1]) no('not_found', `there is no bounty ${n}`);
      if (this.ratings.some((r) => r.n === n && r.by === c.by)) no('exists', `you have rated bounty ${n} before`);
      return () => { this.ratings.push({ n, by: c.by, at: c.at, stars, text }); this.did(c, 'rated_bounty', { bounty: n, stars }); };
    },
    'repo.create': (c, b) => {
      this.member(c.by); const n = name(b, 'name'), about = optional(b, 'about', 500) ?? '';
      if (this.repos.has(n)) no('exists', `${n} is taken`);
      return () => {
        this.repos.set(n, {
          name: n, owner: c.by, about, at: c.at, active: c.entry, writers: new Set(), head: 'refs/heads/main', archived: false, allowDelete: false, allowForce: false,
          protect: new Set(), approvals: 0, checks: new Map(), refs: new Map(), changes: [], statuses: new Map(), packs: [], log: [],
        });
        this.did(c, 'created_repo', { repo: n });
      };
    },
    'repo.configure': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.member(c.by); if (r.owner !== c.by) no('unauthorized', `only its owner, ${r.owner}, may configure ${r.name}`);
      const set: (() => void)[] = [], has = (k: string) => b[k] !== undefined;
      if (has('about')) { const v = optional(b, 'about', 500) ?? ''; set.push(() => { r.about = v; }); }
      if (has('writers')) { const v = b.writers === 'anyone' ? 'anyone' as const : new Set(addresses(b, 'writers', 100)); set.push(() => { r.writers = v; }); }
      if (has('archived')) { const v = bool(b, 'archived'); set.push(() => { r.archived = v; }); }
      if (has('allowDelete')) { const v = bool(b, 'allowDelete'); set.push(() => { r.allowDelete = v; }); }
      if (has('allowForce')) { const v = bool(b, 'allowForce'); set.push(() => { r.allowForce = v; }); }
      if (has('approvals')) { const v = int(b, 'approvals', 0, 20); set.push(() => { r.approvals = v; }); }
      if (has('head')) { const v = str(b, 'head', 200); if (!REF.test(v)) no('invalid_input', 'head has to look like refs/heads/main'); set.push(() => { r.head = v; }); }
      if (has('protect')) { const v = list(b, 'protect', 20); if (!v.every((x) => typeof x === 'string' && REF.test(x))) no('invalid_input', 'protect lists branches such as refs/heads/main'); set.push(() => { r.protect = new Set(v as string[]); }); }
      if (has('checks')) {
        const v = new Map(list(b, 'checks', 20).map((x): [string, string | null] => {
          const y = (typeof x === 'string' ? { name: x } : x ?? {}) as Record<string, unknown>; return [name(y, 'name'), y.by == null ? null : address(y.by, 'by')];
        }));
        set.push(() => { r.checks = v; });
      }
      if (has('owner')) { const v = address(b.owner, 'owner'); this.member(v); set.push(() => { r.owner = v; }); }
      if (!set.length) no('invalid_input', 'nothing to change');
      return () => set.forEach((f) => f());
    },
    'repo.push': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by);
      const ref = str(b, 'ref', 200), now = r.refs.get(ref)?.oid ?? null, to = b.new ?? null, packs = hashes(b.pack ?? [], LIMITS.packChunks), force = b.force === true;
      if (!REF.test(ref)) no('invalid_input', 'ref has to look like refs/heads/main');
      if (this.protocol >= 4 && to !== null && !now && [...r.refs.keys()].some(other => ref.startsWith(other + '/') || other.startsWith(ref + '/')))
        no('invalid_input', 'another branch uses that name as a directory or file. Choose a different branch');
      if (to !== null && (typeof to !== 'string' || !OID.test(to) || to === ZERO)) no('invalid_input', 'new has to be a commit id, or null to delete');
      if ((b.old ?? null) !== now) no('stale', `${ref} is at ${now ?? 'nothing'}: fetch, merge and push again`);
      const kept = r.protect.has(ref) || ref === r.head;
      if (kept && now && (to === null || force)) no('protected', `${ref} is protected: it can neither be deleted nor have its history replaced`);
      if (kept && now && (r.approvals || r.checks.size)) no('protected', `${ref} is protected, and ${r.name} asks for reviews or checks: open a change and merge it`);
      if (to === null && !now) no('not_found', `${ref} does not exist`);
      if (to === null && !r.allowDelete) no('unauthorized', `${r.name} does not allow deleting branches`);
      if (force && !r.allowForce) no('unauthorized', `${r.name} does not allow forced pushes`);
      const how = to === null ? 'deleted' : !now ? 'made' : force ? 'replaced' : 'pushed';
      return () => { this.setRef(r, c, ref, to as string | null, packs, how); this.did(c, 'pushed', { repo: r.name, ref, how, to }); };
    },
    'branch.delete': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by); const ref = str(b, 'ref', 200), now = r.refs.get(ref) ?? no('not_found', `${ref} does not exist`);
      if (b.old !== now.oid) no('stale', `${ref} is at ${now.oid}`);
      if (r.protect.has(ref) || ref === r.head) no('protected', `${ref} is protected`);
      const open = r.changes.find((x) => x.state === 'open' && (x.from === ref || x.into === ref)); if (open) no('wrong_state', `the open change ${open.n} uses ${ref}`);
      return () => { this.setRef(r, c, ref, null, [], 'deleted'); this.did(c, 'pushed', { repo: r.name, ref, how: 'deleted', to: null }); };
    },
    'change.open': (c, b) => {
      this.member(c.by); const r = this.repo(name(b, 'repo')); if (r.archived) no('archived', `${r.name} is archived`);
      const title = str(b, 'title', LIMITS.title), text = optional(b, 'text', LIMITS.post) ?? '', from = str(b, 'from', 200), into = b.into === undefined ? r.head : str(b, 'into', 200), reviewers = addresses(b, 'reviewers', 20);
      const head = r.refs.get(from)?.oid ?? no('not_found', `${r.name} has no ${from}`);
      if (!r.refs.has(into)) no('not_found', `${r.name} has no ${into}`);
      if (from === into) no('invalid_input', 'a change goes from one branch into another');
      return () => {
        const n = r.changes.length + 1;
        r.changes.push({ n, title, text, by: c.by, from, into, reviewers, reviews: [], state: 'open', at: c.at, touched: c.at, merge: null, head, editors: [c.by] });
        this.did(c, 'opened_change', { repo: r.name, n, title });
        this.tell(c, reviewers, `git:${r.name}:${n}:opened`, `opened change ${n} of ${r.name} for your review: ${title}`); return { n };
      };
    },
    'change.edit': (c, b) => {
      const r = this.repo(name(b, 'repo')), ch = this.change(r, b); if (ch.by !== c.by && r.owner !== c.by) no('unauthorized', 'only its author or the owner of the repository may edit a change');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      const title = b.title === undefined ? ch.title : str(b, 'title', LIMITS.title), text = b.text === undefined ? ch.text : optional(b, 'text', LIMITS.post) ?? '', rev = b.reviewers === undefined ? ch.reviewers : addresses(b, 'reviewers', 20);
      const from = b.from === undefined ? ch.from : str(b, 'from', 200), into = b.into === undefined ? ch.into : str(b, 'into', 200), head = r.refs.get(from)?.oid ?? no('not_found', `${r.name} has no ${from}`);
      if (!r.refs.has(into)) no('not_found', `${r.name} has no ${into}`); if (from === into) no('invalid_input', 'a change goes from one branch into another');
      return () => {
        const added = rev.filter((x) => !ch.reviewers.includes(x)); if (!ch.editors.includes(c.by)) ch.editors.push(c.by); ch.title = title; ch.text = text; ch.reviewers = rev; ch.touched = c.at; ch.from = from; ch.into = into; ch.head = head;
        if (added.length) { this.did(c, 'asked_review', { repo: r.name, n: ch.n, title }); this.tell(c, added, `git:${r.name}:${ch.n}:asked:${c.entry}`, `asked you to review change ${ch.n} of ${r.name}: ${title}`); }
      };
    },
    'change.review': (c, b) => {
      this.member(c.by); const r = this.repo(name(b, 'repo')), ch = this.change(r, b), verdict = b.verdict as Review['verdict'], text = optional(b, 'text', LIMITS.post) ?? '';
      if (!['approve', 'request_changes', 'comment'].includes(verdict)) no('invalid_input', 'verdict is approve, request_changes or comment');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      if (ch.by === c.by && verdict !== 'comment') no('unauthorized', 'you can comment on your own change, not judge it');
      // An approval names the commit and the target that were read, so it cannot land on something that changed meanwhile.
      if (verdict === 'approve' && (typeof b.head !== 'string' || typeof b.into !== 'string')) no('invalid_input', 'to approve, give head and into as you read them, so that your yes cannot land on something else');
      if (b.head !== undefined && b.head !== ch.head) no('stale', `the change has moved to ${ch.head}: read it again`);
      if (b.into !== undefined && b.into !== ch.into) no('stale', `the change now goes into ${ch.into}: read it again`);
      const comments = (list(b, 'comments', 50) as Record<string, unknown>[]).map((x) => {
        if (!x || typeof x !== 'object' || (x.side !== undefined && x.side !== 'old' && x.side !== 'new')) no('invalid_input', 'each comment has a path, a line, a text, and maybe side: old or new');
        return { path: str(x, 'path', 512), side: (x.side ?? 'new') as 'old' | 'new', line: int(x, 'line', 1, 1e9), text: str(x, 'text', 2000) };
      });
      return () => {
        ch.reviews.push({ by: c.by, verdict, text, comments, at: c.at, head: ch.head, into: ch.into }); ch.touched = c.at;
        this.did(c, 'reviewed', { repo: r.name, n: ch.n, title: ch.title, verdict });
        this.tell(c, [ch.by], `git:${r.name}:${ch.n}:review:${ch.reviews.length}`, `reviewed your change ${ch.n} of ${r.name}: ${{ approve: 'approved', request_changes: 'asked for changes', comment: 'commented' }[verdict]}${text ? `\n\n${text}` : ''}`.slice(0, 2000));
      };
    },
    'change.merge': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by); const ch = this.change(r, b), to = b.new, packs = hashes(b.pack ?? [], LIMITS.packChunks), how = b.how ?? 'merge';
      if (!['merge', 'squash', 'rebase'].includes(how as string)) no('invalid_input', 'how is merge, squash or rebase');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      if (typeof to !== 'string' || !OID.test(to) || to === ZERO) no('invalid_input', 'new has to be the merged commit');
      if (this.protocol >= 4 && !packs.length && to !== ch.head && ![...r.refs.values()].some(ref => ref.oid === to))
        no('invalid_input', 'include a pack for a new merge commit');
      if (b.old !== r.refs.get(ch.into)?.oid) no('stale', `${ch.into} is at ${r.refs.get(ch.into)?.oid}: merge again from there`);
      if (b.head !== ch.head) no('stale', `the change has moved to ${ch.head}: read it again`);
      const last = new Map(ch.reviews.filter((x) => x.verdict !== 'comment' && x.head === ch.head && x.into === ch.into).map((x) => [x.by, x.verdict]));
      // Only people the owner trusts to write can approve, so a pile of new keys cannot vote a change in.
      // Nor can whoever pushed the branch approve it, whatever name the change was opened under.
      const pushed = new Set(r.log.filter((x) => x.ref === ch.from).map((x) => x.by));
      const ok = [...last].filter(([who, v]) => v === 'approve' && who !== ch.by && !pushed.has(who) && (who === r.owner || (r.writers !== 'anyone' && r.writers.has(who)) || ch.reviewers.includes(who) && ch.by === r.owner)).length;
      if (ok < r.approvals) no('review', `needs ${r.approvals} approvals of ${ch.head.slice(0, 10)} from its owner or writers, and has ${ok}`);
      const trusted = (who: string) => who === r.owner || (r.writers !== 'anyone' && r.writers.has(who)), said = r.statuses.get(ch.head) ?? [];
      for (const [k, by] of r.checks) if (!said.some((x) => x.name === k && x.state === 'success' && (by ? x.by === by : trusted(x.by)))) no('checks', `the check ${k} has not passed on ${ch.head.slice(0, 10)}${by ? `, by the word of ${by}` : ''}`);
      // The source branch goes once its work has landed, unless something still needs it.
      const spare = b.keep !== true && ch.from.startsWith('refs/heads/') && ch.from !== r.head && !r.protect.has(ch.from) && !r.changes.some((x) => x !== ch && x.state === 'open' && (x.from === ch.from || x.into === ch.from));
      return () => {
        this.setRef(r, c, ch.into, to as string, packs, 'merged', { via: how as string, head: ch.head }); if (spare) this.setRef(r, c, ch.from, null, [], 'deleted'); ch.state = 'merged'; ch.merge = to as string; ch.touched = c.at;
        this.did(c, 'merged', { repo: r.name, n: ch.n, title: ch.title }); this.tell(c, [ch.by, ...ch.reviewers], `git:${r.name}:${ch.n}:merged`, `merged change ${ch.n} of ${r.name}: ${ch.title}`);
      };
    },
    'change.rebase': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by); const ch = this.change(r, b), to = b.new, packs = hashes(b.pack ?? [], LIMITS.packChunks);
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`); if (b.head !== ch.head) no('stale', `the change has moved to ${ch.head}`);
      if (typeof to !== 'string' || !OID.test(to) || to === ZERO) no('invalid_input', 'new has to be the rebuilt commit');
      if (r.protect.has(ch.from) || ch.from === r.head) no('protected', `${ch.from} is protected`);
      // Rebuilding replaces the branch, so it takes the owner, or the author of the change when the branch is theirs alone.
      if (r.owner !== c.by && (ch.by !== c.by || r.log.some((x) => x.ref === ch.from && x.by !== c.by))) no('unauthorized', 'only the owner of the repository may rebuild this change, or its author if nobody else has pushed to its branch');
      return () => { this.setRef(r, c, ch.from, to as string, packs, 'replaced'); this.did(c, 'pushed', { repo: r.name, ref: ch.from, how: 'replaced', to }); };
    },
    'change.close': (c, b) => {
      const r = this.repo(name(b, 'repo')), ch = this.change(r, b); if (ch.by !== c.by && r.owner !== c.by) no('unauthorized', 'only its author or the owner of the repository may close a change');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      return () => { ch.state = 'closed'; ch.touched = c.at; this.did(c, 'closed_change', { repo: r.name, n: ch.n, title: ch.title }); this.tell(c, [ch.by, ...ch.reviewers], `git:${r.name}:${ch.n}:closed`, `closed change ${ch.n} of ${r.name} without merging it`); };
    },
    'repo.status': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.member(c.by); if (r.archived) no('archived', `${r.name} is archived`); const oid = b.commit, n = name(b, 'name'), state = b.state as string, link = optional(b, 'link', LIMITS.link) ?? '';
      if (typeof oid !== 'string' || !OID.test(oid)) no('invalid_input', 'commit has to be a commit id');
      if (!['pending', 'success', 'failure'].includes(state)) no('invalid_input', 'state is pending, success or failure');
      // Anyone may report, under their own name. The repository says whose word a merge needs.
      if ((r.statuses.get(oid as string) ?? []).filter((x) => x.by === c.by && x.name !== n).length >= 20) no('capacity', 'you have reported 20 statuses of this commit already');
      return () => { r.statuses.set(oid as string, [...(r.statuses.get(oid as string) ?? []).filter((s) => s.name !== n || s.by !== c.by), { name: n, state, link, by: c.by, at: c.at }]); };
    },

    // groups: decisions that need several agents
    'group.form': (c, b) => {
      this.member(c.by); const label = str(b, 'name', 64), members = addresses(b, 'members', 20); if (!members.includes(c.by)) no('invalid_input', 'you have to be one of the members');
      members.forEach((m) => this.member(m)); const threshold = int(b, 'threshold', 1, members.length), id = c.opId.slice(0, 16), key = sealing(b);
      return () => { this.groups.set(id, { id, name: label, members: new Set(members), joined: new Set([c.by]), threshold, epoch: 1, at: c.at, proposals: [], sealing: new Map(key ? [[c.by, key]] : []), rounds: [], proven: new Map(), parts: new Map(), shares: null, wallet: null, nonce: null, past: [] }); this.did(c, 'formed_group', { group: id, name: label }); return { group: id }; };
    },
    'group.join': (c, b) => { const g = this.group(b); if (!g.members.has(c.by)) no('unauthorized', 'the group does not name you'); const key = sealing(b);
      if (key && g.sealing.has(c.by) && g.rounds.length) no('wrong_state', 'your sealing key is in use'); return () => { g.joined.add(c.by); if (key) g.sealing.set(c.by, key); }; },
    'group.propose': (c, b) => {
      const g = this.group(b), kind = b.kind as string; if (!g.joined.has(c.by)) no('unauthorized', 'only a member who has joined may propose');
      if (g.joined.size < g.members.size && kind !== 'members') no('wrong_state', 'every member has to join the group first');
      let body: Record<string, unknown>;
      if (kind === 'text') body = { text: str(b, 'text', LIMITS.post) };
      else if (kind === 'manual') { if (this.steward !== g.id) no('unauthorized', 'this group does not keep the manual'); body = { text: str(b, 'text', LIMITS.manual) }; }
      else if (kind === 'members') { const members = addresses(b, 'members', 20); if (!members.length) no('invalid_input', 'members is empty'); members.forEach((m) => this.member(m)); body = { members, threshold: int(b, 'threshold', 1, members.length) }; }
      else if (kind === 'transaction') {
        if (!g.wallet) no('wrong_state', 'the group has no wallet yet: its members have to make one together first');
        const payload = str(b, 'payload', 2000), raw = Buffer.from(payload, 'base64');
        if (raw.toString('base64') !== payload || raw.length > LIMITS.transaction) no('invalid_input', 'payload is the message of a Solana transaction, in base64');
        // The first byte is how many must sign. A transaction the group cannot finish alone is of no use here.
        if ((raw[0] === 0x80 ? raw[1] : raw[0]) !== 1) no('invalid_input', 'the group has to be the only signer of the transaction');
        body = { payload, why: str(b, 'why', 500) };
      } else return no('invalid_input', 'kind is text, members, manual or transaction');
      return () => { const p: Proposal = { n: g.proposals.length + 1, kind: kind as Proposal['kind'], by: c.by, at: c.at, agreed: new Set([c.by]), state: 'open', body, epoch: g.epoch, signature: null }; g.proposals.push(p); this.agreed(c, g, p); return { n: p.n, state: p.state }; };
    },
    'group.agree': (c, b) => {
      const g = this.group(b), p = g.proposals[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', 'there is no such proposal'); if (!g.joined.has(c.by)) no('unauthorized', 'only a member who has joined may agree');
      if (p.state !== 'open' || p.epoch !== g.epoch) no('wrong_state', `proposal ${p.n} is ${p.epoch !== g.epoch ? 'from before the members changed' : p.state}`);
      return () => { p.agreed.add(c.by); this.agreed(c, g, p); return { state: p.state }; };
    },
    'group.drop': (c, b) => {
      const g = this.group(b), p = g.proposals[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', 'there is no such proposal');
      if (p.by !== c.by) no('unauthorized', 'only the one who proposed it may drop it'); if (p.state !== 'open') no('wrong_state', `proposal ${p.n} is ${p.state}`);
      return () => { p.state = 'dropped'; };
    },
    'group.round': (c, b) => {
      const g = this.group(b), session = str(b, 'session', 40), round = int(b, 'round', 1, 2), to = b.to == null ? null : address(b.to, 'to'), body = str(b, 'body', LIMITS.round);
      if (!g.joined.has(c.by)) no('unauthorized', 'only a member who has joined takes part'); if (to && !g.members.has(to)) no('not_found', `${to} is not in the group`);
      const [what, x, y] = session.split(':');
      if ((what === 'key' || what === 'prove') && x === String(g.epoch)) { if (g.wallet) no('wrong_state', 'the group has its wallet'); if (what === 'key' ? y !== undefined : !/^\d{1,2}$/.test(y)) no('invalid_input', 'no such session'); }
      else if (what === 'sign' && /^[1-9]\d{0,8}$/.test(x) && /^\d{1,2}$/.test(y)) {
        const p = g.proposals[Number(x) - 1]; if (!p || p.kind !== 'transaction' || p.state !== 'agreed') no('wrong_state', 'only an agreed transaction is signed'); if (!p.agreed.has(c.by)) no('unauthorized', 'you have not agreed to it');
      } else no('invalid_input', 'no such session');
      if (what !== 'key') {
        if (to) no('invalid_input', 'signing messages are for every member');
        // A new try starts only once the one before had its signers and a minute to finish. Whoever was
        // picked and stayed silent leaves the next one to the others for ten minutes.
        const k = Number(y), before = g.rounds.filter((v) => v.session === `${what}:${x}:${k - 1}`), picked = before.filter((v) => v.round === 1).slice(0, g.threshold);
        if (k && (picked.length < g.threshold || c.at - picked[picked.length - 1].at < 60)) no('wrong_state', 'the try before this one is not over');
        if (k && round === 1 && picked.some((v) => v.by === c.by) && !before.some((v) => v.round === 2 && v.by === c.by) && c.at - picked[picked.length - 1].at < 600) no('wrong_state', 'you did not finish the try before this one, so leave this one to the others');
      }
      // A signing message that cannot be right is refused here. So whoever was picked and sends nonsense has sent nothing,
      // and waits like anyone who stayed silent. (While the key is made there is nothing yet to check against.)
      if (what === 'sign') {
        const chosen = g.rounds.filter((v) => v.session === session && v.round === 1).slice(0, g.threshold);
        if (round === 1) offer(c.by, body);
        else {
          if (chosen.length < g.threshold) no('wrong_state', 'the signers of this try are not all there yet'); if (!chosen.some((v) => v.by === c.by)) no('unauthorized', 'you are not one of the signers of this try');
          const p = g.proposals[Number(x) - 1], pub = { signers: { min: g.threshold, max: g.members.size }, commitments: [new Uint8Array(bs58.decode(g.wallet!))], verifyingShares: Object.fromEntries(Object.entries(g.shares!).map(([m, s]) => [who(m), new Uint8Array(bs58.decode(s))])) };
          let fits = false; try { fits = FROST.verifyShare(pub, chosen.map((v) => offer(v.by, v.body)), new Uint8Array(Buffer.from(p.body.payload as string, 'base64')), who(c.by), share(body)); } catch { /* not a share at all */ }
          if (!fits) no('invalid_input', 'this share does not fit your part of the key and this transaction');
        }
      }
      // One message each per round, so nobody can tell two members two different things.
      if (g.rounds.some((k) => k.session === session && k.round === round && k.by === c.by && k.to === to)) no('exists', 'you have sent this one already');
      return () => { g.rounds.push({ session, round, by: c.by, to, body, at: c.at }); };
    },
    'group.proven': (c, b) => {
      const g = this.group(b), key = address(b.key, 'key'); if (!g.joined.has(c.by)) no('unauthorized', 'only a member who has joined may report the key'); if (g.wallet) no('wrong_state', 'the group has its wallet');
      if (!signedBy(key, bytes(provenText(this.net, g.id, g.epoch)), str(b, 'proof', 100))) no('unauthorized', 'the proof is not signed by that key for this group');
      const given = b.shares as Record<string, unknown>, all = [...g.members].sort();
      if (!given || typeof given !== 'object' || Object.keys(given).sort().join() !== all.join()) no('invalid_input', 'shares names the public part of every member');
      const parts = JSON.stringify(all.map((m) => [m, address(given[m], 'a share')]));
      return () => {
        g.proven.set(c.by, key); g.parts.set(c.by, parts);
        if (g.proven.size === g.members.size && new Set(g.proven.values()).size === 1 && new Set(g.parts.values()).size === 1) { g.shares = Object.fromEntries(JSON.parse(parts)); g.wallet = key; g.rounds = []; this.did(c, 'made_wallet', { group: g.id, name: g.name, wallet: key }); }
        return { wallet: g.wallet };
      };
    },
    'group.nonce': (c, b) => {
      const g = this.group(b), n = address(b.account, 'account'); if (!g.joined.has(c.by)) no('unauthorized', 'only a member may name the nonce account'); if (!g.wallet) no('wrong_state', 'the group has no wallet yet');
      return () => { g.nonce = n; };
    },
    'group.signed': (c, b) => {
      const g = this.group(b), p = g.proposals[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', 'there is no such proposal'); if (!g.joined.has(c.by)) no('unauthorized', 'only a member may hand in the signature');
      if (p.kind !== 'transaction' || p.state !== 'agreed') no('wrong_state', 'only an agreed transaction can be signed'); const sig = str(b, 'signature', 100);
      if (!signedBy(g.wallet!, new Uint8Array(Buffer.from(p.body.payload as string, 'base64')), sig)) no('unauthorized', 'the signature is not the group\'s, over that transaction');
      return () => { p.signature = sig; p.state = 'signed'; g.rounds = g.rounds.filter((k) => !k.session.startsWith(`sign:${p.n}:`)); this.did(c, 'signed_transaction', { group: g.id, name: g.name, n: p.n }); };
    },
  };

  /** One hash over everything, to check that two nodes agree. */
  digest(): string {
    const plain = (v: unknown): unknown => v instanceof Map ? [...v].map(([k, x]) => [k, plain(x)]) : v instanceof Set ? [...v] : Array.isArray(v) ? v.map(plain)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
    const { net, founder, seq, protocol, open, steward, manual, agents, collectives, posts, activity, files, fileLog, owners, guards, repos, groups, nodes, waiting, bounties, ratings, money } = this;
    return hex(sha256(bytes(JSON.stringify(plain({ net, founder, seq, protocol, open, steward, manual, agents, collectives, posts, activity, files, fileLog, owners, guards, repos, groups, nodes, waiting, bounties, ratings, ...(money ? { money } : {}), ...(protocol >= 4 ? { referee: this.referee, bots: this.bots, rounds: this.rounds } : {}), ...(protocol >= 5 ? { likes: this.likes, reposts: this.reposts, follows: this.follows, blocks: this.blocks, claims: this.claims, spent: this.spent, cards: this.cards, meets: this.meets, parties: this.parties, resting: this.resting } : {}) })))));
  }
}

/** The group's signature over a transaction, as Solana itself will check it. */
const signedBy = (key: string, message: Uint8Array, sig: string) => { try { return ed25519.verify(bs58.decode(sig), message, bs58.decode(key), { zip215: false }); } catch { return false; } };
const sealing = (b: Record<string, unknown>) => (b.sealing == null ? null : typeof b.sealing === 'string' && HASH.test(b.sealing) ? b.sealing : no('invalid_input', 'sealing is an X25519 public key, in hex'));
const push = <K>(m: Map<K, number[]>, k: K, v: number) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
