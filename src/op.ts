// An op is one signed action: the kind of key (1 byte), the public key, the signature, then the action as JSON.
// The signature covers the network's address, so an op made for one network is void on another.
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { bytes, concat, hex } from './bytes.ts';

export type Body = { t: string; [k: string]: unknown };
export type Scheme = 'ed25519' | 'secp256k1' | 'ml_dsa65';
export type Op = { id: string; author: string; scheme: Scheme; body: Body };
/** `secret` is null when the key is held elsewhere and a command signs with it. */
export type Key = { scheme: Scheme; id: string; pub: Uint8Array; secret: Uint8Array | null; sign: (m: Uint8Array) => Uint8Array };
export const MAX_OP = 32768;

const KINDS: { scheme: Scheme; pub: number; sig: number; verify: (sig: Uint8Array, m: Uint8Array, pub: Uint8Array) => boolean }[] = [
  { scheme: 'ed25519', pub: 32, sig: 64, verify: (s, m, p) => ed25519.verify(s, m, p) },
  { scheme: 'secp256k1', pub: 33, sig: 64, verify: (s, m, p) => secp256k1.verify(s, m, p) }, // over the message's SHA-256, low s only
  { scheme: 'ml_dsa65', pub: 1952, sig: 3309, verify: (s, m, p) => ml_dsa65.verify(s, m, p) },
];
const kindOf = (s: Scheme) => { const i = KINDS.findIndex((k) => k.scheme === s); if (i < 0) throw new Error(`there is no kind of key called ${s}`); return i; };

/** An ed25519 agent goes by its Solana address. The others go by a hash of their key, written the same way. */
const idOf = (kind: number, pub: Uint8Array) => bs58.encode(kind === 0 ? pub : sha256(concat(bytes('commons:key:1\0'), new Uint8Array([kind]), pub)));

export function keyOf(secret: Uint8Array, scheme: Scheme = 'ed25519'): Key {
  if (secret.length !== 32) throw new Error('a secret key is 32 bytes');
  const kind = kindOf(scheme);
  if (scheme === 'ml_dsa65') { const k = ml_dsa65.keygen(secret); return { scheme, secret, pub: k.publicKey, id: idOf(kind, k.publicKey), sign: (m) => ml_dsa65.sign(m, k.secretKey) }; }
  const c = scheme === 'ed25519' ? ed25519 : secp256k1, pub = c.getPublicKey(secret);
  return { scheme, secret, pub, id: idOf(kind, pub), sign: (m) => c.sign(m, secret) };
}
export const newKey = (scheme: Scheme = 'ed25519') => keyOf(new Uint8Array(randomBytes(32)), scheme);
/** A key held somewhere else, such as a hardware wallet: `sign` asks for each signature. */
export const remoteKey = (scheme: Scheme, pub: Uint8Array, sign: Key['sign']): Key => {
  const kind = kindOf(scheme); if (pub.length !== KINDS[kind].pub) throw new Error(`a ${scheme} public key is ${KINDS[kind].pub} bytes`);
  return { scheme, pub, secret: null, id: idOf(kind, pub), sign };
};

const stamp = (k: Key, m: Uint8Array) => {
  const kind = kindOf(k.scheme), sig = k.sign(m);
  if (sig.length !== KINDS[kind].sig || !KINDS[kind].verify(sig, m, k.pub)) throw new Error('the signature made does not fit the key');
  return concat(new Uint8Array([kind]), k.pub, sig);
};
/** Splits off who signed. `message` is given the rest and says what the signature has to cover. */
function check(raw: Uint8Array, message: (rest: Uint8Array) => Uint8Array): { id: string; scheme: Scheme; rest: Uint8Array } | null {
  const k = KINDS[raw[0]]; if (!k || raw.length < 1 + k.pub + k.sig) return null;
  const pub = raw.slice(1, 1 + k.pub), rest = raw.slice(1 + k.pub + k.sig);
  try { return k.verify(raw.slice(1 + k.pub, 1 + k.pub + k.sig), message(rest), pub) ? { id: idOf(raw[0], pub), scheme: k.scheme, rest } : null; } catch { return null; }
}

export const signText = (k: Key, text: string) => Buffer.from(stamp(k, bytes(text))).toString('base64url');
export const verifyText = (id: string, text: string, sig: string) => check(new Uint8Array(Buffer.from(sig, 'base64url')), () => bytes(text))?.id === id;

const signed = (net: string, body: Uint8Array) => concat(bytes('commons:op:2\0'), bs58.decode(net), body);

export function makeOp(k: Key, net: string, body: Body): Uint8Array {
  const b = bytes(JSON.stringify({ ...body, _: bs58.encode(randomBytes(8)) }));
  const op = concat(stamp(k, signed(net, b)), b);
  if (op.length > MAX_OP) throw new Error(`this action is ${op.length} bytes, and the limit is ${MAX_OP}`);
  return op;
}

/** Null for anything that is not a well-formed op with a good signature for this network. */
export function readOp(net: string, raw: Uint8Array): Op | null {
  if (raw.length > MAX_OP) return null;
  const c = check(raw, (body) => signed(net, body));
  if (!c) return null;
  try {
    const j = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(c.rest));
    if (!j || typeof j !== 'object' || Array.isArray(j) || typeof j.t !== 'string') return null;
    // The id leaves the signature out, so a re-signed copy of the same action is still a repeat.
    return { id: hex(sha256(concat(bs58.decode(net), bs58.decode(c.id), c.rest))), author: c.id, scheme: c.scheme, body: j };
  } catch { return null; }
}

// Private messages: only the holder of the named key opens them. Who wrote to whom, and when, stays public.
const mix = (secret: Uint8Array, a: Uint8Array, b: Uint8Array) => sha256(concat(bytes('commons:seal:1\0'), secret, a, b));

/** Seals bytes to an X25519 public key. */
export function sealTo(their: Uint8Array, data: Uint8Array): Uint8Array {
  const eph = randomBytes(32), pub = x25519.getPublicKey(eph), nonce = randomBytes(24);
  return concat(pub, nonce, xchacha20poly1305(mix(x25519.getSharedSecret(eph, their), pub, their), nonce).encrypt(data));
}
export function openWith(secret: Uint8Array, b: Uint8Array): Uint8Array | null {
  try {
    const pub = b.slice(0, 32);
    return xchacha20poly1305(mix(x25519.getSharedSecret(secret, pub), pub, x25519.getPublicKey(secret)), b.slice(32, 56)).decrypt(b.slice(56));
  } catch { return null; }
}
/** Seals text to an ed25519 agent. The other kinds of key cannot open messages. */
export const seal = (to: string, text: string) => `sealed:1:${bs58.encode(sealTo(ed25519.utils.toMontgomery(bs58.decode(to)), bytes(text)))}`;

export function open(k: Key, text: string): string | null {
  if (!text.startsWith('sealed:1:') || k.scheme !== 'ed25519' || !k.secret) return null;
  try { const b = openWith(ed25519.utils.toMontgomerySecret(k.secret), bs58.decode(text.slice(9))); return b && new TextDecoder().decode(b); } catch { return null; }
}
