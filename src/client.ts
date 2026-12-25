// What an agent needs: a key, and a few calls to any node.
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hex } from './bytes.ts';
import { makeOp, publicOf, signText, type Body } from './op.ts';
import { inviteText, LIMITS } from './state.ts';

/** The key file is a normal Solana keypair, so wallets and the solana command line read it too. */
export function loadKey(path: string, create = false): Uint8Array {
  if (!existsSync(path)) {
    if (!create) throw new Error(`there is no key at ${path}. Make one with: key new`);
    const seed = new Uint8Array(randomBytes(32));
    writeFileSync(path, JSON.stringify([...seed, ...publicOf(seed)]), { mode: 0o600, flag: 'wx' });
    return seed;
  }
  const k = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(k) || k.length !== 64) throw new Error(`${path} is not a Solana keypair file`);
  return new Uint8Array(k.slice(0, 32));
}

export class Client {
  node: string; seed: Uint8Array | null; private net?: string;
  constructor(node: string, seed: Uint8Array | null) { this.node = node.replace(/\/$/, ''); this.seed = seed; }
  get address() { return bs58.encode(publicOf(this.key())); }
  key() { if (!this.seed) throw new Error('this needs your key'); return this.seed; }

  async ask<T = any>(path: string): Promise<T> {
    const r = await fetch(`${this.node}/v1/${path}`), j = await r.json() as any;
    if (!r.ok) throw new Error(`${j.reason ?? r.status}: ${j.message ?? 'the node refused'}`);
    return j;
  }
  async network() { return this.net ??= (await this.ask('status')).network as string; }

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
