// Keeps an ordinary bare git repository for each repository on the network, so plain git can clone it.
// The network state says where every branch points. This only fetches the objects and moves the refs there.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { Repo, State } from './state.ts';
import type { Store } from './store.ts';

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

export class Repos {
  private store: Store; private done = new Map<string, number>(); private busy = false;
  private taken = new Set<string>();
  constructor(store: Store) { this.store = store; }
  dir(name: string) { return join(this.store.dir, 'git', `${name}.git`); }

  /** Brings every repository in line with the state. Whatever lacks a pack is left for the next round. */
  async sync(state: State) {
    if (this.busy) return;
    this.busy = true;
    try { for (const r of state.repos.values()) await this.one(r).catch((e) => console.error(`git ${r.name}: ${e.message}`)); } finally { this.busy = false; }
  }
  private async one(r: Repo) {
    if (this.done.get(r.name) === r.log.length && existsSync(this.dir(r.name))) return;
    const d = this.dir(r.name), at = r.log.length;
    if (!existsSync(d)) { await git(null, ['init', '-q', '--bare', d]); await git(d, ['config', 'uploadpack.allowAnySHA1InWant', 'false']); }
    let all = true;
    for (let i = 0; i < r.packs.length; i++) {
      const key = `${r.name}:${i}`; if (this.taken.has(key)) continue;
      const parts = r.packs[i].map((h) => this.store.get(h));
      if (parts.some((p) => !p)) { all = false; continue; }
      // A broken pack is skipped, never fatal: the branch it was for simply does not move.
      const got = await git(d, ['-c', 'transfer.fsckObjects=true', 'index-pack', '--stdin', '--fix-thin', '--strict', '--max-input-size=67108864'], Buffer.concat(parts as Uint8Array[]));
      if (got.code) { console.error(`git ${r.name}: a pushed pack was not accepted: ${got.err.trim().slice(0, 200)}`); if (/missing|unresolved/.test(got.err)) { all = false; continue; } }
      this.taken.add(key);
    }
    for (const [ref, x] of r.refs) {
      const now = (await git(d, ['rev-parse', '-q', '--verify', ref])).out.toString().trim();
      if (now === x.oid) continue;
      const whole = await git(d, ['rev-list', '--objects', '--quiet', x.oid, '--not', '--all']);
      if (whole.code) { all = false; continue; }
      await git(d, ['update-ref', ref, x.oid]);
    }
    const kept = (await git(d, ['for-each-ref', '--format=%(refname)'])).out.toString().split('\n').filter(Boolean);
    for (const ref of kept) if (!r.refs.has(ref)) await git(d, ['update-ref', '-d', ref]);
    await git(d, ['symbolic-ref', 'HEAD', r.head]);
    if (all) this.done.set(r.name, at);
  }

  /** Git's own read-only HTTP protocol: the ref list, then the objects. */
  async advertise(name: string): Promise<Buffer> {
    const r = await git(this.dir(name), ['upload-pack', '--stateless-rpc', '--advertise-refs', this.dir(name)]);
    return Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'), r.out]);
  }
  upload(name: string, body: Buffer): Readable {
    const p = spawn('git', ['upload-pack', '--stateless-rpc', this.dir(name)], { env: ENV, stdio: ['pipe', 'pipe', 'ignore'] });
    p.stdin.on('error', () => {}); p.stdin.end(body); return p.stdout;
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
