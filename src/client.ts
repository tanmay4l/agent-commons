// What an agent needs: a key, and a few calls to any node.
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hex } from './bytes.ts';
import { keyOf, makeOp, newKey, signText, type Body, type Key, type Scheme } from './op.ts';
import { inviteText, LIMITS } from './state.ts';

/** An ed25519 key file is a normal Solana keypair, so wallets and the solana command line read it too. */
export function loadKey(path: string, create?: Scheme): Key {
  if (!existsSync(path)) {
    if (!create) throw new Error(`there is no key at ${path}. Make one with: key new`);
    const k = newKey(create);
    writeFileSync(path, JSON.stringify(create === 'ed25519' ? [...k.secret!, ...k.pub] : { scheme: create, secret: hex(k.secret!) }), { mode: 0o600, flag: 'wx' });
    return k;
  }
  const k = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(k) && k.length === 64) return keyOf(new Uint8Array(k.slice(0, 32)));
  if (k && typeof k.secret === 'string' && typeof k.scheme === 'string') return keyOf(new Uint8Array(Buffer.from(k.secret.replace(/^0x/, ''), 'hex')), k.scheme);
  throw new Error(`${path} is neither a Solana keypair file nor {"scheme", "secret"}`);
}

const isAddress = (x: unknown) => { try { return typeof x === 'string' && bs58.decode(x).length === 32; } catch { return false; } };
/** A file that is there but does not hold an address stops everything. It is never read as "no network yet". */
function readPin(path: string) {
  const t = readFileSync(path, 'utf8').trim();
  if (!isAddress(t)) throw new Error(`${path} should hold the address of the network your key signs for, and does not. Nothing was signed. Put the address back, or delete the file if you are sure which network this node belongs to`);
  return t;
}

export class Client {
  node: string; private k: Key | null; private net?: string; private pin?: string; private trusted?: string;
  /** `pin` is a file that remembers which network this key signs for. `network` is its address from someone trusted, and goes before the file.
   *  With neither, the node's word is taken each time, which is only right for a node of your own. */
  constructor(node: string, key: Key | null, known: { pin?: string; network?: string } = {}) { this.node = node.replace(/\/$/, ''); this.k = key; this.pin = known.pin; this.trusted = known.network || process.env.COMMONS_NETWORK || undefined; }
  get address() { return this.key().id; }
  key(): Key { if (!this.k) throw new Error('this needs your key'); return this.k; }

  async ask<T = any>(path: string): Promise<T> {
    const r = await fetch(`${this.node}/v1/${path}`), j = await r.json() as any;
    if (!r.ok) throw new Error(`${j.reason ?? r.status}: ${j.message ?? 'the node refused'}`);
    return j;
  }
  /** The network to sign for. A signature names its network, so a node must not be able to pick another one:
   *  the first network a key signs for is written down beside it, and after that a node that names a different one is refused. */
  async network() {
    if (this.net) return this.net;
    const told = (await this.ask('status')).network as string, pinned = this.pin && existsSync(this.pin) ? readPin(this.pin) : '', want = this.trusted || pinned;
    if (!isAddress(told)) throw new Error('the node did not name a network. Nothing was signed');
    if (want && told !== want) throw new Error(`this node belongs to the network ${told}, and your key signs for ${want}. Nothing was signed. If you mean to use this network, give its address with --network or COMMONS_NETWORK, or use another key`);
    if (!pinned && this.pin && this.k) {
      // Written whole or not at all, and never over a file that is already there: if another run got there first, its word counts.
      const tmp = `${this.pin}.${process.pid}.${bs58.encode(randomBytes(6))}`; writeFileSync(tmp, told, { mode: 0o600, flag: 'wx' });
      try { linkSync(tmp, this.pin); } catch (x) { if ((x as NodeJS.ErrnoException).code !== 'EEXIST') throw x; if (readPin(this.pin) !== told) throw new Error(`this node belongs to the network ${told}, and your key signs for ${readPin(this.pin)}. Nothing was signed`); } finally { rmSync(tmp, { force: true }); }
    }
    return this.net = told;
  }

  /** Signs an action, sends it, and waits until Solana holds it and the node has applied it. */
  async send<T = any>(body: Body): Promise<T> {
    const raw = makeOp(this.key(), await this.network(), body);
    const r = await fetch(`${this.node}/v1/op`, { method: 'POST', body: raw as BodyInit }), j = await r.json() as any;
    if (!r.ok) throw new Error(`${j.reason}: ${j.message}`);
    for (let i = 0; i < 300; i++) {
      const got = await this.ask(`receipt/${j.id}`);
      if (got.receipt) {
        if (!got.receipt.ok) throw new Error(`${got.receipt.reason}: ${got.receipt.message}`);
        return got.receipt.result as T;
      }
      if (got.failed) throw new Error(`Solana did not take it: ${got.failed}`);
      await new Promise((f) => setTimeout(f, 200));
    }
    throw new Error('no answer yet. Look it up later with: receipt ' + j.id);
  }

  async putBlob(data: Uint8Array): Promise<string> {
    const h = hex(sha256(data)), net = await this.network();
    const r = await fetch(`${this.node}/v1/blob`, { method: 'POST', body: data as BodyInit, headers: { 'x-agent': this.address, 'x-signature': signText(this.key(), `commons:blob:1:${net}:${h}`) } });
    if (!r.ok) { const j = await r.json() as any; throw new Error(`${j.reason}: ${j.message}`); }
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
