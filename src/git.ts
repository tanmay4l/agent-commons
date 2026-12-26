// Keeps an ordinary bare git repository for each repository on the network, so plain git can clone it.
// The network state says where every branch points. This only fetches the objects and moves the refs there.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Repo, State } from './state.ts';
import type { Store } from './store.ts';

// Keep this check at submission. Historical entries must still replay and be deletable.
export const isLockRef = (ref: unknown) => typeof ref === 'string' && /[.]lock(?:\/|$)/.test(ref);

const ENV = { PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

export function git(dir: string | null, args: string[], input?: Uint8Array, max = 12_000_000): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done, fail) => {
    const p = spawn('git', dir ? ['--git-dir', dir, ...args] : args, { env: ENV, stdio: 'pipe' });
    const out: Buffer[] = []; let n = 0, err = '';
    p.stdout.on('data', (d: Buffer) => { n += d.length; if (n > max) p.kill(); else out.push(d); });
    p.stderr.on('data', (d: Buffer) => { if (err.length < 4000) err += d; });
    p.on('error', fail); p.on('close', (code) => done({ code: n > max ? 1 : code ?? 1, out: Buffer.concat(out), err }));
    p.stdin.on('error', () => {}); p.stdin.end(input);
  });
}

const LIMIT = 10_485_760;
/** What this node found when it checked a repository's moves against the objects it holds. `at` is how many moves were checked,
 *  `moves` the reason each was held (null: it was good), `head` the default branch git was last told, and `clean` is false while
 *  a git command failed and has to be tried again. None of this is part of the network's state: every node works it out for itself. */
type Verdicts = { at: number; good: Map<string, string>; served: Map<string, string>; errors: Map<string, string>; held: Map<string, string>; moves: (string | null)[]; head: string | null; clean: boolean };
export type RefState = 'verified' | 'held' | 'pending';

export class Repos {
  private store: Store; private busy = false;
  private taken = new Set<string>(); private seen = new Map<string, Verdicts>();
  constructor(store: Store) { this.store = store; }
  dir(name: string) { return join(this.store.dir, 'git', `${name}.git`); }
  /** Why a branch was not moved, if it was not. */
  held(name: string, ref: string) { return this.seen.get(name)?.errors.get(ref) ?? this.seen.get(name)?.held.get(ref) ?? null; }
  /** History was read again from the start, so nothing decided about the old one may be used for the new one. */
  forget() { this.seen.clear(); this.taken.clear(); }
  /** How far the checking of a repository got. A branch is `verified` when git here serves exactly the commit the network names,
   *  `held` when the move to it was found wrong (git serves the last good commit), and `pending` while its objects are on their way. */
  status(r: Repo) {
    const v = this.seen.get(r.name), ref = (name: string, oid: string): { state: RefState; served: string | null; held: string | null } => ({ state: this.held(r.name, name) ? 'held' : v?.served.get(name) === oid ? 'verified' : 'pending', served: v?.served.get(name) ?? null, held: this.held(r.name, name) });
    const refs = new Map([...r.refs].map(([name, x]) => [name, ref(name, x.oid)]));
    return { checked: v?.at ?? 0, of: r.log.length, head: v?.head ?? null, refs, ready: !!v && v.clean && v.at === r.log.length && v.head === r.head && [...refs.values()].every((x) => x.state === 'verified') };
  }
  /** One move of a repository, by its place in the log: checked and good, checked and held (with the reason), or not checked yet. */
  move(r: Repo, i: number): { state: RefState; why: string | null } { const v = this.seen.get(r.name); return !v || i < 0 || i >= v.at ? { state: 'pending', why: null } : { state: v.moves[i] ? 'held' : 'verified', why: v.moves[i] ?? null }; }

  /** Brings every repository in line with the state. Whatever lacks a pack is left for the next round. */
  async sync(state: State) {
    if (this.busy) return;
    this.busy = true;
    try { for (const r of state.repos.values()) await this.one(r).catch((e) => console.error(`git ${r.name}: ${e.message}`)); } finally { this.busy = false; }
  }

