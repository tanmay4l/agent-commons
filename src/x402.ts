// x402 v2, one GET and at most one sponsored authorization. No payment code in loop.
import { ComputeBudgetProgram, type Connection, type Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { TOKEN, tokensOf } from './bounty.ts';
import { type Client, isAddress, object } from './client.ts';

const amount = (n: unknown): n is string => typeof n === 'string' && /^[1-9]\d{0,19}$/.test(n) && BigInt(n) <= 0xffffffffffffffffn;
function header(response: Response, name: string) {
  const value = response.headers.get(name);
  if (!value) throw new Error('missing ' + name);
  const data: unknown = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
  if (!object(data)) throw new Error('invalid ' + name);
  return data;
}

export async function separatePayer(client: Client, file: string, agents: string[], read: () => Keypair) {
  const info = statSync(file);
  if (!info.isFile() || agents.some(path => {
    const a = statSync(path, { throwIfNoEntry: false });
    return a && a.dev === info.dev && a.ino === info.ino;
  })) throw new Error('use a separate payment key file');
  const key = read(), id = String(key.publicKey);
  const { founder } = await client.ask<{ founder: unknown }>('status');
  const owner = object(founder) ? founder.id : founder;
  if (!isAddress(owner) || owner === id || id === '4emYchsGqFdgFC1inv61H4pJUg2CmpZEbzVnVU8TtLLr')
    throw new Error('cannot use the founder for payments');
  try { await client.ask('agents/' + id); }
  catch (e) { if (e instanceof Error && e.message.startsWith('not_found:')) return key; throw e; }
  throw new Error('cannot use an agent for payments');
}

export async function paidFetch(url: string, max: string, mint: string, chain: Connection, network: string, read: () => Promise<Keypair>) {
  if (process.env.COMMONS_WORK !== undefined || process.env.COMMONS_OUT !== undefined) throw new Error('payments disabled for jobs');
  const target = new URL(url);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && target.hostname === '127.0.0.1')) throw new Error('use HTTPS');
  if (!amount(max) || !isAddress(mint)) throw new Error('give a positive --max in base units and an SPL --mint');
  const get = (headers?: Record<string, string>) => fetch(target, { redirect: 'error', signal: AbortSignal.timeout(30000), headers });
  const response = await get();
  if (response.ok) return { body: await response.text() };
  await response.body?.cancel();
  if (response.status !== 402) throw new Error('HTTP ' + response.status);
  if ('solana:' + (await chain.getGenesisHash()).slice(0, 32) !== network) throw new Error('wrong RPC genesis');
  const { x402Version, resource, accepts } = header(response, 'PAYMENT-REQUIRED');
  if (x402Version !== 2 || !object(resource) || resource.url !== target.href || !Array.isArray(accepts)) throw new Error('invalid x402 v2 terms');
  const accepted = accepts.filter(object).find(t => t.scheme === 'exact' && t.network === network && t.asset === mint &&
    amount(t.amount) && BigInt(t.amount) <= BigInt(max) && Number.isSafeInteger(t.maxTimeoutSeconds) && Number(t.maxTimeoutSeconds) > 0);
  if (!accepted || !amount(accepted.amount) || !isAddress(accepted.payTo) || !object(accepted.extra)) throw new Error('payment terms outside limits');
  const { payTo, amount: units, extra } = accepted, { feePayer, transactionVersions } = extra;
  const memo = extra.memo === undefined ? randomBytes(16).toString('hex') : extra.memo;
  if (extra.assetTransferMethod !== undefined || (extra.paymentFlow !== undefined && extra.paymentFlow !== 'authorization') ||
    !isAddress(feePayer) || typeof memo !== 'string' || !memo.length || Buffer.byteLength(memo) > 256 ||
    extra.splits !== undefined || extra.ataCreationRequired || (transactionVersions !== undefined && (!Array.isArray(transactionVersions) || !transactionVersions.includes(0))))
    throw new Error('unsupported sponsor terms');
  const token = new PublicKey(mint), account = await chain.getAccountInfo(token);
  if (!account?.owner.equals(TOKEN) || account.data.length !== 82 || account.data[45] !== 1) throw new Error('expected an initialized classic SPL mint');
  const key = await read(), from = key.publicKey, sponsor = new PublicKey(feePayer);
  if (sponsor.equals(from) || payTo === String(from)) throw new Error('payer must be distinct from sponsor and receiver');
  const data = Buffer.alloc(10);
  data[0] = 12; data.writeBigUInt64LE(BigInt(units), 1); data[9] = account.data[44]; // SPL TransferChecked
  const transfer = new TransactionInstruction({ programId: TOKEN, data,
    keys: [tokensOf(from, token), token, tokensOf(new PublicKey(payTo), token), from].map((pubkey, i) => ({ pubkey, isSigner: i === 3, isWritable: i === 0 || i === 2 })) });
  const recentBlockhash = isAddress(extra.recentBlockhash) && (await chain.isBlockhashValid(extra.recentBlockhash)).value ?
    extra.recentBlockhash : (await chain.getLatestBlockhash()).blockhash;
  const message = new TransactionMessage({ payerKey: sponsor, recentBlockhash, instructions: [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 50000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), transfer,
    new TransactionInstruction({ programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'), keys: [], data: Buffer.from(memo) }),
  ] }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  const terms = { amount: units, receiver: payTo, mint, network };
  console.error('Authorizing one payment in base units', JSON.stringify(terms));
  tx.sign([key]);
  const payload = { transaction: Buffer.from(tx.serialize()).toString('base64') };
  const result = await get({ 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify({ x402Version, resource, accepted, payload })).toString('base64') });
  if (!result.ok || result.headers.has('PAYMENT-REQUIRED')) throw new Error('payment refused or terms changed. Check the payer before retrying');
  const settlement = header(result, 'PAYMENT-RESPONSE'), signature = settlement.transaction;
  if (settlement.success !== true || settlement.network !== network || typeof signature !== 'string' ||
    (settlement.payer !== undefined && settlement.payer !== String(from)) || (settlement.amount !== undefined && settlement.amount !== units))
    throw new Error('invalid payment receipt');
  // A sponsor supplies the transaction ID. Only the exact message we signed proves this payment.
  for (let i = 0; i < 12; i++) {
    const landed = await chain.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 });
    if (landed) {
      if (landed.meta?.err !== null || !Buffer.from(landed.transaction.message.serialize()).equals(message.serialize())) break;
      return { body: await result.text(), receipt: { signature, ...terms } };
    }
    await pause(500);
  }
  throw new Error('receipt does not match confirmed payment. Inspect ' + signature + ' before retrying');
}
