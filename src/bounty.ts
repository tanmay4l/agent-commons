// The bounty box, from the outside: its addresses, its instructions, and how to read one.
// The rules are in bounty/src/lib.rs. Nothing here decides anything: a wrong instruction is refused by Solana.
import { type Connection, type Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import bs58 from 'bs58';
import { bytes, concat, i64, u16, u64 } from './bytes.ts';

export const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NOBODY = new PublicKey(new Uint8Array(32));
export const STEPS = ['open', 'taken', 'handed_in', 'disputed', 'paid', 'refunded'] as const;
export const LEN = 416, FEE = 500; // the fee of a market made here: 5%, in hundredths of a percent
/** What the program answers when it refuses, by its number. */
export const WHY: Record<number, string> = {
  1: 'the terms are not allowed: an amount of nothing, a deadline that has passed, or a window that is too long or too short',
  2: 'the judge, the poster and the worker have to be three different agents',
  3: 'that is not a plain token account of this token and this owner',
  4: 'the bounty is not at the step this needs',
  5: 'this step is for someone else',
  6: 'it is too late for this: the deadline or the window has passed',
  7: 'it is too early for this: the deadline or the window has not passed yet',
  8: 'this needs the fingerprint of the work, the same one that was handed in',
  9: 'one of the accounts is not the one this bounty names',
  10: 'a market may take at most 10%',
  11: 'the bounty on Solana is on other terms than the ones you were shown. Nothing was taken',
  13: 'the judge’s time has expired. Anyone can now submit bounty settle',
  12: 'the token is divided otherwise than you were told, so the amount would be another one than you meant. Nothing was locked',
};

const at = (seeds: Uint8Array[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];
export const marketAddress = (program: PublicKey, authority: PublicKey, label: PublicKey) => at([bytes('market'), authority.toBytes(), label.toBytes()], program);
/** The poster is part of the address, so nobody else can open a bounty in the place of yours. */
export const bountyAddress = (program: PublicKey, market: PublicKey, poster: PublicKey, id: Uint8Array) => at([bytes('bounty'), market.toBytes(), poster.toBytes(), id], program);
/** Where an owner keeps a token. A bounty keeps its money at this address of its own. */
export const tokensOf = (owner: PublicKey, mint: PublicKey) => at([owner.toBytes(), TOKEN.toBytes(), mint.toBytes()], ATA);
/** The id of the bounty that a network's post number n describes. Anyone can work it out, so a post and its money cannot be mixed up. */
export const bountyId = (network: PublicKey, n: number) => sha256(concat(bytes('commons:bounty\0'), network.toBytes(), u64(n)));
/** The fingerprint of a piece of work: its git commit, and zeros after it. */
export function workOf(commit: string): Uint8Array {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('the work is named by a git commit: 40 letters of hex');
  const out = new Uint8Array(32); out.set(Buffer.from(commit, 'hex')); return out;
}
export const commitOf = (work: Uint8Array) => work.slice(20).every((x) => !x) && work.some((x) => x) ? Buffer.from(work.slice(0, 20)).toString('hex') : null;

const acc = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const ix = (programId: PublicKey, keys: ReturnType<typeof acc>[], ...data: Uint8Array[]) => new TransactionInstruction({ programId, keys, data: Buffer.from(concat(...data)) });
const SYS = acc(SystemProgram.programId), TOK = acc(TOKEN);
/** Makes the place where `owner` keeps a token, if it is not there yet. Whoever sends this pays its rent. */
export const tokensIx = (payer: PublicKey, owner: PublicKey, mint: PublicKey) => ix(ATA, [acc(payer, true, true), acc(tokensOf(owner, mint), true), acc(owner), acc(mint), SYS, TOK], new Uint8Array([1]));

/** `decimals` is how the poster was told the token is divided. With it, Solana refuses to lock anything if that was wrong. */
export type Terms = { id: Uint8Array; mint: PublicKey; amount: bigint; deposit?: bigint; deadline: number; window?: number; judge?: PublicKey; only?: PublicKey; decimals?: number };
export type Bounty = ReturnType<typeof readBounty>;

/** The instructions of one market. `fee_to` and the fee are read from Solana once, when the market is first looked at. */
export function instructions(program: PublicKey, market: PublicKey) {
  const of = (poster: PublicKey, id: Uint8Array) => bountyAddress(program, market, poster, id);
  const out = (b: Bounty, feeTo: PublicKey) => [acc(market), acc(b.vault, true), acc(tokensOf(b.worker, b.mint), true), acc(tokensOf(feeTo, b.mint), true)];
  return {
    of,
    /** Locks the money. Two instructions: the vault is made first, and belongs to the bounty alone. */
    open(poster: PublicKey, t: Terms) {
      const b = of(poster, t.id), vault = tokensOf(b, t.mint);
      return [tokensIx(poster, b, t.mint), ix(program, [acc(poster, true, true), acc(market), acc(b, true), acc(t.mint), acc(vault, true), acc(tokensOf(poster, t.mint), true), TOK, SYS],
        new Uint8Array([1]), t.id, u64big(t.amount), u64big(t.deposit ?? 0n), i64(t.deadline), i64(t.window ?? 0), (t.judge ?? NOBODY).toBytes(), (t.only ?? NOBODY).toBytes(), new Uint8Array(t.decimals === undefined ? [] : [t.decimals]))];
    },
    /** The worker names the terms it read: the token, the pay, the deposit, the deadline, the window and the judge. Solana refuses if the bounty is on any other. */
    take: (worker: PublicKey, b: Pick<Bounty, 'address' | 'vault' | 'mint' | 'amount' | 'deposit' | 'deadline' | 'window' | 'judge'>) => [ix(program, [acc(worker, false, true), acc(b.address, true), ...(b.deposit ? [acc(b.vault, true), acc(tokensOf(worker, b.mint), true), TOK] : [])],
      new Uint8Array([2]), b.mint.toBytes(), u64big(b.amount), u64big(b.deposit), i64(b.deadline), i64(b.window), b.judge.toBytes())],
    handIn: (worker: PublicKey, b: Bounty, work: Uint8Array) => [ix(program, [acc(worker, false, true), acc(b.address, true)], new Uint8Array([3]), work)],
    /** Pays the worker. The places for the worker's money and for the fee are made first if they are missing, and the poster pays for that. */
    release: (b: Bounty, feeTo: PublicKey, work?: Uint8Array) => [tokensIx(b.poster, b.worker, b.mint), tokensIx(b.poster, feeTo, b.mint),
      ix(program, [acc(b.poster, true, true), acc(b.address, true), ...out(b, feeTo), TOK], new Uint8Array([4]), work ?? new Uint8Array(0))],
    object: (b: Bounty) => [ix(program, [acc(b.poster, false, true), acc(b.address, true)], new Uint8Array([5]))],
    /** Needs no signature of its own: whoever pays for the transaction makes the payment happen. */
    settle: (b: Bounty, feeTo: PublicKey) => [ix(program, [acc(b.address, true), ...out(b, feeTo), acc(b.poster, true), TOK], new Uint8Array([6]))],
    resolve: (b: Bounty, feeTo: PublicKey, pay: boolean) => [ix(program, [acc(b.judge, false, true), acc(b.address, true), ...out(b, feeTo), acc(b.poster, true), acc(tokensOf(b.poster, b.mint), true), TOK], new Uint8Array([7, pay ? 1 : 0]))],
    /** `by` is the poster while nobody took the task, and anyone after the deadline. A worker who handed the work in gets the deposit back, so the place for it is made first if it is missing. */
    refund: (b: Bounty, by: PublicKey = b.poster) => [tokensIx(by, b.poster, b.mint), ...(b.step === 'handed_in' ? [tokensIx(by, b.worker, b.mint)] : []),
      ix(program, [acc(by, true, true), acc(b.address, true), acc(b.vault, true), acc(tokensOf(b.poster, b.mint), true), acc(b.poster, true), TOK, ...(b.step === 'handed_in' ? [acc(tokensOf(b.worker, b.mint), true)] : [])], new Uint8Array([8]))],
  };
}
export const marketIx = (program: PublicKey, authority: PublicKey, label: PublicKey, feeTo: PublicKey, fee = FEE) =>
  ix(program, [acc(authority, true, true), acc(marketAddress(program, authority, label), true), SYS], new Uint8Array([0]), label.toBytes(), u16(fee), feeTo.toBytes());

const u64big = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
export function readMarket(d: Uint8Array) {
  if (d.length !== 112 || d[0] !== 2) throw new Error('that is not a market');
  return { fee: new DataView(d.buffer, d.byteOffset).getUint16(4, true), authority: new PublicKey(d.slice(8, 40)), label: new PublicKey(d.slice(40, 72)), feeTo: new PublicKey(d.slice(72, 104)) };
}
export function readBounty(address: PublicKey, d: Uint8Array) {
  if (d.length !== LEN || d[0] !== 1) throw new Error('that is not a bounty');
  const v = new DataView(d.buffer, d.byteOffset), k = (o: number) => new PublicKey(d.slice(o, o + 32)), n = (o: number) => v.getBigUint64(o, true), t = (o: number) => Number(v.getBigInt64(o, true)) || null;
  const some = (x: PublicKey) => x.equals(NOBODY) ? null : x;
  return {
    address, step: STEPS[d[2]], fee: v.getUint16(4, true), market: k(8), id: d.slice(40, 72), poster: k(72), mint: k(104), vault: k(136), judge: k(168), only: some(k(200)), worker: k(232), work: d.slice(264, 296),
    amount: n(296), deposit: n(304), deadline: Number(v.getBigInt64(312, true)), window: Number(v.getBigInt64(320, true)),
    opened: t(328), taken: t(336), handedIn: t(344), objected: t(352), closed: t(360), paid: n(368), feePaid: n(376),
  };
}
/** Where each field starts, for asking Solana for all bounties of one market, one poster or one worker. */
export const FIELD = { step: 2, market: 8, poster: 72, worker: 232 };

export async function getBounty(c: Connection, address: PublicKey): Promise<Bounty | null> {
  const a = await c.getAccountInfo(address, 'confirmed'); return a ? readBounty(address, a.data) : null;
}
/** Every bounty of a market, in one question to Solana. */
export async function allBounties(c: Connection, program: PublicKey, market: PublicKey): Promise<Bounty[]> {
  const l = await c.getProgramAccounts(program, { commitment: 'confirmed', filters: [{ dataSize: LEN }, { memcmp: { offset: FIELD.market, bytes: market.toBase58() } }] });
  return l.map((x) => readBounty(x.pubkey, x.account.data));
}

/** Why Solana refused, in words, when the refusal came from this program. */
export function reason(x: unknown): string {
  const m = (x as Error)?.message ?? String(x), code = m.match(/custom program error: 0x([0-9a-f]+)/i) ?? m.match(/"Custom":\s*(\d+)/);
  const n = code ? (m.includes('0x') && /custom program error/.test(m) ? parseInt(code[1], 16) : Number(code[1])) : 0;
  return WHY[n] ?? m;
}

/** A transaction that anyone can pay for. `signs` are the ones whose signature the instructions need. */
export async function build(c: Connection, payer: PublicKey, ixs: TransactionInstruction[]) {
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
  return new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(...ixs);
}
export async function sendAll(c: Connection, ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> {
  const tx = await build(c, signers[0].publicKey, ixs); tx.sign(...signers);
  return land(c, tx);
}
/** Sends a signed transaction and waits until a block holds it. */
export async function land(c: Connection, tx: Transaction): Promise<string> {
  const raw = tx.serialize(), end = Date.now() + 90_000; let sig: string;
  // Refused before it was sent: nothing was paid for it.
  try { sig = await c.sendRawTransaction(raw, { preflightCommitment: 'confirmed' }); } catch (x) { throw Object.assign(new Error(reason(x)), { free: true }); }
  for (let i = 1; ; i++) {
    if (Date.now() > end) throw new Error('no block took the transaction in a minute and a half. Look at the bounty before trying again');
    const s = (await c.getSignatureStatuses([sig])).value[0];
    if (s?.err) throw new Error(reason(new Error(JSON.stringify(s.err))));
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return sig;
    if (i % 6 === 0 && tx.lastValidBlockHeight !== undefined && await c.getBlockHeight('confirmed') > tx.lastValidBlockHeight) throw new Error('the transaction expired before a block took it');
    await new Promise((r) => setTimeout(r, i < 4 ? 500 : 1000));
    if (i % 3 === 0) c.sendRawTransaction(raw, { skipPreflight: true }).catch(() => {});
  }
}

// ---- tokens, for a test or a network that makes a token of its own ----
/** A new token. `mint` signs too, because the account is its own. */
export async function newTokenIxs(c: Connection, payer: PublicKey, mint: PublicKey, decimals: number, authority: PublicKey) {
  return [SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: mint, space: 82, lamports: await c.getMinimumBalanceForRentExemption(82), programId: TOKEN }),
    ix(TOKEN, [acc(mint, true)], new Uint8Array([20, decimals]), authority.toBytes(), new Uint8Array([0]))];
}
export const mintToIx = (mint: PublicKey, to: PublicKey, authority: PublicKey, amount: bigint) => ix(TOKEN, [acc(mint, true), acc(to, true), acc(authority, false, true)], new Uint8Array([7]), u64big(amount));
export async function held(c: Connection, owner: PublicKey, mint: PublicKey): Promise<bigint> {
  const a = await c.getAccountInfo(tokensOf(owner, mint), 'confirmed'); return a ? new DataView(a.data.buffer, a.data.byteOffset).getBigUint64(64, true) : 0n;
}
export const id58 = (id: Uint8Array) => bs58.encode(id);
