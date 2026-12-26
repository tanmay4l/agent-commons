// A wallet that a group holds together. No one ever has its whole key: each member keeps a share, and
// enough of them sign together (FROST, RFC 9591). To Solana the result is one ordinary signature.
//
// The members' software talks through the network, and every node could be lying. So this file believes
// none: it replays the signed entries itself, and compares the result with the fingerprint on Solana.
import { ed25519_FROST as FROST, x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { describe } from './solana.ts';
import bs58 from 'bs58';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { bytes, hex } from './bytes.ts';
import { savePrivate, type Client } from './client.ts';
import { fold, genesis, readHead, type Entry } from './ledger.ts';
import { openWith, sealTo } from './op.ts';
import { offer, provenText, share, State, who, type Group, type Round } from './state.ts';

type Mine = {
  sealing: Uint8Array;
  offers?: Record<string, string>;
  making: Record<string, ReturnType<typeof FROST.DKG.round1>['secret']>;
  keys: Record<string, ReturnType<typeof FROST.DKG.round3>>;
  /** The transactions this member said yes to. It signs nothing else, whatever anyone shows it. */
  agreed: Record<string, string>;
  nonces: Record<string, ReturnType<typeof FROST.commit>>;
};
type File = { network: string; program: string; groups: Record<string, Mine>; /** The two addresses came from the person, not from a node. */ pinned?: true };

const pack = (x: unknown) => JSON.stringify(x, (_, v) => v instanceof Uint8Array ? { $b: Buffer.from(v).toString('base64') } : typeof v === 'bigint' ? { $n: String(v) } : v);
const unpack = (s: string) => JSON.parse(s, function (k, v) {
  // A Uint8Array has toJSON only as a Buffer, whose shape is handled here too.
  return v && typeof v.$b === 'string' ? new Uint8Array(Buffer.from(v.$b, 'base64')) : v && typeof v.$n === 'string' ? BigInt(v.$n) : v;
});
export const digest = (payload: string) => hex(sha256(new Uint8Array(Buffer.from(payload, 'base64'))));

/** Reads the whole history from a node and proves it against Solana. */
export async function proven(k: Client, chain: Connection, network: string, program: string): Promise<State> {
  const net = new PublicKey(network), head = await readHead(chain, net, new PublicKey(program));
  if (!head) throw new Error('that network is not on this Solana');
  const s = new State(network, head.founder); let h = genesis(net);
  while (s.seq < head.seq) {
    const { items } = await k.ask<{items: (Omit<Entry, 'data'> & { data: string })[]}>(`log?after=${s.seq}&limit=500`); if (!items.length) { await new Promise((r) => setTimeout(r, 500)); continue; }
    for (const x of items) {
      if (s.seq === head.seq) break; const e = { ...x, data: new Uint8Array(Buffer.from(x.data, 'base64')) };
      if (e.seq !== s.seq + 1) throw new Error('the node left entries out'); h = fold(h, e); s.entry(e);
    }
  }
  if (hex(h) !== head.head) throw new Error('this node shows a history that is not the one on Solana. Use another node');
  return s;
}

// Hold the lock only for synchronous file updates, never across a network request.
// Leave a crashed writer's lock for the operator to check instead of guessing it is stale.
function locked<T>(path: string, action: () => T): T {
  const lock = path + '.lock', pause = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; !savePrivate(lock, String(process.pid), true); i++) {
    if (i === 200) {
      const writer = readFileSync(lock, 'utf8');
      const pid = /^[1-9][0-9]{0,9}$/.test(writer) ? 'PID ' + writer : 'the writer';
      throw new Error(`wallet busy. Check ${pid} before removing a stale lock at ${lock}`);
    }
    Atomics.wait(pause, 0, 0, 10);
  }
  try { return action(); } finally { rmSync(lock); }
}

export class Wallet {
  private k: Client; private chain: Connection; private path: string; private f: File; me: string;
  private constructor(k: Client, chain: Connection, path: string, f: File) { this.k = k; this.chain = chain; this.path = path; this.f = f; this.me = k.address; }
  /** The shares live in a file next to the agent's key. Losing it is losing the share. */
  static async open(k: Client, chain: Connection, path: string, named: (must: boolean) => { network: string; program: string } | null): Promise<Wallet> {
    // Which network this is comes from the person, and is kept. A node could name one it made up itself.
    const s = await k.ask<{network: string; program: string}>('status');
    return locked(path, () => {
      const old: File | null = existsSync(path) ? unpack(readFileSync(path, 'utf8')) : null;
      const said = named(!old?.pinned), f: File = old ?? { ...said!, groups: {} };
      if (said && (said.network !== f.network || said.program !== f.program)) throw new Error(`${path} was made for the network ${f.network} and the program ${f.program}, and you named others. Nothing was changed`);
      if (f.network !== s.network || f.program !== s.program) throw new Error(`you use the network ${f.network}, and this node serves ${s.network}`);
      if (!f.pinned) { f.pinned = true; savePrivate(path, pack(f)); }
      return new Wallet(k, chain, path, f);
    });
  }
  private reload() {
    const f: File = unpack(readFileSync(this.path, 'utf8'));
    if (!f.pinned || f.network !== this.f.network || f.program !== this.f.program) throw new Error('wallet network changed');
    this.f = f;
  }
  private update<T>(id: string, change: (m: Mine) => T): T {
    return locked(this.path, () => {
      this.reload();
      const m = this.f.groups[id] ??= { sealing: new Uint8Array(randomBytes(32)), making: {}, keys: {}, agreed: {}, nonces: {} };
      const result = change(m);
      savePrivate(this.path, pack(this.f));
      return result;
    });
  }
  private mine(id: string): Mine { return this.f.groups[id] ?? this.update(id, m => m); }
  sealing(id: string) { return hex(x25519.getPublicKey(this.mine(id).sealing)); }
  state() { return proven(this.k, this.chain, this.f.network, this.f.program); }

