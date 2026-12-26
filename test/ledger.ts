import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import bs58 from 'bs58';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction, type TransactionInstruction as Ix } from '@solana/web3.js';
import { appendIx, initIx, networkAddress } from '../src/ledger.ts';
import { until, validator } from './validator.ts';

const program = Keypair.generate().publicKey, payer = Keypair.generate(), other = Keypair.generate();
const so = resolve(process.env.COMMONS_SO ?? join(import.meta.dirname, '../program/target/deploy/commons_ledger.so'));
const net = networkAddress(program, payer.publicKey, 'test');
const hash = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest();
const fake = () => Keypair.generate().publicKey;
const badLength = fake(), badMagic = fake(), full = fake();
const exhausted = Buffer.alloc(121); exhausted.write('COMMONS1'); exhausted.writeBigUInt64LE((1n << 64n) - 1n, 8);

// web3.js 1.x reads v1 but cannot encode it. Use the fixed SIMD-0385 header for one instruction.
// The full 1024-byte entry plus accounts and signature cannot fit in a 1232-byte legacy packet.
function large(ix: Ix, blockhash: string) {
  const keys = [payer.publicKey, net, ix.keys[2].pubkey, program];
  const len = Buffer.alloc(2); len.writeUInt16LE(ix.data.length);
  const limits = Buffer.alloc(8); limits.writeUInt32LE(50000); limits.writeUInt32LE(16777216, 4);
  const message = Buffer.concat([Buffer.from([0x81, 1, 0, 2, 12, 0, 0, 0]), bs58.decode(blockhash),
    Buffer.from([1, keys.length]), ...keys.map(k => k.toBuffer()), limits, Buffer.from([3, 3]), len, Buffer.from([0, 1, 2]), ix.data]);
  const bytes = Buffer.concat([message, ed25519.sign(message, payer.secretKey.subarray(0, 32))]);
  const decoded = VersionedTransaction.deserialize(bytes);
  assert.equal(decoded.version, 1); assert.deepEqual(Buffer.from(decoded.message.compiledInstructions[0].data), ix.data);
  return bytes;
}

