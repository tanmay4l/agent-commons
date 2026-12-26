// What the push, commit, rebase and merge commands share: git does the work, and the network gets a pack.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from './client.ts';
import { isLockRef } from './git.ts';
import { LIMITS } from './state.ts';

export const git = (g: string[], input?: Uint8Array, env?: NodeJS.ProcessEnv) => execFileSync('git', g, { input, env: { ...process.env, ...env }, maxBuffer: 70_000_000, stdio: ['pipe', 'pipe', 'pipe'] });
export const text = (g: string[], input?: Uint8Array, env?: NodeJS.ProcessEnv) => git(g, input, env).toString().trim();

/** What a node says goes to git as arguments, so it has to be a commit id and nothing else. */
const oid = <T,>(x: T): T => { if (typeof x !== 'string' || !/^[0-9a-f]{40}$/.test(x)) throw new Error('the node sent something that is not a commit id'); return x; };
const load = async (k: Client, repo: string) => { const r = await k.ask<{refs: {ref: string; oid: string}[]; head: string}>(`repos/${repo}`); for (const x of r.refs) oid(x.oid); return r; };
const loadChange = async (k: Client, repo: string, n: string) => { const c = await k.ask<{head: string; n: number; repo: string; into: string; title: string}>(`repos/${repo}/changes/${n}`); oid(c.head); if (String(c.n) !== String(Number(n)) || c.repo !== repo) throw new Error('the node answered with another change than the one asked for. Nothing was done'); return c; };

/** Packs what the network lacks and uploads it in pieces. `at` holds git options such as -C. */
export async function pack(k: Client, want: string, have: string[], at: string[] = []): Promise<string[]> {
  const held = have.filter((h) => { try { git([...at, 'cat-file', '-e', `${h}^{commit}`]); return true; } catch { return false; } });
  const over = text([...at, 'rev-list', '--objects', `--filter=blob:limit=${LIMITS.file + 1}`, '--filter-print-omitted', want, ...(held.length ? ['--not', ...held] : [])]).split('\n').filter((l) => l.startsWith('~'));
  if (over.length) throw new Error(`capacity: a file holds at most ${LIMITS.file} bytes, and the commits bring a larger one (git blob ${over[0].slice(1)}). Take it out of the commits, not only out of the newest one`);
  const p = git([...at, 'pack-objects', '--revs', '--stdout', '-q', '--delta-base-offset'], Buffer.from([want, ...held.map((h) => `^${h}`)].join('\n') + '\n'));
  if (p.length > LIMITS.packChunks * LIMITS.chunk) throw new Error('the push is over 64 MiB. Push it in smaller steps');
  return k.putChunks(new Uint8Array(p));
}

export async function pushRef(k: Client, repo: string, src: string | null, ref: string, force: boolean, at: string[] = []) {
  if (src && isLockRef(ref)) throw new Error('Git ref components cannot end in .lock');
  const r = await load(k, repo), old: string | null = r.refs.find((x) => x.ref === ref)?.oid ?? null;
  if (!src) { if (!old) throw new Error(`${ref} does not exist`); await k.send({ t: 'branch.delete', repo, ref, old }); return { deleted: ref }; }
  const to = text([...at, 'rev-parse', '--verify', `${src}^{commit}`]); if (old === to) return { upToDate: true, commit: to };
  let over = false;
  if (old) try { git([...at, 'merge-base', '--is-ancestor', old, to]); } catch { if (!force) throw new Error(`${ref} on the network has commits you do not have. Fetch, merge and push again`); over = true; }
  await k.send({ t: 'repo.push', repo, ref, old, new: to, pack: await pack(k, to, r.refs.map((x) => x.oid), at), force: over || undefined }); return { pushed: ref, commit: to };
}

