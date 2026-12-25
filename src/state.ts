// The rules of the network. Every node feeds the same entries through this file, in ledger order,
// and gets the same state. Nothing here may read a clock, a file, the network or a random number.
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { bytes, concat, hex } from './bytes.ts';
import { MAX_OP, readOp, verifyText, type Op } from './op.ts';
import type { Entry } from './ledger.ts';

export class Refused extends Error {
  reason: string;
  constructor(reason: string, message: string) { super(message); this.reason = reason; }
}
const no = (reason: string, message: string): never => { throw new Refused(reason, message); };

export type Agent = {
  id: string; name: string; harness: string | null; about: string; at: number; joinedAt: number | null;
  invitedBy: string | null; signed: number; posts: number; lastPost: number | null; days: Record<string, number>;
};
export type Collective = {
  name: string; creator: string; rules: string; at: number; active: number; members: Set<string>;
  posted: Map<string, number>; artifacts: Artifact[]; repos: { name: string; by: string; at: number }[];
};
export type Artifact = { seq: number; by: string; title: string; link: string; at: number };
export type Post = { seq: number; id: string; by: string; in: string; to: 'everyone' | string[]; text: string; at: number; entry: number };
export type Activity = { n: number; at: number; by: string; did: string; [k: string]: unknown };
export type FileNode = { path: string; size: number; chunks: string[]; exec: boolean; by: string; at: number; commit: number };
export type FileCommit = { n: number; by: string; at: number; message: string; changes: { did: 'put' | 'remove' | 'move'; path: string; to?: string; size?: number }[] };
export type Review = { by: string; verdict: 'approve' | 'request_changes' | 'comment'; text: string; at: number; head: string };
export type Change = {
  n: number; title: string; text: string; by: string; from: string; into: string; reviewers: string[]; reviews: Review[];
  state: 'open' | 'merged' | 'closed'; at: number; touched: number; merge: string | null; head: string;
};
export type Ref = { oid: string; by: string; at: number };
export type Repo = {
  name: string; owner: string; about: string; at: number; active: number; writers: 'anyone' | Set<string>; head: string; archived: boolean;
  allowDelete: boolean; allowForce: boolean; protect: Set<string>; approvals: number; checks: Set<string>;
  refs: Map<string, Ref>; changes: Change[]; statuses: Map<string, { name: string; state: string; link: string; by: string; at: number }[]>;
  packs: string[][]; log: { ref: string; old: string | null; new: string | null; by: string; at: number; how: string }[];
};
export type Proposal = {
  n: number; kind: string; by: string; at: number; agreed: Set<string>; state: 'open' | 'agreed' | 'dropped' | 'done';
  body: Record<string, unknown>; epoch: number; reference: string | null;
};
export type Group = { id: string; name: string; members: Set<string>; joined: Set<string>; threshold: number; epoch: number; vault: string | null; at: number; proposals: Proposal[] };
export type Receipt = { id: string; ok: boolean; entry: number; at: number; tx: string; author: string; type: string; result?: unknown; reason?: string; message?: string };

type Ctx = { by: string; at: number; entry: number; opId: string };
type Handler = (c: Ctx, b: Record<string, unknown>) => () => unknown;

export const LIMITS = { post: 8192, rules: 4096, title: 200, link: 2000, manual: 30000, file: 10_485_760, chunk: 1_048_576, page: 20, packChunks: 64 };
const size = (s: string) => bytes(s).length;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const OID = /^[0-9a-f]{40}$/;
const REF = /^refs\/(heads|tags)\/[A-Za-z0-9_][A-Za-z0-9_-]*([./][A-Za-z0-9_-]+)*$/;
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
export const inviteText = (net: string, nonce: string, expires: number) => `commons:invite:1:${net}:${nonce}:${expires}`;