await validator(program, so, async c => {
  const confirm = async (signature: string) => {
    let error: unknown;
    await until('confirmed transaction', async () => {
      const r = (await c.getSignatureStatus(signature)).value;
      error = r?.err; return r && r.confirmationStatus !== 'processed';
    });
    return error;
  };
  assert.equal(await confirm(await c.requestAirdrop(payer.publicKey, 5000000000)), null);
  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    const r = await fetch(c.rpcEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }) });
    const j = await r.json(); if (j.error) throw new Error(method + ' ' + JSON.stringify(j.error)); return j.result;
  };
  const state = (id: PublicKey) => c.getAccountInfo(id);
  let checks = 0;
  const exercise = async (label: string, ix: Ix, reason?: string, extra: Ix[] = [], signers = [payer], big = false) => {
    const address = ix.keys[1]?.pubkey?.equals(payer.publicKey) ? net : ix.keys[1]?.pubkey ?? net, before = await state(address);
    const { blockhash } = await c.getLatestBlockhash();
    const t = new Transaction({ recentBlockhash: blockhash, feePayer: payer.publicKey }).add(ix, ...extra);
    if (!big) t.sign(...signers);
    const encoded = (big ? large(ix, blockhash) : t.serialize()).toString('base64');
    const { value } = await rpc<{ value: { err: unknown; unitsConsumed: number; logs: string[] } }>('simulateTransaction',
      [encoded, { encoding: 'base64', commitment: 'confirmed', sigVerify: true }]);
    const expected = reason ? { InstructionError: [0, reason] } : null;
    assert.deepEqual(value.err, expected, label + ' ' + JSON.stringify(value.err) + ' ' + value.logs.slice(-2).join(' '));
    const sig = await rpc<string>('sendTransaction', [encoded, { encoding: 'base64', skipPreflight: true }]);
    assert.deepEqual(await confirm(sig), expected, label + ' confirmed');
    const after = await state(address);
    if (reason) assert.deepEqual(after, before, label + ' must leave the account intact');
    checks++;
    console.log(label, reason ?? 'ok', value.unitsConsumed, 'CU');
    return { sig, units: value.unitsConsumed, after };
  };
  const recorded = async (sig: string) => {
    let tx: { blockTime: number; meta: { logMessages: string[] } } | null = null;
    await until('transaction logs', async () => (tx = await rpc('getTransaction', [sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 }])));
    return tx!;
  };
  const init = (name = 'test') => initIx(program, payer.publicKey, name);
  const append = (size = 1, account = net) => appendIx(program, account, payer.publicKey, Buffer.alloc(size, 7));
  const rent = await c.getMinimumBalanceForRentExemption(121);
  async function initialize(name: string, prepaid: number) {
    const ix = init(name), id = ix.keys[1].pubkey;
    if (prepaid) assert.equal(await confirm(await c.sendTransaction(new Transaction().add(
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: id, lamports: prepaid })), [payer])), null);
    const { after, sig } = await exercise('init ' + name, ix);
    assert.ok(after && after.owner.equals(program)); assert.equal(after.lamports, Math.max(rent, prepaid));
    const expected = Buffer.alloc(121); expected.write('COMMONS1'); expected.writeBigInt64LE(BigInt((await recorded(sig)).blockTime), 16);
    hash(Buffer.from('commons:genesis'), id.toBuffer()).copy(expected, 24);
    payer.publicKey.toBuffer().copy(expected, 56); expected[88] = name.length; expected.write(name, 89);
    assert.deepEqual(after.data, expected);
  }
  await initialize('test', 0); await initialize('a'.repeat(32), 1000000); await initialize('extra', rent + 123);
  await exercise('duplicate', init(), 'AccountAlreadyInitialized');
  for (const name of ['', 'a'.repeat(33), 'BAD', 'bad/name', 'a\0']) {
    const ix = init(); ix.data = Buffer.concat([Buffer.of(0), Buffer.from(name)]);
    await exercise('bad name ' + JSON.stringify(name), ix, 'InvalidInstructionData');
  }
  const wrong = init(); wrong.keys[0].pubkey = other.publicKey;
  await exercise('wrong founder', wrong, 'InvalidSeeds', [], [payer, other]);
  const locked = initIx(program, other.publicKey, 'locked'); locked.keys[0].isWritable = false;
  await exercise('read only founder', locked, 'PrivilegeEscalation', [], [payer, other]);
  const alias = append(); alias.keys[1].pubkey = payer.publicKey;
  await exercise('submitter as ledger', alias, 'IllegalOwner');
  const seed = init(); seed.keys[1].pubkey = fake(); await exercise('wrong PDA', seed, 'InvalidSeeds');
  const ro = init('readonly'); ro.keys[1].isWritable = false;
  await exercise('read only init', ro, 'PrivilegeEscalation');
  for (const [label, ix] of [['init', init()], ['append', append()]] as const) {
    ix.keys[0] = { pubkey: other.publicKey, isWritable: false, isSigner: false };
    await exercise('unsigned ' + label, ix, 'MissingRequiredSignature');
    ix.keys.pop(); await exercise('short accounts ' + label, ix, 'NotEnoughAccountKeys');
  }
  const unknown = append(); unknown.data[0] = 2; await exercise('unknown discriminator', unknown, 'InvalidInstructionData');
  await exercise('wrong owner', append(1, fake()), 'IllegalOwner');
  await exercise('short layout', append(1, badLength), 'InvalidAccountData');
  await exercise('wrong magic', append(1, badMagic), 'InvalidAccountData');
  await exercise('overflow', append(1, full), 'ArithmeticOverflow');
  const readOnly = append(); readOnly.keys[1].isWritable = false; await exercise('read only append', readOnly, 'ReadonlyDataModified');
  const spoof = append(); spoof.keys[2].pubkey = payer.publicKey; await exercise('fake sysvar', spoof, 'UnsupportedSysvar');
  await exercise('mixed', append(), 'IncorrectProgramId', [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: net, lamports: 1 })]);
  await exercise('repeated', append(), 'InvalidArgument', [append()]);
  await exercise('over five instructions', append(), 'InvalidArgument', Array.from({ length: 5 }, () => append()));
  await exercise('empty', append(0), 'InvalidInstructionData');
  await exercise('too large', append(1025), 'InvalidInstructionData', [], [payer], true);
  for (const size of [1, 900, 1024]) {
    const before = (await state(net))!, ix = append(size);
    const signer = size === 1 ? other : payer;
    ix.keys[0].pubkey = signer.publicKey;
    const { sig, units, after } = await exercise('append ' + size, ix, undefined,
      size === 1 ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 50000 })] : [], size === 1 ? [payer, other] : [payer], size === 1024);
    if (size === 900) assert.ok(units > 0 && units <= 1400, '900-byte append CU budget');
    const tx = await recorded(sig), expected = Buffer.from(before.data);
    expected.writeBigUInt64LE(expected.readBigUInt64LE(8) + 1n, 8);
    expected.writeBigInt64LE(BigInt(Math.max(Number(expected.readBigInt64LE(16)), tx.blockTime)), 16);
    const seq = expected.subarray(8, 16), time = expected.subarray(16, 24);
    hash(before.data.subarray(24, 56), seq, time, signer.publicKey.toBuffer(), ix.data.subarray(1)).copy(expected, 24);
    assert.deepEqual(after, { ...before, data: expected });
    assert.ok(tx.meta.logMessages.includes('Program data: ' + seq.toString('base64') + ' ' + time.toString('base64')));
  }
  console.log(checks, 'ledger transactions passed');
}, [[badLength, Buffer.from('COMMONS1')], [badMagic, Buffer.alloc(121)], [full, exhausted]]);