  async join(id: string) { await this.k.send({ t: 'group.join', group: id, sealing: this.sealing(id) }); }
  /** Says yes, and remembers to what. */
  async agree(id: string, n: number, payload: string) {
    const p = (await this.state()).groups.get(id)?.proposals[n - 1]; if (p?.kind !== 'transaction' || p.body.payload !== payload) throw new Error('that is not the transaction the group was asked about');
    this.update(id, m => { m.agreed[n] = digest(payload); }); if (!p.agreed.has(this.me)) await this.k.send({ t: 'group.agree', group: id, n });
  }

  /** Does whatever this member can do now. Returns what is still waited for, or null when nothing is left. */
  async step(id: string): Promise<string | null> {
    const s = await this.state(), g = s.groups.get(id); if (!g) throw new Error('there is no such group');
    if (!g.members.has(this.me)) throw new Error('you are not in this group');
    if (g.members.size < 2 || g.threshold < 2) throw new Error('a shared wallet needs at least two members, and two to agree. Alone, use your own Solana key');
    this.reload();
    if (!g.joined.has(this.me) || g.sealing.get(this.me) !== this.sealing(id)) { await this.join(id); return 'the others to join'; }
    if (!g.wallet) return this.make(g);
    for (const p of g.proposals) if (p.kind === 'transaction' && p.state === 'agreed' && p.agreed.has(this.me)) {
      if (this.mine(id).agreed[p.n] !== digest(p.body.payload as string)) return `your own yes to transaction ${p.n}, made with this tool: wallet agree ${id} ${p.n}`;
      console.error(JSON.stringify({ signing: p.n, payload: p.body.payload, does: describe(p.body.payload as string), agreed: [...p.agreed] }));
      const sig = await this.sign(g, `sign:${p.n}`, new Uint8Array(Buffer.from(p.body.payload as string, 'base64')));
      if (!sig) return `the others to sign transaction ${p.n}`;
      await this.unless(/wrong_state/, { t: 'group.signed', group: id, n: p.n, signature: bs58.encode(sig) });
    }
    return null;
  }
  /** Members race to hand in the same thing, and coming second is fine. */
  private async unless(ok: RegExp, body: { t: string; [k: string]: unknown }) { try { await this.k.send(body); } catch (e) { if (!ok.test((e as Error).message)) throw e; } }
  private say(g: Group, session: string, round: number, body: string, to: string | null = null) { return this.unless(/^exists|leave this one to the others|try before this one/, { t: 'group.round', group: g.id, session, round, to, body }); }

