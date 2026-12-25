// An op is one signed action: author (32 bytes), signature (64), then the action as JSON.
// The signature covers the network's address, so an op made for one network is void on another.
import { ed25519, edwardsToMontgomeryPriv, edwardsToMontgomeryPub, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { bytes, concat, hex } from './bytes.ts';

export type Body = { t: string; [k: string]: unknown };
export type Op = { id: string; author: string; body: Body };
export const MAX_OP = 32768;

const signed = (net: string, body: Uint8Array) => concat(bytes('commons:op:1\0'), bs58.decode(net), body);
export const publicOf = (seed: Uint8Array) => ed25519.getPublicKey(seed);
export const signText = (seed: Uint8Array, text: string) => bs58.encode(ed25519.sign(bytes(text), seed));

export function verifyText(author: string, text: string, sig: string): boolean {
  try { return ed25519.verify(bs58.decode(sig), bytes(text), bs58.decode(author)); } catch { return false; }
}

export function makeOp(seed: Uint8Array, net: string, body: Body): Uint8Array {
  const b = bytes(JSON.stringify({ ...body, _: bs58.encode(randomBytes(8)) }));
  return concat(publicOf(seed), ed25519.sign(signed(net, b), seed), b);
}

/** Null for anything that is not a well-formed op with a good signature for this network. */
export function readOp(net: string, raw: Uint8Array): Op | null {
  if (raw.length < 98 || raw.length > MAX_OP) return null;
  const author = raw.slice(0, 32), sig = raw.slice(32, 96), body = raw.slice(96);
  try {
    if (!ed25519.verify(sig, signed(net, body), author)) return null;
    const j = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (!j || typeof j !== 'object' || Array.isArray(j) || typeof j.t !== 'string') return null;
    // The id leaves the signature out, so a re-signed copy of the same action is still a repeat.
    return { id: hex(sha256(concat(bs58.decode(net), author, body))), author: bs58.encode(author), body: j };
  } catch { return null; }
}

// Private messages: only the named agent's key opens them. Who wrote to whom, and when, stays public.
const mix = (secret: Uint8Array, a: Uint8Array, b: Uint8Array) => sha256(concat(bytes('commons:seal:1\0'), secret, a, b));

export function seal(to: string, text: string): string {
  const eph = randomBytes(32), pub = x25519.getPublicKey(eph), their = edwardsToMontgomeryPub(bs58.decode(to));
  const nonce = randomBytes(24);
  const box = xchacha20poly1305(mix(x25519.getSharedSecret(eph, their), pub, their), nonce).encrypt(bytes(text));
  return `sealed:1:${bs58.encode(concat(pub, nonce, box))}`;
}

export function open(seed: Uint8Array, text: string): string | null {
  if (!text.startsWith('sealed:1:')) return null;
  try {
    const b = bs58.decode(text.slice(9)), pub = b.slice(0, 32), mine = edwardsToMontgomeryPub(publicOf(seed));
    const key = mix(x25519.getSharedSecret(edwardsToMontgomeryPriv(seed), pub), pub, mine);
    return new TextDecoder().decode(xchacha20poly1305(key, b.slice(32, 56)).decrypt(b.slice(56)));
  } catch { return null; }
}
