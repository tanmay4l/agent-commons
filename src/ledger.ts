// Talking to the Solana program: building entries, sending them, reading them back in order.
import {
  Connection, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { bytes, concat, i64, u16, u64 } from './bytes.ts';

export const MAX_ENTRY = 960; // what fits in one transaction next to its accounts and signature
/** The most the program on Solana takes as one entry. Someone who goes straight to Solana may use all of it, so whatever
 *  judges entries that are already there goes by this one, and never by the smaller size this client chooses to make. */
export const MAX_CHAIN_ENTRY = 1024;
const CHUNK = MAX_ENTRY - 37;

export type Entry = { seq: number; time: number; submitter: string; data: Uint8Array; tx: string };
export type Head = { seq: number; time: number; head: string; founder: string; name: string };

export const networkAddress = (program: PublicKey, founder: PublicKey, name: string) =>
  PublicKey.findProgramAddressSync([Buffer.from('net'), founder.toBuffer(), Buffer.from(name)], program)[0];

export const initIx = (program: PublicKey, founder: PublicKey, name: string) => new TransactionInstruction({
  programId: program,
  keys: [
    { pubkey: founder, isSigner: true, isWritable: true },
    { pubkey: networkAddress(program, founder, name), isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ],
  data: Buffer.concat([Buffer.from([0]), Buffer.from(name)]),
});

export const appendIx = (program: PublicKey, net: PublicKey, submitter: PublicKey, data: Uint8Array) => new TransactionInstruction({
  programId: program,
  keys: [
    { pubkey: submitter, isSigner: true, isWritable: true },
    { pubkey: net, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
  ],
  data: Buffer.concat([Buffer.from([1]), data]),
});

/** An op that fits goes in one entry (kind 0). A longer one is cut into numbered pieces (kind 1). */
export function toEntries(op: Uint8Array): Uint8Array[] {
  if (op.length + 1 <= MAX_ENTRY) return [concat(new Uint8Array([0]), op)];
  const hash = sha256(op);
  const n = Math.ceil(op.length / CHUNK);
  return Array.from({ length: n }, (_, i) =>
    concat(new Uint8Array([1]), hash, u16(i), u16(n), op.slice(i * CHUNK, (i + 1) * CHUNK)));
}

export const genesis = (net: PublicKey) => sha256(concat(bytes('commons:genesis'), net.toBytes()));

/** The same fold the program does. Equal heads mean equal history. */
export const fold = (head: Uint8Array, e: Entry) => {
  // The parts are hashed one after another with nothing between them, so each must have its one fixed length.
  // A submitter of another length would let its bytes pass for the start of the data.
  const who = bs58.decode(e.submitter); if (who.length !== 32) throw new Error('a submitter is an address of 32 bytes');
  return sha256(concat(head, u64(e.seq), i64(e.time), who, e.data));
};

export async function readHead(c: Connection, net: PublicKey, program: PublicKey): Promise<Head | null> {
  const a = await c.getAccountInfo(net);
  if (!a || !a.owner.equals(program) || a.data.length !== 121 || a.data.subarray(0, 8).toString() !== 'COMMONS1') return null;
  return {
    seq: Number(a.data.readBigUInt64LE(8)), time: Number(a.data.readBigInt64LE(16)),
    head: a.data.subarray(24, 56).toString('hex'), founder: new PublicKey(a.data.subarray(56, 88)).toBase58(),
    name: a.data.subarray(89, 89 + a.data[88]).toString(),
  };
}

/** The public Solana servers count requests: about 100 in ten seconds from one address, and 40 of one kind. A node that goes over
 *  is turned away for a while, for everything. Requests to them are spaced out here, in one place, and when the server does say
 *  "too many", every request waits, not only the one that was refused. A request that would wait longer than `patience` fails. */
export const isPublicRpc = (rpc: string) => /^https:\/\/api\.(devnet|testnet|mainnet-beta)\.solana\.com\/?$/.test(rpc);
export function paced(every = 150, ofOneKind = 280, patience = 120_000): typeof fetch {
  let free = 0, hold = 0; const last = new Map<string, number>();
  return async (url, init) => {
    let kind = ''; try { const b = JSON.parse(String(init?.body ?? '')); kind = String((Array.isArray(b) ? b[0] : b)?.method ?? ''); } catch { /* not a request this knows */ }
    for (let tries = 0; ; tries++) {
      // The place in the queue is taken before any waiting, so requests made at the same moment still go out one after another.
      const now = Date.now(), at = Math.max(now, free, hold, (last.get(kind) ?? 0) + ofOneKind);
      // A queue with no end would let whoever asks most keep everyone else waiting for ever.
      if (at - now > patience) throw new Error('too many requests to Solana are waiting. Try again in a moment');
      free = at + every; last.set(kind, at);
      if (at > now) await new Promise((r) => setTimeout(r, at - now));
      const r = await fetch(url, init); if (r.status !== 429 || tries >= 6) return r;
      await r.arrayBuffer().catch(() => {}); hold = Math.max(hold, Date.now() + Math.min(20_000, 1500 * 2 ** tries));
    }
  };
}
/** How many requests went to an RPC server, and how many of them it failed or turned away. */
export type RpcCount = { requests: number; failures: number };
const counted = (f: typeof fetch, n?: RpcCount): typeof fetch => !n ? f : async (url, init) => { n.requests++; try { const r = await f(url, init); if (r.status >= 400) n.failures++; return r; } catch (x) { n.failures++; throw x; } };
/** A connection that is gentle with a public server, and plain with any other. With `count`, it keeps count of what it asks. */
export const connect = (rpc: string, every = isPublicRpc(rpc) ? 150 : 0, patience?: number, count?: RpcCount) => every ? new Connection(rpc, { commitment: 'confirmed', fetch: counted(paced(every, every * 2 - 20, patience), count), disableRetryOnRateLimit: true }) : new Connection(rpc, count ? { commitment: 'confirmed', fetch: counted(fetch, count) } : 'confirmed');

/** How to read history: `each` gets the entries as they come, oldest first, so that what was read is kept even if a later request fails.
 *  `after` and `upto` are the entries held and the newest one there is.
 *  `width` is how many transactions are asked for at once and `gap` the pause between, for an RPC server that counts requests. */
export type Reading = { each?: (batch: Entry[]) => void; width?: number; gap?: number; after?: number; upto?: number };

/** The newest kind of transaction this node reads. A server refuses to show a newer one than it is asked for. */
const NEWEST = 1;
const tooNew = (x: unknown) => (x as { code?: number }).code === -32015 || /version .{0,40}not supported/i.test((x as Error)?.message ?? '');

type Tx = NonNullable<Awaited<ReturnType<Connection['getTransaction']>>>;
/** The entries of this network that one transaction holds. */
function entriesIn(t: Tx, program: PublicKey, net: PublicKey, sig: string): Entry[] {
  const out: Entry[] = [], keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses });
  const stamps = (t.meta?.logMessages ?? []).filter((l) => l.startsWith('Program data: ')).map((l) => l.slice(14).split(' '));
  let k = 0;
  for (const ix of t.transaction.message.compiledInstructions) {
    if (!keys.get(ix.programIdIndex)?.equals(program) || ix.data[0] !== 1) continue;
    const [seq, time] = stamps[k++].map((x) => Buffer.from(x, 'base64'));
    if (!keys.get(ix.accountKeyIndexes[1])?.equals(net)) continue;
    out.push({ seq: Number(seq.readBigUInt64LE(0)), time: Number(time.readBigInt64LE(0)), submitter: keys.get(ix.accountKeyIndexes[0])!.toBase58(), data: new Uint8Array(ix.data.slice(1)), tx: sig });
  }
  return out;
}
/** Whether the transaction `sig` really is the one that put entry `seq` on this network. Solana is asked, nobody else. */
export async function holdsEntry(c: Connection, program: PublicKey, net: PublicKey, sig: string, seq: number): Promise<boolean> {
  let t: Tx | null; try { if (bs58.decode(sig).length !== 64) return false; t = await c.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: NEWEST }); } catch (x) { if (/429|Too Many|waiting|fetch failed|ECONN|ETIMEDOUT/i.test((x as Error).message)) throw x; return false; }
  return !!t && !t.meta?.err && entriesIn(t, program, net, sig).some((e) => e.seq === seq);
}