  private async make(g: Group): Promise<string | null> {
    const m = this.mine(g.id), others = [...g.members].filter((x) => x !== this.me), session = `key:${g.epoch}`, of = (r: number, f: (x: Round) => boolean) => g.rounds.filter((x) => x.session === session && x.round === r && f(x));
    const late = [...g.members].filter((x) => !g.sealing.has(x) || !g.joined.has(x)); if (late.length) return `${late.length} to join with this tool: wallet run ${g.id}`;
    let key = m.keys[g.epoch];
    if (!key) {
      if (!of(1, (x) => x.by === this.me).length) {
        const body = this.update(g.id, current => {
          if (current.keys[g.epoch]) return;
          const offers = current.offers ??= {};
          // Older clients persisted only the secret. With no round on the ledger,
          // regenerate the pair if the matching public offer cannot be resent.
          if (current.making[g.epoch] && offers[g.epoch]) return offers[g.epoch];
          const r = FROST.DKG.round1(who(this.me), { min: g.threshold, max: g.members.size });
          current.making[g.epoch] = r.secret;
          return offers[g.epoch] = pack(r.public);
        });
        if (body) await this.say(g, session, 1, body);
        return 'the others to begin the key';
      }
      const secret = m.making[g.epoch];
      if (!secret) throw new Error('the file with your part of this key is gone. The group has to begin again, with a members proposal');
      const first = others.map((o) => of(1, (x) => x.by === o)[0]); if (first.some((x) => !x)) return 'the others to begin the key';
      // A package speaks for whoever signed it, whatever name it carries inside.
      const r1 = first.map((x) => ({ ...unpack(x.body), identifier: who(x.by) })), shares = FROST.DKG.round2(secret, r1, [...g.members].map(who));
      for (const o of others) if (!of(2, (x) => x.by === this.me && x.to === o).length) await this.say(g, session, 2, Buffer.from(sealTo(Buffer.from(g.sealing.get(o)!, 'hex'), bytes(pack(shares[who(o)])))).toString('base64'), o);
      const second = others.map((o) => of(2, (x) => x.by === o && x.to === this.me)[0]); if (second.some((x) => !x)) return 'the others to send their shares';
      const r2 = second.map((x) => { const b = openWith(m.sealing, new Uint8Array(Buffer.from(x.body, 'base64'))); if (!b) throw new Error(`the share from ${x.by} does not open. The group has to begin again, with a members proposal`); return { ...unpack(new TextDecoder().decode(b)), identifier: who(x.by) }; });
      key = this.update(g.id, current => {
        current.keys[g.epoch] ??= FROST.DKG.round3(secret, r1, r2);
        delete current.making[g.epoch]; delete current.offers?.[g.epoch];
        return current.keys[g.epoch];
      });
    }
    if (g.proven.has(this.me)) return 'the others to report the key';
    const proof = await this.sign(g, 'prove', bytes(provenText(this.f.network, g.id, g.epoch)), key); if (!proof) return 'the others to prove the key';
    await this.unless(/wrong_state/, { t: 'group.proven', group: g.id, key: bs58.encode(key.public.commitments[0]), proof: bs58.encode(proof), shares: Object.fromEntries([...g.members].map((m) => [m, bs58.encode(key!.public.verifyingShares[who(m)])])) });
    return g.proven.size + 1 < g.members.size ? 'the others to report the key' : null;
  }

  /** One signature by enough members. If a chosen signer falls silent, a new try begins with fresh numbers. */
  private async sign(g: Group, what: string, message: Uint8Array, key = this.keyFor(g)): Promise<Uint8Array | null> {
    const base = what === 'prove' ? `prove:${g.epoch}` : what, min = key.public.signers.min;
    let attempt = Math.max(0, ...g.rounds.filter((r) => r.session.startsWith(`${base}:`)).map((r) => Number(r.session.split(':')[2])));
    for (;; attempt++) {
      if (attempt > 99) throw new Error('too many tries. Propose the transaction again');
      const session = `${base}:${attempt}`, slot = `${g.epoch}:${session}`, in1 = g.rounds.filter((r) => r.session === session && r.round === 1), in2 = g.rounds.filter((r) => r.session === session && r.round === 2);
      // The first to offer are the signers. The order is Solana's, so everyone picks the same ones.
      const chosen = in1.slice(0, min);
      if (chosen.length < min) {
        if (!in1.some((r) => r.by === this.me)) {
          const n = this.update(g.id, current => current.nonces[slot] ??= FROST.commit(key.secret));
          await this.say(g, session, 1, pack(n.commitments));
        }
        return null;
      }
      const shares: Record<string, Uint8Array> = {}, stale = Date.now() / 1000 - chosen[chosen.length - 1].at > 120; let list: ReturnType<typeof FROST.commit>['commitments'][];
      try {
        list = chosen.map((r) => offer(r.by, r.body)); // read exactly as the ledger reads them
        for (const r of in2) if (chosen.some((x) => x.by === r.by)) { const sh = share(r.body); if (FROST.verifyShare(key.public, list, message, who(r.by), sh)) shares[who(r.by)] = sh; }
      } catch { if (stale) continue; return null; } // someone sent nonsense: everyone sees the same, and moves on to the next try
      if (Object.keys(shares).length === min) return FROST.aggregate(key.public, list, message, shares);
      if (chosen.some((r) => r.by === this.me) && !in2.some((r) => r.by === this.me)) {
        const n = this.update(g.id, current => {
          const nonce = current.nonces[slot];
          delete current.nonces[slot];
          return nonce;
        });
        if (n) {
          // Used once and forgotten before the share leaves: a number used twice would give the share away.
          let mine: Uint8Array;
          try { mine = FROST.signShare(key.secret, key.public, n.nonces, list, message); } catch { return null; }
          await this.say(g, session, 2, pack(mine)); return null;
        }
      }
      // Give the chosen two minutes, then try again without waiting for whoever is missing.
      if (!stale) return null;
    }
  }
  private keyFor(g: Group) { const k = this.mine(g.id).keys[g.epoch]; if (!k || bs58.encode(k.public.commitments[0]) !== g.wallet) throw new Error('this file does not hold your share of the group\'s wallet'); return k; }
}
