// The money side of a group: transactions from the address its members hold together, on Solana itself.
import {
  Connection, Keypair, NonceAccount, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedMessage, VersionedTransaction, NONCE_ACCOUNT_LENGTH, sendAndConfirmTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import type { Proposal } from './state.ts';

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const sol = (l: bigint) => `${l / 1_000_000_000n}.${String(l % 1_000_000_000n).padStart(9, '0')}`.replace(/\.?0+$/, '') + ' SOL';
const u64at = (d: Uint8Array, i: number) => Buffer.from(d).readBigUInt64LE(i);
export const read = (payload: string) => VersionedMessage.deserialize(new Uint8Array(Buffer.from(payload, 'base64')));

/** Says in words what a transaction does. Whatever it cannot read, it says so, and never guesses. */
export function describe(payload: string): string[] {
  try {
    const m = read(payload), k = (i: number | undefined) => (i === undefined ? undefined : m.staticAccountKeys[i]?.toBase58()) ?? '(an address from a lookup table)';
    return m.compiledInstructions.map((x) => {
      // An address that is only looked up later could be anything by then, so it is never described as known.
      if ([x.programIdIndex, ...x.accountKeyIndexes].some((i) => i >= m.staticAccountKeys.length)) return `NOT READ: an instruction for the program ${k(x.programIdIndex)}, with addresses from a lookup table`;
      const to = k(x.programIdIndex), d = x.data, a = x.accountKeyIndexes, kind = d.length >= 4 ? Buffer.from(d).readUInt32LE(0) : -1;
      if (to === SystemProgram.programId.toBase58() && kind === 2 && d.length === 12) return `Send ${sol(u64at(d, 4))} from ${k(a[0])} to ${k(a[1])}`;
      if (to === SystemProgram.programId.toBase58() && kind === 4) return `Use up the nonce of ${k(a[0])}`;
      if ((to === TOKEN || to === TOKEN_2022) && d[0] === 12 && d.length === 10) return `Send ${u64at(d, 1)} base units (${d[9]} decimals) of the token ${k(a[1])} from ${k(a[0])} to the token account ${k(a[2])}`;
      if (to === ATA.toBase58() && d[0] === 1) return `Open a token account for ${k(a[2])}, for the token ${k(a[3])}, if there is none`;
      return `NOT READ: an instruction for the program ${to}, data ${Buffer.from(d).toString('hex').slice(0, 80) || 'empty'}`;
    });
  } catch { return ['NOT READ: this is not a Solana transaction']; }
}

export const signedBytes = (p: Proposal) => new VersionedTransaction(read(p.body.payload as string), [bs58.decode(p.signature!)]).serialize();
/** Anyone may send a signed transaction, and sending it twice pays once. */
export const broadcast = (c: Connection, p: Proposal) => c.sendRawTransaction(signedBytes(p), { preflightCommitment: 'confirmed', maxRetries: 5 });

// A durable transaction cannot land with a nonce that has already advanced.
// The caller must still check the original signature before proposing recovery.
export async function spentNonce(c: Connection, payload: string) {
  let m: ReturnType<typeof read>;
  try { m = read(payload); } catch { return false; }
  const ix = m.compiledInstructions[0];
  if (!ix || !m.staticAccountKeys[ix.programIdIndex]?.equals(SystemProgram.programId) ||
    ix.data.length !== 4 || Buffer.from(ix.data).readUInt32LE() !== 4) return false;
  const address = m.staticAccountKeys[ix.accountKeyIndexes[0]];
  if (!address) return false;
  const nonce = await c.getNonce(address, 'confirmed');
  return !!nonce && nonce.nonce !== m.recentBlockhash;
}

export async function landed(c: Connection, sigs: string[]): Promise<string[]> {
  if (!sigs.length) return [];
  const out: string[] = [];
  for (let i = 0; i < sigs.length; i += 256) out.push(...(await c.getSignatureStatuses(sigs.slice(i, i + 256), { searchTransactionHistory: true })).value.map((s) => !s ? 'not there' : s.err ? `failed: ${JSON.stringify(s.err)}` : s.confirmationStatus ?? 'processed'));
  return out;
}
export async function balance(c: Connection, wallet: string) {
  const owner = new PublicKey(wallet), [lamports, ...lists] = await Promise.all([c.getBalance(owner), ...[TOKEN, TOKEN_2022].map((t) => c.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(t) }))]);
  return { lamports, tokens: lists.flatMap((l) => l.value.map((x) => ({ mint: x.account.data.parsed.info.mint as string, amount: x.account.data.parsed.info.tokenAmount.uiAmountString as string }))) };
}

/** A blockhash runs out in about a minute, and a group takes longer to agree. A nonce account does not run out. */
export async function makeNonce(c: Connection, payer: Keypair, wallet: PublicKey): Promise<PublicKey> {
  const k = Keypair.generate(), lamports = await c.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
  await sendAndConfirmTransaction(c, new Transaction().add(SystemProgram.createNonceAccount({ fromPubkey: payer.publicKey, noncePubkey: k.publicKey, authorizedPubkey: wallet, lamports })), [payer, k], { commitment: 'confirmed' });
  return k.publicKey;
}

/** The message that pays `amount` from the group's wallet: lamports, or base units of a token. */
export async function payment(c: Connection, wallet: PublicKey, nonce: PublicKey, to: PublicKey, amount: bigint, mint?: PublicKey): Promise<string> {
  const held = await c.getAccountInfo(nonce, 'confirmed'); if (!held || !held.owner.equals(SystemProgram.programId) || held.data.length !== NONCE_ACCOUNT_LENGTH) throw new Error(`${nonce.toBase58()} is not a nonce account`);
  const n = NonceAccount.fromAccountData(held.data); if (!n.authorizedPubkey.equals(wallet)) throw new Error('the nonce account does not answer to this wallet');
  const ixs: TransactionInstruction[] = [];
  if (!mint) ixs.push(SystemProgram.transfer({ fromPubkey: wallet, toPubkey: to, lamports: amount }));
  else {
    const m = await c.getAccountInfo(mint), program = m?.owner; if (!m || !program || ![TOKEN, TOKEN_2022].includes(program.toBase58()) || m.data.length < 82) throw new Error(`${mint.toBase58()} is not a token`);
    const ata = (o: PublicKey) => PublicKey.findProgramAddressSync([o.toBuffer(), program.toBuffer(), mint.toBuffer()], ATA)[0], from = ata(wallet), dest = ata(to), data = Buffer.alloc(10);
    data[0] = 12; data.writeBigUInt64LE(amount, 1); data[9] = m.data[44];
    ixs.push(new TransactionInstruction({ programId: ATA, data: Buffer.from([1]), keys: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, ...[to, mint, SystemProgram.programId, program].map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }))] }),
      new TransactionInstruction({ programId: program, data, keys: [{ pubkey: from, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: wallet, isSigner: true, isWritable: false }] }));
  }
  const tx = new Transaction({ feePayer: wallet, nonceInfo: { nonce: n.nonce, nonceInstruction: SystemProgram.nonceAdvance({ noncePubkey: nonce, authorizedPubkey: wallet }) } }).add(...ixs);
  return tx.compileMessage().serialize().toString('base64');
}