  private async one(r: Repo) {
    const v: Verdicts = this.seen.get(r.name) ?? { at: 0, good: new Map(), served: new Map(), errors: new Map(), held: new Map(), moves: [], head: null, clean: true }, d = this.dir(r.name), upTo = r.log.length;
    this.seen.set(r.name, v);
    // Nothing to do only when every move was checked, git was told the default branch the network names, and no command failed last time.
    // The default branch can change with no new move, so the number of moves alone does not say that git is up to date.
    if (v.at === upTo && v.head === r.head && v.clean && existsSync(d)) return;
    /** A git command that has to work. If it does not, this round says so and the next one tries again. */
    const must = async (dir: string | null, args: string[]) => { const g = await git(dir, args); if (g.code) { v.clean = false; throw new Error(`git ${args[0]} failed: ${g.err.trim().slice(0, 200) || `exit ${g.code}`}`); } return g; };
    v.clean = true;
    if (!existsSync(d)) { await must(null, ['init', '-q', '--bare', d]); await must(d, ['config', 'uploadpack.allowAnySHA1InWant', 'false']); await must(d, ['config', 'gc.auto', '0']); }
    let all = true;
    for (let i = 0; i < r.packs.length; i++) {
      const key = `${r.name}:${i}`; if (this.taken.has(key)) continue;
      const parts = r.packs[i].map((h) => this.store.get(h));
      if (parts.some((p) => !p)) { all = false; continue; }
      // A broken pack is skipped, never fatal: the branch it was for simply does not move.
      const got = await git(d, ['-c', 'transfer.fsckObjects=true', 'index-pack', '--stdin', '--fix-thin', '--strict', '--max-input-size=67108864'], Buffer.concat(parts as Uint8Array[]));
      if (got.code) { console.error(`git ${r.name}: a pushed pack was not accepted: ${got.err.trim().slice(0, 200)}`); if (/missing|unresolved/.test(got.err) && !all) continue; }
      this.taken.add(key);
    }
    // The ledger only knows what a move claimed. Whether it was true is in the objects, which every node
    // checks for itself, and they all come to the same answer.
    for (; v.at < upTo; v.at++) {
      const m = r.log[v.at];
      if (!m.new) { v.good.delete(m.ref); v.held.delete(m.ref); continue; }
      const why = await this.wrong(d, m);
      if (why === 'missing' && !all) break; // the objects are still on their way
      const said = why === 'missing' ? 'the push did not bring all of its objects' : why;
      if (said) v.held.set(m.ref, said);
      else if (m.how === 'made' || m.how === 'replaced') v.held.delete(m.ref);
      if (!v.held.has(m.ref)) v.good.set(m.ref, m.new);
      // A good move onto a branch that is held stays out too, and for the same reason.
      v.moves[v.at] = said ?? v.held.get(m.ref) ?? null;
    }
    const refs = async () => new Map((await must(d, ['for-each-ref', '--format=%(refname) %(objectname)'])).out.toString().split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]));
    const kept = await refs(), errors = new Map<string, string>();
    const update = async (ref: string, ...args: string[]) => {
      try { await must(d, ['update-ref', ...args]); }
      catch { errors.set(ref, 'git could not update this ref. Check for name conflicts or locks'); }
    };
    // Deletions first: a branch `a` that went away must not stand in the way of a new branch `a/b`.
    for (const ref of kept.keys()) if (!v.good.has(ref)) await update(ref, '-d', ref);
    for (const [ref, oid] of v.good) if (kept.get(ref) !== oid) await update(ref, ref, oid);
    v.errors = errors; v.served = await refs();
    await must(d, ['symbolic-ref', 'HEAD', r.head]); v.head = r.head;
  }

  private async wrong(d: string, m: Repo['log'][number]): Promise<string | null> {
    const to = m.new!, ancestor = async (a: string, b: string) => !(await git(d, ['merge-base', '--is-ancestor', a, b])).code;
    const old = m.old && !(await git(d, ['cat-file', '-e', `${m.old}^{commit}`])).code ? m.old : null;
    const walk = await git(d, ['rev-list', '--objects', `--filter=blob:limit=${LIMIT + 1}`, '--filter-print-omitted', to, ...(old ? ['--not', old] : [])], undefined, 100_000_000);
    if (walk.code) return 'missing';
    if (/^~/m.test(walk.out.toString())) return `it holds a file over ${LIMIT} bytes`;
    if (m.how === 'pushed' && !(old && await ancestor(old, to))) return 'the push dropped commits without saying so';
    if (m.how !== 'merged') return null;
    if (!old || !m.head || (await git(d, ['cat-file', '-e', `${m.head}^{commit}`])).code) return 'missing';
    if (to === m.head) return (await ancestor(old, to)) ? null : 'the merge dropped commits';
    // The files that landed have to be the ones that were reviewed, merged by git without a conflict.
    if ((await this.merged(d, old, m.head)) !== (await git(d, ['rev-parse', `${to}^{tree}`])).out.toString().trim()) return 'the merge does not hold what was reviewed';
    const parents = (await git(d, ['rev-parse', `${to}^@`])).out.toString().trim().split('\n').join(' ');
    if (m.via === 'merge' ? parents !== `${old} ${m.head}` : m.via === 'squash' ? parents !== old : !(await ancestor(old, to))) return `it is not a ${m.via} of that change`;
    return null;
  }
  /** The files of a clean merge, or null when it conflicts. */
  private async merged(d: string, into: string, from: string) { const r = await git(d, ['merge-tree', '--write-tree', '--no-messages', into, from]); return r.code ? null : r.out.toString().trim(); }

  async compare(name: string, into: string, from: string) {
    const d = this.dir(name), base = await git(d, ['merge-base', into, from]), n = (await git(d, ['rev-list', '--left-right', '--count', `${into}...${from}`])).out.toString().trim().split('\t').map(Number);
    return { into, from, base: base.code ? null : base.out.toString().trim(), behind: n[0], ahead: n[1], clean: (await this.merged(d, into, from)) !== null };
  }

  /** Git's own read-only HTTP protocol: the ref list, then the objects. */
  async advertise(name: string): Promise<Buffer> {
    const r = await git(this.dir(name), ['upload-pack', '--stateless-rpc', '--advertise-refs', this.dir(name)]);
    return Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'), r.out]);
  }
  upload(name: string, body: Buffer) {
    const p = spawn('git', ['upload-pack', '--stateless-rpc', this.dir(name)], { env: ENV, stdio: ['pipe', 'pipe', 'ignore'] });
    p.stdin.on('error', () => {}); p.stdin.end(body); return p;
  }

  async log(name: string, rev: string, limit: number, skip: number) {
    const r = await git(this.dir(name), ['log', `--max-count=${limit}`, `--skip=${skip}`, '--format=%H%x1f%an%x1f%at%x1f%s%x1f%P', '--end-of-options', rev, '--']);
    return r.out.toString().split('\n').filter(Boolean).map((l) => { const [oid, author, at, subject, parents] = l.split('\x1f'); return { oid, author, at: Number(at), subject, parents: parents ? parents.split(' ') : [] }; });
  }
  async tree(name: string, rev: string, path: string) {
    const r = await git(this.dir(name), ['ls-tree', '-l', '-z', '--end-of-options', rev, ...(path ? ['--', `${path}/`] : [])]);
    if (r.code) return null;
    return r.out.toString().split('\0').filter(Boolean).map((l) => {
      const [meta, p] = l.split('\t'), [mode, type, oid, sz] = meta.split(/\s+/);
      return { path: p, name: p.split('/').at(-1)!, type: type === 'tree' ? 'folder' : type === 'commit' ? 'link' : 'file', oid, size: sz === '-' ? null : Number(sz), exec: mode === '100755' };
    }).sort((a, b) => Number(b.type === 'folder') - Number(a.type === 'folder') || a.name.localeCompare(b.name));
  }
  async file(name: string, rev: string, path: string) {
    const r = await git(this.dir(name), ['cat-file', 'blob', `${rev}:${path}`]); return r.code ? null : r.out;
  }
  async diff(name: string, from: string, to: string) {
    const base = await git(this.dir(name), ['merge-base', from, to]);
    const r = await git(this.dir(name), ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--patch', '--stat=100', base.code ? from : base.out.toString().trim(), to, '--'], undefined, 2_000_000);
    return r.code ? null : r.out.toString();
  }
  async has(name: string, rev: string) { return existsSync(this.dir(name)) && !(await git(this.dir(name), ['cat-file', '-e', `${rev}^{commit}`])).code; }
}