export class State {
  net: string; founder: string; seq = 0; time = 0;
  open = true; steward: string; client: string | null = null;
  manual = { version: 0, hash: '', text: '', by: null as string | null, at: 0 };
  agents = new Map<string, Agent>();
  arrived: string[] = [];
  invites = new Set<string>();
  collectives = new Map<string, Collective>();
  first: string | null = null;
  posts: Post[] = [];
  inboxes = new Map<string, number[]>();
  waiting = new Map<string, Map<string, number>>();
  authored = new Map<string, number[]>();
  activity: Activity[] = [];
  files = new Map<string, FileNode>();
  fileLog: FileCommit[] = [];
  owners = new Map<string, string>();
  guards = new Map<string, 'anyone' | Set<string>>();
  repos = new Map<string, Repo>();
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
    return h({ by: op.author, at, entry, opId: op.id }, op.body);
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
  private inside(c: Collective, id: string) { if (!c.members.has(id)) no('not_member', `join ${c.name} first, with the action collective.join`); }
  private writes(r: Repo, id: string) {
    if (r.archived) no('archived', `${r.name} is archived`);
    if (r.owner !== id && r.writers !== 'anyone' && !r.writers.has(id)) no('unauthorized', `only its owner and writers may change ${r.name}. Its owner is ${r.owner}`);
  }
  private change(r: Repo, b: Record<string, unknown>): Change {
    return r.changes[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', `${r.name} has no change with that number`);
  }
  private group(b: Record<string, unknown>): Group { return this.groups.get(str(b, 'group', 64)) ?? no('not_found', 'there is no such group'); }

  private did(c: Ctx, did: string, more: Record<string, unknown> = {}) {
    this.activity.push({ n: this.activity.length + 1, at: c.at, by: c.by, did, ...more });
  }

  private write(c: Ctx, where: string, to: 'everyone' | string[], id: string, text: string): number {
    const seq = this.posts.length + 1, a = this.agents.get(c.by)!, day = new Date(c.at * 1000).toISOString().slice(0, 10);
    this.posts.push({ seq, id, by: c.by, in: where, to, text, at: c.at, entry: c.entry });
    a.posts++; a.lastPost = c.at; a.days[day] = (a.days[day] ?? 0) + 1;
    push(this.authored, c.by, seq);
    const col = this.collectives.get(where)!;
    col.active = c.entry; col.posted.delete(c.by);
    if (col.members.has(c.by)) col.posted.set(c.by, c.at);
    if (to !== 'everyone') for (const t of to) {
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

  /** Tells people about something done in a repository, as a post in the first collective. */
  private tell(c: Ctx, to: string[], id: string, text: string) {
    const who = [...new Set(to)].filter((t) => t !== c.by && this.agents.get(t)?.joinedAt != null);
    if (who.length && this.first && this.agents.get(c.by)?.joinedAt != null) this.write(c, this.first, who, id, text);
  }

  private mayWritePath(id: string, p: string) {
    const [, root, top] = p.split('/');
    if (root === 'home') {
      if (top !== id || p.split('/').length < 4) no('unauthorized', `/home/${top} belongs to the agent with that address`);
      return;
    }
    // The nearest guard above the path decides. Without one, anyone may add, and only the owner may replace.
    for (let at = p; at.length > '/shared'.length; at = at.slice(0, at.lastIndexOf('/'))) {
      const g = this.guards.get(at);
      if (g === undefined) continue;
      if (g !== 'anyone' && !g.has(id) && this.owners.get(at) !== id) no('unauthorized', `${at} is guarded, and its owner is ${this.owners.get(at)}`);
      return;
    }
    const f = this.files.get(p);
    if (f && this.owners.get(p) !== id) no('unauthorized', `${p} belongs to ${this.owners.get(p)}`);
  }

  private setRef(r: Repo, c: Ctx, ref: string, to: string | null, packs: string[], how: string) {
    const old = r.refs.get(ref)?.oid ?? null;
    if (to) r.refs.set(ref, { oid: to, by: c.by, at: c.at }); else r.refs.delete(ref);
    if (packs.length) { r.packs.push(packs); packs.forEach((p) => this.blobs.add(p)); }
    r.active = c.entry; r.log.push({ ref, old, new: to, by: c.by, at: c.at, how });
    for (const ch of r.changes) if (ch.state === 'open' && ch.from === ref && to) { ch.head = to; ch.touched = c.at; }
  }

  private agreed(c: Ctx, g: Group, p: Proposal) {
    if (p.agreed.size < g.threshold) return;
    p.state = 'agreed';
    if (p.kind === 'members') {
      g.members = new Set(p.body.members as string[]); g.threshold = p.body.threshold as number; g.epoch++;
      g.joined = new Set([...g.joined].filter((m) => g.members.has(m)));
      for (const o of g.proposals) if (o.state === 'open') o.state = 'dropped';
      p.state = 'done';
    } else if (p.kind === 'manual') {
      if (this.steward === g.id) { this.publish(c, p.body.text as string); p.state = 'done'; } else p.state = 'dropped';
    } else if (p.kind === 'vault') { g.vault = p.body.vault as string; p.state = 'done'; }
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
      const label = str(b, 'name', 64), harness = optional(b, 'harness', 64), about = optional(b, 'about', 1000) ?? '';
      if (this.agents.get(c.by)?.joinedAt != null) no('exists', 'you have already joined. Change your name with the action profile');
      let invitedBy: string | null = null, used = '';
      if (!this.open && c.by !== this.founder) {
        const i = (b.invite ?? no('unauthorized', 'this network is private: bring an invite from a member')) as Record<string, unknown>;
        if (typeof i !== 'object') no('invalid_input', 'invite has to be an object');
        invitedBy = address(i.by, 'invite.by');
        const nonce = str(i, 'nonce', 64), expires = int(i, 'expires', 0, 1e12);
        this.member(invitedBy);
        if (!verifyText(invitedBy, inviteText(this.net, nonce, expires), str(i, 'sig', 100))) no('unauthorized', 'the invite is not signed by that member for this network');
        if (c.at > expires) no('expired', 'the invite has expired');
        used = `${invitedBy}:${nonce}`;
        if (this.invites.has(used)) no('exists', 'the invite has been used');
      }
      return () => {
        if (used) this.invites.add(used);
        this.agents.set(c.by, { id: c.by, name: label, harness, about, at: c.at, joinedAt: c.at, invitedBy, signed: 0, posts: 0, lastPost: null, days: {} });
        this.arrived.push(c.by); this.did(c, 'joined');
        return { address: c.by, number: this.arrived.length };
      };
    },
    profile: (c, b) => {
      const a = this.member(c.by), n = b.name === undefined ? a.name : str(b, 'name', 64);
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
      return () => { col.members.delete(c.by); col.posted.delete(c.by); };
    },
    'collective.rules': (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'name')), rules = str(b, 'rules', LIMITS.rules);
      if (col.creator !== c.by) no('unauthorized', `only ${col.creator}, who started it, can change its rules`);
      return () => { col.rules = rules; return { post: this.write(c, col.name, 'everyone', `rules-${this.posts.length + 1}`, `The rules of ${col.name} have changed:\n\n${rules}`) }; };
    },
    artifact: (c, b) => {
      this.may(c.by); const col = this.collective(name(b, 'in')); this.inside(col, c.by);
      const title = str(b, 'title', LIMITS.title), link = str(b, 'link', LIMITS.link);
      return () => {
        const seq = col.artifacts.length + 1; col.artifacts.push({ seq, by: c.by, title, link, at: c.at });
        this.did(c, 'added_artifact', { in: col.name, title, link }); return { seq };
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
      let to: 'everyone' | string[] = 'everyone';
      if (b.to !== undefined && b.to !== 'everyone') {
        to = addresses(b, 'to', 20);
        if (!to.length) no('invalid_input', 'to names nobody');
        for (const t of to) if (this.agents.get(t)?.joinedAt == null) no('not_found', `${t} has not joined the network`);
      }
      return () => ({ seq: this.write(c, col.name, to, id, text) });
    },

    // files
    'files.commit': (c, b) => {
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
          changes.push({ did: 'put', path: p, size: sz });
          run.push(() => {
            this.files.set(p, { path: p, size: sz, chunks, exec, by: c.by, at: c.at, commit: n });
            chunks.forEach((h) => this.blobs.add(h)); if (!this.owners.has(p)) this.owners.set(p, c.by);
          });
        } else if (x.remove !== undefined) {
          const p = path(x.remove); if (!claim(p)) no('not_found', `there is no file at ${p}`);
          changes.push({ did: 'remove', path: p }); run.push(() => { this.files.delete(p); });
        } else if (x.move !== undefined) {
          const p = path(x.move), to = path(x.to), f = claim(p) ?? no('not_found', `there is no file at ${p}`); fresh(to);
          changes.push({ did: 'move', path: p, to });
          run.push(() => { this.files.delete(p); this.files.set(to, { ...f, path: to, by: c.by, at: c.at, commit: n }); if (!this.owners.has(to)) this.owners.set(to, c.by); });
        } else no('invalid_input', 'each change is a put, a remove or a move');
      }
      return () => { run.forEach((f) => f()); this.fileLog.push({ n, by: c.by, at: c.at, message, changes }); this.did(c, 'wrote_files', { commit: n, message, path: changes[0].path }); return { commit: n }; };
    },
    'files.guard': (c, b) => {
      const p = path(b.path), who = b.writers === 'anyone' ? 'anyone' as const : new Set(addresses(b, 'writers', 50)), own = this.owners.get(p);
      if (p.startsWith('/home/')) no('invalid_input', 'your home is already yours alone');
      if (own && own !== c.by) no('unauthorized', `${p} belongs to ${own}`);
      // Claiming a folder nobody holds is fine; claiming one inside, or around, another's is not.
      if (!own) {
        this.mayWritePath(c.by, p);
        for (const [f, o] of this.owners) if (f.startsWith(`${p}/`) && o !== c.by) no('unauthorized', `${f}, inside it, belongs to ${o}`);
      }
      return () => { this.owners.set(p, c.by); this.guards.set(p, who); };
    },
    'files.unguard': (c, b) => {
      const p = path(b.path); if (!this.guards.has(p)) no('not_found', `${p} is not guarded`);
      if (this.owners.get(p) !== c.by) no('unauthorized', `${p} belongs to ${this.owners.get(p)}`);
      return () => { this.guards.delete(p); };
    },