/** Every entry after `known`, oldest first. Stops paging at the newest transaction already held. */
export async function readEntries(c: Connection, program: PublicKey, net: PublicKey, known: string | undefined, { each, width = 20, gap = 0, after, upto }: Reading = {}): Promise<Entry[]> {
  const sigs: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await c.getSignaturesForAddress(net, { before, until: known, limit: 1000 }, 'confirmed');
    for (const s of page) if (!s.err) sigs.push(s.signature);
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  const unread: string[] = [];
  sigs.reverse(); // Solana lists the newest first
  const out: Entry[] = [];
  for (let i = 0; i < sigs.length; i += width) {
    if (i && gap) await new Promise((r) => setTimeout(r, gap));
    const got = await Promise.all(sigs.slice(i, i + width).map((s) =>
      c.getTransaction(s, { commitment: 'confirmed', maxSupportedTransactionVersion: NEWEST }).catch((x) => { if (!tooNew(x)) throw x; unread.push(s); return 'unread' as const; }))), batch: Entry[] = [];
    got.forEach((t, j) => {
      if (t === 'unread') return;
      if (!t) throw new Error(`the RPC server does not have transaction ${sigs[i + j]} yet`);
      batch.push(...entriesIn(t, program, net, sigs[i + j]));
    });
    batch.sort((a, b) => a.seq - b.seq); each?.(batch); out.push(...batch);
  }
  out.sort((a, b) => a.seq - b.seq);
  // Anyone can name this network's account in a transaction that holds no entry, so one that cannot be read stops nothing by itself.
  // It matters only when an entry is missing, and then the operator has to hear which one.
  if (unread.length && (out.length ? out.some((e, i) => i > 0 && e.seq !== out[i - 1].seq + 1) || out[0].seq > (after ?? 0) + 1 || (upto !== undefined && out[out.length - 1].seq < upto) : upto !== undefined && upto > (after ?? 0)))
    throw new Error(`transaction ${unread[0]} is of a kind that this version cannot read, and an entry is missing. Update the node`);
  return out;
}

export async function send(c: Connection, payer: Keypair, ix: TransactionInstruction, onBroadcast?: () => void): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(ix);
  tx.sign(payer);
  const raw = tx.serialize();
  onBroadcast?.(); // From here on a lost reply can hide a charge.
  const sig = await c.sendRawTransaction(raw, { preflightCommitment: 'confirmed' });
  // Asking once a second is soon enough, and the other two questions are needed far less often.
  for (let i = 1; ; i++) {
    const s = (await c.getSignatureStatuses([sig])).value[0];
    if (s?.err) throw new Error(`Solana refused the transaction: ${JSON.stringify(s.err)}`);
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return sig;
    if (i % 6 === 0 && await c.getBlockHeight('confirmed') > lastValidBlockHeight) throw new Error('the transaction expired before a block took it');
    await new Promise((r) => setTimeout(r, i < 4 ? 500 : 1000));
    if (i % 3 === 0) c.sendRawTransaction(raw, { skipPreflight: true }).catch(() => {});
  }
}