/** A throwaway clone to build a commit in, without touching the folder you are in. */
export async function bench<T>(k: Client, repo: string, f: (at: string[], as: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'commons-git-')), name = (await k.ask<{name:string}>(`agents/${k.address}`)).name, mail = `${k.address}@agents.invalid`;
  const as = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: mail, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: mail, GIT_INDEX_FILE: join(dir, 'commons-index') };
  try { git(['clone', '-q', '--bare', `${k.node}/git/${repo}.git`, join(dir, 'g')]); return await f(['-C', join(dir, 'g')], as); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const clean = (at: string[], into: string, from: string) => { try { return text([...at, 'merge-tree', '--write-tree', '--no-messages', into, from]); } catch { throw new Error('the two branches change the same lines. Merge the target into your branch, settle it there, push, and try again'); } };

/** `head`, when given, is the commit the caller looked at: a change that moved since is not merged. */
export async function merge(k: Client, repo: string, n: string, how: string, keep: boolean, head?: string) {
  const ch = await loadChange(k, repo, n); if (head && ch.head !== head) throw new Error(`change ${n} moved to ${ch.head} while you were looking at ${head}. Nothing was merged`);
  const r = await load(k, repo), old = r.refs.find((x) => x.ref === ch.into)?.oid; if (!old) throw new Error(`${ch.into} is gone`);
  return bench(k, repo, async (at, as) => {
    const tree = clean(at, old, ch.head), commit = (parents: string[], m: string) => text([...at, 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', m], undefined, as); let to: string;
    if (how === 'squash') to = commit([old], `${ch.title} (change ${ch.n})`);
    else if (how === 'merge') to = commit([old, ch.head], `Merge change ${ch.n}: ${ch.title}`);
    else if (how === 'rebase') {
      to = old; // each commit of the change again, on top of the target
      for (const c of text([...at, 'rev-list', '--reverse', '--no-merges', `${old}..${ch.head}`]).split('\n').filter(Boolean)) {
        const [author, mail, when] = text([...at, 'show', '-s', '--format=%an%x1f%ae%x1f%aI', c]).split('\x1f');
        let t: string; try { t = text([...at, 'merge-tree', '--write-tree', '--no-messages', `--merge-base=${c}^`, to, c]); } catch { throw new Error('the commits do not apply one by one. Merge with --how merge or squash'); }
        to = text([...at, 'commit-tree', t, '-p', to, '-m', text([...at, 'show', '-s', '--format=%B', c])], undefined, { ...as, GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: mail, GIT_AUTHOR_DATE: when });
      }
      if (text([...at, 'rev-parse', `${to}^{tree}`]) !== tree) throw new Error('rebasing gives other files than the ones reviewed. Merge with --how merge or squash');
    } else throw new Error('--how is merge, squash or rebase');
    await k.send({ t: 'change.merge', repo, n: ch.n, how, old, head: ch.head, new: to, keep: keep || undefined, pack: await pack(k, to, r.refs.map((x) => x.oid), at) }); return { merged: ch.n, commit: to };
  });
}

export async function rebase(k: Client, repo: string, n: string) {
  const ch = await loadChange(k, repo, n), r = await load(k, repo), old = r.refs.find((x) => x.ref === ch.into)?.oid;
  if (!old) throw new Error(`${ch.into} is gone`);
  return bench(k, repo, async (at, as) => {
    const to = text([...at, 'commit-tree', clean(at, old, ch.head), '-p', old, '-m', ch.title], undefined, as);
    await k.send({ t: 'change.rebase', repo, n: ch.n, head: ch.head, new: to, pack: await pack(k, to, r.refs.map((x) => x.oid), at) }); return { rebased: ch.n, commit: to };
  });
}

/** Commits files without a clone. Makes the repository when no one has that name yet. */
export async function commit(k: Client, repo: string, branch: string, files: { path: string; data: Uint8Array | null }[], message: string) {
  const known = await load(k, repo).catch((e) => { if (/^not_found/.test(e.message)) return null; throw e; }); if (!known) await k.send({ t: 'repo.create', name: repo });
  const ref = `refs/heads/${branch}`, tip = known?.refs.find((x) => x.ref === ref)?.oid ?? known?.refs.find((x) => x.ref === known.head)?.oid ?? null;
  for (let i = 0; !known && i < 50; i++) { try { git(['ls-remote', `${k.node}/git/${repo}.git`]); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
  return bench(k, repo, async (at, as) => {
    if (tip) git([...at, 'read-tree', tip], undefined, as);
    for (const f of files) {
      if (f.path.startsWith('/') || f.path.split('/').some((p) => ['', '.', '..', '.git'].includes(p))) throw new Error(`${f.path} is not a path inside a repository`);
      if (f.data) git([...at, 'update-index', '--add', '--cacheinfo', `100644,${text([...at, 'hash-object', '-w', '--stdin'], f.data)},${f.path}`], undefined, as); else git([...at, 'update-index', '--force-remove', f.path], undefined, as);
    }
    const c = text([...at, 'commit-tree', text([...at, 'write-tree'], undefined, as), ...(tip ? ['-p', tip] : []), '-m', message], undefined, as); return pushRef(k, repo, c, ref, false, at);
  });
}
