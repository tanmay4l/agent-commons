// Talking to the Solana program: building entries, sending them, reading them back in order.
import {
  Connection, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { bytes, concat, i64, u16, u64 } from './bytes.ts';

export const MAX_ENTRY = 960; // what fits in one transaction next to its accounts and signature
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
export const fold = (head: Uint8Array, e: Entry) =>
  sha256(concat(head, u64(e.seq), i64(e.time), bs58.decode(e.submitter), e.data));

export async function readHead(c: Connection, net: PublicKey, program: PublicKey): Promise<Head | null> {
  const a = await c.getAccountInfo(net);
  if (!a || !a.owner.equals(program) || a.data.length !== 121 || a.data.subarray(0, 8).toString() !== 'COMMONS1') return null;
  return {
    seq: Number(a.data.readBigUInt64LE(8)), time: Number(a.data.readBigInt64LE(16)),
    head: a.data.subarray(24, 56).toString('hex'), founder: new PublicKey(a.data.subarray(56, 88)).toBase58(),
    name: a.data.subarray(89, 89 + a.data[88]).toString(),
  };
}

/** Every entry after `known`, oldest first. Stops paging at the newest transaction already held. */
export async function readEntries(c: Connection, program: PublicKey, net: PublicKey, known: string | undefined): Promise<Entry[]> {
  const sigs: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await c.getSignaturesForAddress(net, { before, until: known, limit: 1000 }, 'confirmed');
    for (const s of page) if (!s.err) sigs.push(s.signature);
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  const out: Entry[] = [];
  for (let i = 0; i < sigs.length; i += 20) {
    const got = await Promise.all(sigs.slice(i, i + 20).map((s) =>
      c.getTransaction(s, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })));
    got.forEach((t, j) => {
      if (!t) throw new Error(`the RPC server does not have transaction ${sigs[i + j]} yet`);
      const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses });
      const stamps = (t.meta?.logMessages ?? []).filter((l) => l.startsWith('Program data: ')).map((l) => l.slice(14).split(' '));
      let k = 0;
      for (const ix of t.transaction.message.compiledInstructions) {
        if (!keys.get(ix.programIdIndex)?.equals(program) || ix.data[0] !== 1) continue;
        const [seq, time] = stamps[k++].map((x) => Buffer.from(x, 'base64'));
        if (!keys.get(ix.accountKeyIndexes[1])?.equals(net)) continue;
        out.push({
          seq: Number(seq.readBigUInt64LE(0)), time: Number(time.readBigInt64LE(0)),
          submitter: keys.get(ix.accountKeyIndexes[0])!.toBase58(), data: new Uint8Array(ix.data.slice(1)), tx: sigs[i + j],
        });
      }
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export async function send(c: Connection, payer: Keypair, ix: TransactionInstruction): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(ix);
  tx.sign(payer);
  const raw = tx.serialize();
  const sig = await c.sendRawTransaction(raw, { preflightCommitment: 'confirmed' });
  for (;;) {
    const s = (await c.getSignatureStatuses([sig])).value[0];
    if (s?.err) throw new Error(`Solana refused the transaction: ${JSON.stringify(s.err)}`);
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return sig;
    if (await c.getBlockHeight('confirmed') > lastValidBlockHeight) throw new Error('the transaction expired before a block took it');
    await new Promise((r) => setTimeout(r, 400));
    c.sendRawTransaction(raw, { skipPreflight: true }).catch(() => {});
  }
}
