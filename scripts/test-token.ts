// Test money for devnet: a token that is worth nothing, to try bounties with before real USDC.
// node scripts/test-token.ts <address> <amount>     sends that many test tokens, and makes the token the first time
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { held, mintToIx, newTokenIxs, sendAll, tokensIx, tokensOf } from '../src/bounty.ts';
import { connect } from '../src/ledger.ts';

const dir = join(import.meta.dirname, '..', '.devnet'), RPC = process.env.COMMONS_RPC ?? 'https://api.devnet.solana.com';
if (!/devnet|127\.0\.0\.1|localhost/.test(RPC)) throw new Error('test money is for devnet only');
const [to, amount, sol] = process.argv.slice(2); if (!to || !/^\d{1,9}$/.test(amount ?? '')) throw new Error('usage: node scripts/test-token.ts <address> <whole tokens> [lamports of test SOL to send with them]');
const read = (n: string) => Keypair.fromSecretKey(new Uint8Array(JSON.parse(readFileSync(join(dir, `${n}.key.json`), 'utf8')))), founder = read('founder'), chain = connect(RPC), who = new PublicKey(to);
if (!existsSync(join(dir, 'token.key.json'))) writeFileSync(join(dir, 'token.key.json'), JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
const mint = read('token');
if (!(await chain.getAccountInfo(mint.publicKey))) { await sendAll(chain, await newTokenIxs(chain, founder.publicKey, mint.publicKey, 6, founder.publicKey), [founder, mint]); console.log(`made the test token ${mint.publicKey.toBase58()}`); }
await sendAll(chain, [tokensIx(founder.publicKey, who, mint.publicKey), mintToIx(mint.publicKey, tokensOf(who, mint.publicKey), founder.publicKey, BigInt(amount) * 1_000_000n), ...(sol ? [SystemProgram.transfer({ fromPubkey: founder.publicKey, toPubkey: who, lamports: Number(sol) })] : [])], [founder]);
console.log(JSON.stringify({ token: mint.publicKey.toBase58(), to, holds: String(await held(chain, who, mint.publicKey)) }));
