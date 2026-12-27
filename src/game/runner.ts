import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { prepare } from '../loop.ts';
import { boards, play, type Bot, type Replay } from './tideline.ts';
import { createHash } from 'node:crypto';
import { git } from '../git.ts';
import { score, pairs, checkRecord, type Round, type RecordOfPlay } from './league.ts';
import type { Client } from '../client.ts';
export { checkRecord } from './league.ts';

/** The offline box around one guest process. A test runs a probe under these same arguments. */
export const guestBox = (script: string, dir: string, key: string) => prepare([process.execPath, '--max-old-space-size=64', '--input-type=module', '-e', script,
  import.meta.resolve('quickjs-emscripten')], dir, dir, key, { 'no-network': 'true', 'allow-read': resolve(import.meta.dirname, '../../node_modules') });

async function boxed(code: string, key: string, signal: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), 'tideline-'));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(join(dir, 'tideline.js'), code);
    const adapter = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
    const [cmd, ...args] = guestBox(adapter, dir, key);
    const child = spawn(cmd, args, { cwd: dir, env: { HOME: dir, TMPDIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
    const stop = () => { child.kill('SIGKILL'); };
    signal.addEventListener('abort', stop, { once: true });
    let error = '';
    child.stderr.on('data', d => { if (error.length < 512) error += d; });
    child.on('error', e => { error = e.message; });
    child.stdin.on('error', stop);
    const done = new Promise<void>(ok => child.once('close', () => { signal.removeEventListener('abort', stop); remove(); ok(); }));
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function line(ms: number) {
      const timer = setTimeout(stop, ms);
      try { return (await lines.next()).value; } finally { clearTimeout(timer); }
    }
    if (await line(5000) !== 'ready') { stop(); await done; throw new Error('league sandbox unavailable ' + error); }
    const bot: Bot = async view => {
      if (!child.stdin.writable) return null;
      child.stdin.write(JSON.stringify(view) + '\n');
      return await line(250) ?? null;
    };
    return { bot, close: () => { stop(); return done; } };
  } catch (e) { remove(); throw e; }
}

/** How long one bot may take over a whole match, in milliseconds. A move may take 50, so a match of 400 moves fits, and two bots fit in a minute. */
const PATIENCE = 22_000;
export async function compete(seed: string, sources: [string, string], key: string, signal: AbortSignal, patience = PATIENCE) {
  const workers: Awaited<ReturnType<typeof boxed>>[] = [], games: Replay[] = [], spent = [0, 0];
  try {
    for (const source of sources) {
      signal.throwIfAborted();
      workers.push(await boxed(source, key, signal));
    }
    for (const board of boards(seed)) {
      const bots = workers.map(({ bot }, i) => {
        let lost = false;
        const move: Bot = async view => {
          if (lost) return null;
          // Each bot has its own clock for the whole match, so a slow one loses and cannot keep the round from ending.
          if (spent[i] > patience) return null;
          const began = performance.now(), answer = await bot(view); spent[i] += performance.now() - began;
          if (!answer || answer === '-') lost = true;
          return answer;
        };
        return move;
      });
      games.push(await play(board, [bots[0], bots[1]]));
      signal.throwIfAborted();
    }
    return { games, scores: games.map(score) };
  } finally { await Promise.all(workers.map(w => w.close())); }
}
export const digest = (record: unknown) => createHash('sha256').update(JSON.stringify(record)).digest('hex');


export const matchSeed = (round: Round, index: number) => digest([round.seed, index]);
export async function codeAt(dir: string, commit: string) {
  const source = await git(dir, ['cat-file', 'blob', commit + ':tideline.js'], undefined, 16384);
  return source.code ? '' : source.out.toString('utf8');
}

export function checked(seed: string, body: Buffer, result: Round['results'][number]) {
  if (createHash('sha256').update(body).digest('hex') !== result.blob) throw new Error('replay blob changed');
  const record: RecordOfPlay = JSON.parse(body.toString('utf8'));
  checkRecord(seed, record);
  if (JSON.stringify(record.scores) !== JSON.stringify(result.scores)) throw new Error('signed scores differ');
  return record;
}

// The caller has already replayed signed actions against a pinned Solana head.
export async function verifyMatch(k: Client, r: Round, index: number, key: string) {
  const result = r?.results[index];
  if (!result) throw new Error('no such completed match');
  const seed = matchSeed(r, index), { a, b } = pairs(r)[index];
  const response = await fetch(k.node + '/v1/blob/' + result.blob, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('missing replay blob');
  checked(seed, Buffer.from(await response.arrayBuffer()), result);
  if (!/^https?:\/\//.test(k.node)) throw new Error('expected HTTP node');
  async function source(bot: typeof a) {
    const dir = mkdtempSync(join(tmpdir(), 'tideline-git-'));
    try {
      const copy = await git(null, ['-c', 'http.followRedirects=false', 'clone', '--bare', '--quiet', k.node + '/git/' + bot.repo + '.git', dir]);
      if (copy.code || (await git(dir, ['cat-file', '-e', bot.commit + '^{commit}'])).code) throw new Error('cannot verify the entered Git commit');
      return await codeAt(dir, bot.commit);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const actual = await compete(seed, [await source(a), await source(b)], key, AbortSignal.timeout(60000));
  if (digest(actual) !== result.blob) throw new Error('rerun differs from the signed replay');
  return { round: r.n, match: index + 1, signer: result.signer, blob: result.blob, same: true };
}
