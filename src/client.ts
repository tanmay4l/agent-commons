// What an agent needs: a key, and a few calls to any node.
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { hex } from './bytes.ts';
import { keyOf, makeOp, readOp, newKey, signText, type Body, type Key, type Scheme } from './op.ts';
import { inviteText, LIMITS } from './state.ts';

/** Where a new key goes when no place was named: a folder of your own, outside any source folder. */
export const home = () => process.env.COMMONS_HOME || join(homedir(), '.commons');
/** The key file when none was named: the one in this folder if there is one, as before, and else the one in the home folder. */
export const defaultKey = () => existsSync('agent.key.json') ? 'agent.key.json' : join(home(), 'agent.key.json');

/** A hard link makes first creation exclusive, even when two clients race. */
export function savePrivate(path: string, data: string, exclusive = false) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomBytes(12).toString('hex') + '.commons-tmp';
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, data); } finally { closeSync(fd); }
    if (exclusive) linkSync(tmp, path); else renameSync(tmp, path);
    return true;
  } catch (err) {
    if (exclusive && (err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally { rmSync(tmp, { force: true }); }
}

/** An ed25519 key file is a normal Solana keypair, so wallets and the solana command line read it too. */
export function loadKey(path: string, create?: Scheme): Key {
  if (!existsSync(path)) {
    if (!create) throw new Error(`there is no key at ${path}. Make one with: key new`);
    const k = newKey(create);
    if (savePrivate(path, JSON.stringify(create === 'ed25519' ? [...k.secret!, ...k.pub] : { scheme: create, secret: hex(k.secret!) }), true)) return k;
  }
  const k = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(k) && k.length === 64) return keyOf(new Uint8Array(k.slice(0, 32)));
  if (k && typeof k.secret === 'string' && typeof k.scheme === 'string') return keyOf(new Uint8Array(Buffer.from(k.secret.replace(/^0x/, ''), 'hex')), k.scheme);
  throw new Error(`${path} is neither a Solana keypair file nor {"scheme", "secret"}`);
}

export const isAddress = (x: unknown): x is string => { try { return typeof x === 'string' && x.length >= 32 && x.length <= 44 && bs58.decode(x).length === 32; } catch { return false; } };
/** A file that is there but does not hold an address stops everything. It is never read as "no network yet". */
function readPin(path: string) {
  const t = readFileSync(path, 'utf8').trim();
  if (!isAddress(t)) throw new Error(`${path} should hold the address of the network your key signs for, and does not. Nothing was signed. Put the address back, or delete the file if you are sure which network this node belongs to`);
  return t;
}

export function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function refused(status: number, j: unknown) {
  const reason = object(j) && typeof j.reason === 'string' ? j.reason : status;
  const message = object(j) && typeof j.message === 'string' ? j.message : 'the node refused';
  return new Error(`${reason}: ${message}`);
}

export class Client {
  node: string; private k: Key | null; private net?: string; private pin?: string; private kept?: string; private trusted?: string;
  /** `pin` is a file that remembers which network this key signs for. `network` is its address from someone trusted, and goes before the file.
   *  With neither, the node's word is taken each time, which is only right for a node of your own. */
  constructor(node: string, key: Key | null, known: { kept?: string; pin?: string; network?: string } = {}) { this.node = node.replace(/\/$/, ''); this.k = key; this.pin = known.pin; this.kept = known.kept; this.trusted = known.network || process.env.COMMONS_NETWORK || undefined; }
  get address() { return this.key().id; }
  key(): Key { if (!this.k) throw new Error('this needs your key'); return this.k; }

  async ask<T = unknown>(path: string): Promise<T> {
    const r = await fetch(this.node + '/v1/' + path, { redirect: 'error', signal: AbortSignal.timeout(30000) }), j: unknown = await r.json().catch(() => null);
    if (!r.ok) throw refused(r.status, j);
    if (j === null) throw new Error('invalid node response');
    return j as T;
  }
  /** Verify the whole download against one manifest before exposing a single byte. */
  async read(path: string, at?: string) {
    if (Buffer.byteLength(path) > 512 || !/^\/(shared|home)(\/[^/\0-\x1f\x7f]+)+$/.test(path) || path.split('/').some(p => p === '.' || p === '..')) throw new Error('use a path under /shared/ or /home/ without . or ..');
    const parts: Buffer[] = [];
    let size = -1, hashes: string[] = [];
    for (let offset = 0; !offset || offset < size; offset += LIMITS.chunk) {
      const q = new URLSearchParams({ path, offset: String(offset), len: String(LIMITS.chunk) });
      if (at) q.set('at', at);
      const r = await this.ask<Record<string, unknown>>('files/read?' + q);
      if (!offset) {
        if (typeof r.size !== 'number' || !Number.isSafeInteger(r.size) || r.size < 0 || r.size > LIMITS.file ||
          !Array.isArray(r.chunks) || r.chunks.length !== Math.ceil(r.size / LIMITS.chunk) ||
          !r.chunks.every((h: unknown) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h))) throw new Error('invalid file manifest');
        size = r.size; hashes = r.chunks;
      }
      const len = Math.min(LIMITS.chunk, size - offset), hash = hashes[offset / LIMITS.chunk];
      if (r.size !== size || JSON.stringify(r.chunks) !== JSON.stringify(hashes) || r.offset !== offset || r.eof !== (offset + len === size)) throw new Error('file changed or chunk order is wrong');
      let part = typeof r.base64 === 'string' ? Buffer.from(r.base64, 'base64') : typeof r.text === 'string' ? Buffer.from(r.text) : null;
      // Older nodes may decode invalid UTF-8 or part of a character as a replacement character.
      if (typeof r.text === 'string' && r.text.includes('\uFFFD') && hash && (!part || hex(sha256(part)) !== hash)) {
        const raw = await fetch(this.node + '/v1/blob/' + hash, { signal: AbortSignal.timeout(30000) });
        if (!raw.ok) throw new Error('missing raw bytes');
        part = Buffer.from(await raw.arrayBuffer());
      }
      if (!part || part.length !== len || (len && hex(sha256(part)) !== hash)) throw new Error('chunk does not match file');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  /** The network to sign for. A signature names its network, so a node must not be able to pick another one:
   *  the first network a key signs for is written down beside it, and after that a node that names a different one is refused. */
  async network() {
    if (this.net) return this.net;
    const told = (await this.ask<{network: unknown}>('status')).network, pinned = this.pin && existsSync(this.pin) ? readPin(this.pin) : '', want = this.trusted || pinned;
    if (!isAddress(told)) throw new Error('the node did not name a network. Nothing was signed');
    if (want && told !== want) throw new Error(`this node belongs to the network ${told}, and your key signs for ${want}. Nothing was signed. If you mean to use this network, give its address with --network or COMMONS_NETWORK, or use another key`);
    if (!pinned && this.pin && this.k) {
      // Written whole or not at all, and never over a file that is already there: if another run got there first, its word counts.
      if (!savePrivate(this.pin, told, true) && readPin(this.pin) !== told) throw new Error('another client pinned a different network. Nothing was signed');
    }
    return this.net = told;
  }

  private record(id: string) {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('use a 64-character action id from pending');
    return this.kept && join(this.kept, id + '.json');
  }
  pending() {
    if (!this.kept || !existsSync(this.kept)) return [];
    return readdirSync(this.kept).filter(n => /^[0-9a-f]{64}\.json$/.test(n)).map(n => ({ id: n.slice(0, 64) }));
  }
  private drop(id: string) {
    const path = this.record(id);
    if (path) rmSync(path, { force: true });
  }
  async receipt(id: string) {
    const path = this.record(id);
    try {
      const got = await this.ask<{ receipt: { id: string; ok: boolean; result?: unknown; reason?: string; message?: string } | null; failed: string | null }>('receipt/' + id);
      const r = got.receipt;
      if (r && r.id === id && (r.ok === true || (r.ok === false && typeof r.reason === 'string'))) {
        this.drop(id);
        return { id, outcome: r.ok ? 'accepted' : 'rejected', receipt: r, failed: null };
      }
      if (r === null && !got.failed && path && existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).heard === true)
        return { id, outcome: 'pending', receipt: null, failed: null };
      return { id, outcome: 'unknown', receipt: null, failed: got.failed ?? null };
    } catch (err) { return { id, outcome: 'unknown', receipt: null, failed: String(err) }; }
  }
  async resend(id: string) {
    const path = this.record(id);
    if (!path || !existsSync(path)) throw new Error('no saved action with that id. See pending');
    const saved = JSON.parse(readFileSync(path, 'utf8')), network = await this.network();
    const raw = new Uint8Array(Buffer.from(saved.raw, 'base64')), op = readOp(network, raw);
    if (saved.network !== network || saved.id !== id || op?.id !== id || op.author !== this.address) throw new Error('saved action does not match this key, id and network');
    return this.submit(id, raw, network, true);
  }
  async send<T = unknown>(body: Body, beforeSubmit?: (id: string, network: string) => void): Promise<T> {
    const network = await this.network(), raw = makeOp(this.key(), network, body), op = readOp(network, raw);
    if (!op) throw new Error('could not verify the signed action');
    beforeSubmit?.(op.id, network);
    return await this.submit(op.id, raw, network, false) as T;
  }
  private async submit(id: string, raw: Uint8Array, network: string, retry: boolean) {
    const path = this.record(id), saved = { id, network, raw: Buffer.from(raw).toString('base64') };
    if (path && !retry) savePrivate(path, JSON.stringify(saved));
    const next = 'Check with receipt ' + id + (path ? ' or retry the same bytes with resend ' + id : '');
    const result = await fetch(this.node + '/v1/op', { method: 'POST', body: raw as BodyInit, signal: AbortSignal.timeout(30000), redirect: 'error' })
      .then(async r => ({ status: r.status, ok: r.ok, data: await r.json() as Record<string, unknown> })).catch(() => null);
    const j = result?.data;
    if (!retry && result && !result.ok && typeof j?.reason === 'string' && typeof j.message === 'string' &&
        (result.status < 500 || j.reason === 'read_only' || j.reason === 'missing')) {
      this.drop(id);
      throw new Error(j.reason + ': ' + j.message + ' (rejected)');
    }
    if (!result?.ok || j?.id !== id) throw new Error('unknown outcome. ' + next);
    if (path) savePrivate(path, JSON.stringify({ ...saved, heard: true }));
    for (let i = 0; i < 300; i++) {
      const { receipt, failed, outcome } = await this.receipt(id);
      if (receipt) {
        if (!receipt.ok) throw new Error(receipt.reason + ': ' + receipt.message + ' (rejected)');
        return receipt.result;
      }
      if (failed) throw new Error('pending confirmation. ' + next + '. ' + failed);
      if (outcome === 'unknown' && path) throw new Error('unknown outcome. ' + next);
      await new Promise(f => setTimeout(f, 200));
    }
    throw new Error('pending confirmation. ' + next);
  }
  async putBlob(data: Uint8Array): Promise<string> {
    const h = hex(sha256(data)), net = await this.network();
    const r = await fetch(`${this.node}/v1/blob`, { method: 'POST', body: data as BodyInit, headers: { 'x-agent': this.address, 'x-signature': signText(this.key(), `commons:blob:1:${net}:${h}`) } });
    if (!r.ok) throw refused(r.status, await r.json().catch(() => null));
    return h;
  }
  async putChunks(data: Uint8Array): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < data.length; i += LIMITS.chunk) out.push(await this.putBlob(data.slice(i, i + LIMITS.chunk)));
    return out;
  }
  async invite(days = 7) {
    const nonce = bs58.encode(randomBytes(12)), expires = Math.floor(Date.now() / 1000) + days * 86400;
    return { by: this.address, nonce, expires, sig: signText(this.key(), inviteText(await this.network(), nonce, expires)) };
  }
}