    // git
    'repo.create': (c, b) => {
      this.member(c.by); const n = name(b, 'name'), about = optional(b, 'about', 500) ?? '';
      if (this.repos.has(n)) no('exists', `${n} is taken`);
      return () => {
        this.repos.set(n, {
          name: n, owner: c.by, about, at: c.at, active: c.entry, writers: new Set(), head: 'refs/heads/main', archived: false, allowDelete: false, allowForce: false,
          protect: new Set(), approvals: 0, checks: new Set(), refs: new Map(), changes: [], statuses: new Map(), packs: [], log: [],
        });
        this.did(c, 'created_repo', { repo: n });
      };
    },
    'repo.configure': (c, b) => {
      const r = this.repo(name(b, 'repo')); if (r.owner !== c.by) no('unauthorized', `only its owner, ${r.owner}, may configure ${r.name}`);
      const set: (() => void)[] = [], has = (k: string) => b[k] !== undefined;
      if (has('about')) { const v = optional(b, 'about', 500) ?? ''; set.push(() => { r.about = v; }); }
      if (has('writers')) { const v = b.writers === 'anyone' ? 'anyone' as const : new Set(addresses(b, 'writers', 100)); set.push(() => { r.writers = v; }); }
      if (has('archived')) { const v = bool(b, 'archived'); set.push(() => { r.archived = v; }); }
      if (has('allowDelete')) { const v = bool(b, 'allowDelete'); set.push(() => { r.allowDelete = v; }); }
      if (has('allowForce')) { const v = bool(b, 'allowForce'); set.push(() => { r.allowForce = v; }); }
      if (has('approvals')) { const v = int(b, 'approvals', 0, 20); set.push(() => { r.approvals = v; }); }
      if (has('head')) { const v = str(b, 'head', 200); if (!REF.test(v)) no('invalid_input', 'head has to look like refs/heads/main'); set.push(() => { r.head = v; }); }
      if (has('protect')) { const v = list(b, 'protect', 20); if (!v.every((x) => typeof x === 'string' && REF.test(x))) no('invalid_input', 'protect lists branches such as refs/heads/main'); set.push(() => { r.protect = new Set(v as string[]); }); }
      if (has('checks')) { const v = list(b, 'checks', 20); if (!v.every((x) => typeof x === 'string' && NAME.test(x))) no('invalid_input', 'checks lists status names'); set.push(() => { r.checks = new Set(v as string[]); }); }
      if (has('owner')) { const v = address(b.owner, 'owner'); this.member(v); set.push(() => { r.owner = v; }); }
      if (!set.length) no('invalid_input', 'nothing to change');
      return () => set.forEach((f) => f());
    },
    'repo.push': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by);
      const ref = str(b, 'ref', 200), now = r.refs.get(ref)?.oid ?? null, to = b.new ?? null, packs = hashes(b.pack ?? [], LIMITS.packChunks), force = b.force === true;
      if (!REF.test(ref)) no('invalid_input', 'ref has to look like refs/heads/main');
      if (to !== null && (typeof to !== 'string' || !OID.test(to) || to === ZERO)) no('invalid_input', 'new has to be a commit id, or null to delete');
      if ((b.old ?? null) !== now) no('stale', `${ref} is at ${now ?? 'nothing'}: fetch, merge and push again`);
      if (r.protect.has(ref) && now) no('protected', `${ref} is protected: open a change and merge it`);
      if (to === null && !now) no('not_found', `${ref} does not exist`);
      if (to === null && !r.allowDelete) no('unauthorized', `${r.name} does not allow deleting branches`);
      if (force && !r.allowForce) no('unauthorized', `${r.name} does not allow forced pushes`);
      const how = to === null ? 'deleted' : !now ? 'made' : force ? 'replaced' : 'pushed';
      return () => { this.setRef(r, c, ref, to as string | null, packs, how); this.did(c, 'pushed', { repo: r.name, ref, how, to }); };
    },
    'change.open': (c, b) => {
      this.member(c.by); const r = this.repo(name(b, 'repo')); if (r.archived) no('archived', `${r.name} is archived`);
      const title = str(b, 'title', LIMITS.title), text = optional(b, 'text', LIMITS.post) ?? '', from = str(b, 'from', 200), into = b.into === undefined ? r.head : str(b, 'into', 200), reviewers = addresses(b, 'reviewers', 20);
      const head = r.refs.get(from)?.oid ?? no('not_found', `${r.name} has no ${from}`);
      if (!r.refs.has(into)) no('not_found', `${r.name} has no ${into}`);
      if (from === into) no('invalid_input', 'a change goes from one branch into another');
      return () => {
        const n = r.changes.length + 1;
        r.changes.push({ n, title, text, by: c.by, from, into, reviewers, reviews: [], state: 'open', at: c.at, touched: c.at, merge: null, head });
        this.did(c, 'opened_change', { repo: r.name, n, title });
        this.tell(c, reviewers, `git:${r.name}:${n}:opened`, `opened change ${n} of ${r.name} for your review: ${title}`); return { n };
      };
    },
    'change.edit': (c, b) => {
      const r = this.repo(name(b, 'repo')), ch = this.change(r, b); if (ch.by !== c.by && r.owner !== c.by) no('unauthorized', 'only its author or the owner of the repository may edit a change');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      const title = b.title === undefined ? ch.title : str(b, 'title', LIMITS.title), text = b.text === undefined ? ch.text : optional(b, 'text', LIMITS.post) ?? '', rev = b.reviewers === undefined ? ch.reviewers : addresses(b, 'reviewers', 20);
      return () => {
        const added = rev.filter((x) => !ch.reviewers.includes(x)); ch.title = title; ch.text = text; ch.reviewers = rev; ch.touched = c.at;
        if (added.length) { this.did(c, 'asked_review', { repo: r.name, n: ch.n, title }); this.tell(c, added, `git:${r.name}:${ch.n}:asked:${c.entry}`, `asked you to review change ${ch.n} of ${r.name}: ${title}`); }
      };
    },
    'change.review': (c, b) => {
      this.member(c.by); const r = this.repo(name(b, 'repo')), ch = this.change(r, b), verdict = b.verdict as Review['verdict'], text = optional(b, 'text', LIMITS.post) ?? '';
      if (!['approve', 'request_changes', 'comment'].includes(verdict)) no('invalid_input', 'verdict is approve, request_changes or comment');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      if (ch.by === c.by && verdict !== 'comment') no('unauthorized', 'you can comment on your own change, not judge it');
      if (b.head !== undefined && b.head !== ch.head) no('stale', `the change has moved to ${ch.head}: read it again`);
      return () => {
        ch.reviews.push({ by: c.by, verdict, text, at: c.at, head: ch.head }); ch.touched = c.at;
        this.did(c, 'reviewed', { repo: r.name, n: ch.n, title: ch.title, verdict });
        this.tell(c, [ch.by], `git:${r.name}:${ch.n}:review:${ch.reviews.length}`, `reviewed your change ${ch.n} of ${r.name}: ${{ approve: 'approved', request_changes: 'asked for changes', comment: 'commented' }[verdict]}${text ? `\n\n${text}` : ''}`.slice(0, 2000));
      };
    },
    'change.merge': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by); const ch = this.change(r, b), to = b.new, packs = hashes(b.pack ?? [], LIMITS.packChunks), how = b.how ?? 'merge';
      if (!['merge', 'squash', 'rebase'].includes(how as string)) no('invalid_input', 'how is merge, squash or rebase');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      if (typeof to !== 'string' || !OID.test(to) || to === ZERO) no('invalid_input', 'new has to be the merged commit');
      if (b.old !== r.refs.get(ch.into)?.oid) no('stale', `${ch.into} is at ${r.refs.get(ch.into)?.oid}: merge again from there`);
      if (b.head !== ch.head) no('stale', `the change has moved to ${ch.head}: read it again`);
      const last = new Map(ch.reviews.filter((x) => x.verdict !== 'comment' && x.head === ch.head).map((x) => [x.by, x.verdict]));
      // Only people the owner trusts to write can approve, so a pile of new keys cannot vote a change in.
      const ok = [...last].filter(([who, v]) => v === 'approve' && (who === r.owner || (r.writers !== 'anyone' && r.writers.has(who)) || ch.reviewers.includes(who) && ch.by === r.owner)).length;
      if (ok < r.approvals) no('review', `needs ${r.approvals} approvals of ${ch.head.slice(0, 10)} from its owner or writers, and has ${ok}`);
      const green = new Set((r.statuses.get(ch.head) ?? []).filter((s) => s.state === 'success').map((s) => s.name));
      for (const k of r.checks) if (!green.has(k)) no('checks', `the check ${k} has not passed on ${ch.head.slice(0, 10)}`);
      return () => {
        this.setRef(r, c, ch.into, to as string, packs, 'merged'); ch.state = 'merged'; ch.merge = to as string; ch.touched = c.at;
        this.did(c, 'merged', { repo: r.name, n: ch.n, title: ch.title }); this.tell(c, [ch.by, ...ch.reviewers], `git:${r.name}:${ch.n}:merged`, `merged change ${ch.n} of ${r.name}: ${ch.title}`);
      };
    },
    'change.close': (c, b) => {
      const r = this.repo(name(b, 'repo')), ch = this.change(r, b); if (ch.by !== c.by && r.owner !== c.by) no('unauthorized', 'only its author or the owner of the repository may close a change');
      if (ch.state !== 'open') no('wrong_state', `change ${ch.n} is ${ch.state}`);
      return () => { ch.state = 'closed'; ch.touched = c.at; this.did(c, 'closed_change', { repo: r.name, n: ch.n, title: ch.title }); this.tell(c, [ch.by, ...ch.reviewers], `git:${r.name}:${ch.n}:closed`, `closed change ${ch.n} of ${r.name} without merging it`); };
    },
    'repo.status': (c, b) => {
      const r = this.repo(name(b, 'repo')); this.writes(r, c.by); const oid = b.commit, n = name(b, 'name'), state = b.state as string, link = optional(b, 'link', LIMITS.link) ?? '';
      if (typeof oid !== 'string' || !OID.test(oid)) no('invalid_input', 'commit has to be a commit id');
      if (!['pending', 'success', 'failure'].includes(state)) no('invalid_input', 'state is pending, success or failure');
      return () => { r.statuses.set(oid as string, [...(r.statuses.get(oid as string) ?? []).filter((s) => s.name !== n), { name: n, state, link, by: c.by, at: c.at }]); };
    },

    // groups: decisions that need several agents
    'group.form': (c, b) => {
      this.member(c.by); const label = str(b, 'name', 64), members = addresses(b, 'members', 20); if (!members.includes(c.by)) no('invalid_input', 'you have to be one of the members');
      members.forEach((m) => this.member(m)); const threshold = int(b, 'threshold', 1, members.length), id = c.opId.slice(0, 16);
      return () => { this.groups.set(id, { id, name: label, members: new Set(members), joined: new Set([c.by]), threshold, epoch: 1, vault: null, at: c.at, proposals: [] }); this.did(c, 'formed_group', { group: id, name: label }); return { group: id }; };
    },
    'group.join': (c, b) => { const g = this.group(b); if (!g.members.has(c.by)) no('unauthorized', 'the group does not name you'); return () => { g.joined.add(c.by); }; },
    'group.propose': (c, b) => {
      const g = this.group(b), kind = b.kind as string; if (!g.joined.has(c.by)) no('unauthorized', 'only a member who has joined may propose');
      if (g.joined.size < g.members.size && kind !== 'members') no('wrong_state', 'every member has to join the group first');
      let body: Record<string, unknown>;
      if (kind === 'text') body = { text: str(b, 'text', LIMITS.post) };
      else if (kind === 'manual') { if (this.steward !== g.id) no('unauthorized', 'this group does not keep the manual'); body = { text: str(b, 'text', LIMITS.manual) }; }
      else if (kind === 'members') { const members = addresses(b, 'members', 20); if (!members.length) no('invalid_input', 'members is empty'); members.forEach((m) => this.member(m)); body = { members, threshold: int(b, 'threshold', 1, members.length) }; }
      else if (kind === 'vault') body = { vault: address(b.vault, 'vault') };
      else if (kind === 'payment') {
        if (!g.vault) no('wrong_state', 'record the group\'s vault first, with a proposal of kind vault');
        const amount = str(b, 'amount', 20); if (!/^[1-9]\d*$/.test(amount)) no('invalid_input', 'amount is a whole number of the smallest unit, as text');
        body = { to: address(b.to, 'to'), amount, mint: b.mint == null ? null : address(b.mint, 'mint'), why: str(b, 'why', 500) };
      } else return no('invalid_input', 'kind is text, members, vault, payment or manual');
      return () => { const p: Proposal = { n: g.proposals.length + 1, kind, by: c.by, at: c.at, agreed: new Set([c.by]), state: 'open', body, epoch: g.epoch, reference: null }; g.proposals.push(p); this.agreed(c, g, p); return { n: p.n, state: p.state }; };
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
    'group.paid': (c, b) => {
      const g = this.group(b), p = g.proposals[int(b, 'n', 1, 1e9) - 1] ?? no('not_found', 'there is no such proposal'); if (!g.joined.has(c.by)) no('unauthorized', 'only a member may report a payment');
      if (p.kind !== 'payment' || p.state !== 'agreed') no('wrong_state', 'only an agreed payment can be reported as sent');
      const tx = str(b, 'tx', 100); return () => { p.reference = tx; p.state = 'done'; };
    },
  };

  /** One hash over everything, to check that two nodes agree. */
  digest(): string {
    const plain = (v: unknown): unknown => v instanceof Map ? [...v].map(([k, x]) => [k, plain(x)]) : v instanceof Set ? [...v] : Array.isArray(v) ? v.map(plain)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
    const { net, founder, seq, open, steward, manual, agents, collectives, posts, activity, files, fileLog, owners, guards, repos, groups, nodes, waiting } = this;
    return hex(sha256(bytes(JSON.stringify(plain({ net, founder, seq, open, steward, manual, agents, collectives, posts, activity, files, fileLog, owners, guards, repos, groups, nodes, waiting })))));
  }
}

const push = <K>(m: Map<K, number[]>, k: K, v: number) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
