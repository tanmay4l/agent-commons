// The bounty program against a real validator on this machine: every way the money can go, and every way it must not.
// It uses the build with short waits (bounty/target/short), so a window is seconds and not a minute.
import { Keypair, LAMPORTS_PER_SOL, SYSVAR_CLOCK_PUBKEY, VersionedTransaction, TransactionInstruction } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { validator, until as wait } from './validator.ts';
import { standardClock } from '../scripts/bounty-clock.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOKEN, build, readBounty, allBounties, bountyId, commitOf, getBounty, held, instructions, marketAddress, marketIx, mintToIx, newTokenIxs, readMarket, sendAll, tokensIx, tokensOf, workOf, type Terms } from '../src/bounty.ts';

const root = join(import.meta.dirname, '..');
const program = Keypair.generate().publicKey, so = process.env.BOUNTY_SO ?? join(root, 'bounty/target/short/commons_bounty.so');
const refused = (p: Promise<unknown>, why: number | string) => assert.rejects(p, { message: String(why) });
let n = 0; const ok = (what: string) => console.log(`ok ${++n} ${what}`);

assert.throws(() => standardClock(readFileSync(so)), /Refusing/);
assert.throws(() => standardClock(Buffer.alloc(0)), /Refusing/);
standardClock(readFileSync(process.env.BOUNTY_STANDARD ?? join(root, 'bounty/target/deploy/commons_bounty.so')));
await validator(program, so, async c => {
  const sponsor = Keypair.generate();
  const [poster, worker, judge, other, house, mintKey] = [1, 2, 3, 4, 5, 6].map(() => Keypair.generate()), mint = mintKey.publicKey, label = Keypair.generate().publicKey;
  for (const k of [sponsor, poster, worker, judge, other, house]) await c.confirmTransaction({ signature: await c.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), ...(await c.getLatestBlockhash()) }, 'confirmed');
  const clock = (data: Buffer) => Number(data.readBigInt64LE(32));
  const now = async () => clock((await c.getAccountInfo(SYSVAR_CLOCK_PUBKEY))!.data);
  const until = (t: number) => wait(`the clock to pass ${t}`, async () => await now() > t);
  const people = [poster, worker, house, judge, other].map(k => k.publicKey);
  const accounts = people.map(k => tokensOf(k, mint));
  const units = (a: { data: Buffer } | null) => a?.data.readBigUInt64LE(64) ?? 0n;
  const costs = new Map<number, number>();
  // A separate payer keeps transaction fees out of the rent and balance checks.
  const simulate = async (ixs: TransactionInstruction[], ...who: Keypair[]) => {
    const tx = new VersionedTransaction((await build(c, sponsor.publicKey, ixs)).compileMessage());
    tx.sign(ixs.at(-1)!.data[0] === 6 ? [sponsor] : [sponsor, ...who]);
    const { value } = await c.simulateTransaction(tx, { sigVerify: true, commitment: 'confirmed' });
    const err = value.err;
    assert.ok(!err || typeof err === 'object' && 'InstructionError' in err, JSON.stringify(err));
    const failure = (err as { InstructionError: [number, string | { Custom: number }] } | null)?.InstructionError[1];
    if (ixs.at(-1)!.data[0] === 1 && ixs.at(-1)!.data.readBigUInt64LE(33) === (1n << 64n) - 1n) {
      assert.ok(value.logs?.some(x => x.includes('Program Tokenkeg') && x.includes('failed: custom program error: 0x1')));
    }
    return { code: typeof failure === 'object' ? failure.Custom : failure, cu: value.unitsConsumed! };
  };
  async function send(ixs: TransactionInstruction[], ...who: Keypair[]) {
    const ix = ixs.at(-1)!;
    if (!ix.programId.equals(program)) return sendAll(c, ixs, who);
    if (ix.data[0] === 6) who = [];
    const op = ix.data[0], address = ix.keys[op === 1 ? 2 : op === 6 ? 0 : 1].pubkey;
    const vault = tokensOf(address, mint);
    const snapshot = () => c.getMultipleAccountsInfo([...accounts, vault, address, ...people, ...ix.keys.map(k => k.pubkey)]);
    const before = await snapshot(), result = await simulate(ixs, ...who);
    if (result.code !== undefined) {
      assert.deepEqual(await snapshot(), before);
      throw new Error(String(result.code));
    }
    costs.set(op, Math.max(result.cu, costs.get(op) ?? 0));
    await sendAll(c, ixs, [sponsor, ...who]);
    const after = await snapshot(), delta = accounts.map((_, i) => units(after[i]) - units(before[i]));
    assert.ok(after[6]?.owner.equals(program));
    if (op <= 1) assert.equal(after[6]!.lamports, await c.getMinimumBalanceForRentExemption(op ? 416 : 112));
    const b = op ? readBounty(address, after[6]!.data) : null;
    const paid = op === 4 || op === 6 || op === 7 && ix.data[1] === 1;
    const terminal = paid || op === 7 || op === 8;
    const gross = b?.amount ?? 0n, fee = paid ? gross * 500n / 10000n : 0n;
    const returned = op === 8 && b?.handedIn ? b.deposit : 0n;
    const locked = units(before[5]);
    const workerDelta = paid ? locked - fee : op === 2 ? -b!.deposit : returned;
    const posterDelta = op === 1 ? -gross : terminal && !paid ? locked - returned : 0n;
    assert.deepEqual(delta, [posterDelta, workerDelta, fee, 0n, 0n]);
    assert.equal(units(after[5]), locked - posterDelta - workerDelta - fee);
    if (b) assert.equal(b.step, paid ? 'paid' : terminal ? 'refunded' : ['', 'open', 'taken', 'handed_in', '', 'disputed'][op]);
    if (terminal) {
      assert.equal(after[5], null);
      assert.equal(after[7]!.lamports - before[7]!.lamports, before[5]!.lamports);
      assert.deepEqual([b!.paid, b!.feePaid], [paid ? workerDelta : 0n, fee]);
      assert.ok(b!.closed);
    }
  }
  const has = (k: Keypair) => held(c, k.publicKey, mint);

  // ---- a market, and a token to pay with ----
  const invalid = marketIx(program, house.publicKey, label, house.publicKey);
  invalid.keys[1].pubkey = other.publicKey;
  await refused(send([invalid], house), 'InvalidSeeds');
  const market = marketAddress(program, house.publicKey, label), ins = instructions(program, market);
  await refused(send([marketIx(program, house.publicKey, label, house.publicKey, 1001)], house), 10);
  await send([marketIx(program, house.publicKey, label, house.publicKey)], house);
  await refused(send([marketIx(program, house.publicKey, label, other.publicKey, 0)], house), 'AccountAlreadyInitialized');
  const m = readMarket((await c.getAccountInfo(market))!.data); assert.deepEqual([m.fee, m.feeTo.toBase58(), m.authority.toBase58()], [500, house.publicKey.toBase58(), house.publicKey.toBase58()]);
  await send([...await newTokenIxs(c, poster.publicKey, mint, 6, poster.publicKey), ...[poster, worker, house].map((k) => tokensIx(poster.publicKey, k.publicKey, mint)), mintToIx(mint, tokensOf(poster.publicKey, mint), poster.publicKey, 1000_000000n), mintToIx(mint, tokensOf(worker.publicKey, mint), poster.publicKey, 10_000000n)], poster, mintKey);
  ok('a market is written once, with a fee of at most 10%');

  let count = 0;
  const open = async (t: Partial<Terms> = {}) => {
    const terms: Terms = { id: bountyId(label, ++count), mint, amount: 100_000000n, deadline: await now() + 3600, ...t };
    await send(ins.open(poster.publicKey, terms), poster); return terms.id;
  };
  const of = (id: Uint8Array) => ins.of(poster.publicKey, id), get = async (id: Uint8Array) => (await getBounty(c, of(id)))!;
  const work = workOf('ab'.repeat(20));

  // ---- terms that are not allowed ----
  const t0 = await now();
  for (const bad of [{ amount: 0n }, { deadline: t0 - 5 }, { judge: poster.publicKey, window: 10 }, { judge: judge.publicKey, window: 1 }, { judge: judge.publicKey, window: 31 * 86400 }, { window: 10 }, { only: poster.publicKey }]) await refused(open(bad), bad.judge?.equals(poster.publicKey) || bad.only ? 2 : 1);
  // A vault that someone else can reach is refused: here, one that belongs to the poster and not to the bounty.
  { const id = bountyId(label, ++count), [, o] = ins.open(poster.publicKey, { id, mint, amount: 1n, deadline: t0 + 60 }); o.keys[4].pubkey = tokensOf(poster.publicKey, mint); await refused(send([o], poster), 3); }
  // The poster is part of a bounty's address: another agent cannot open one in the poster's place, under the same number.
  { const id = bountyId(label, count + 1), [, o] = ins.open(poster.publicKey, { id, mint, amount: 1n, deadline: t0 + 60 }); assert.notEqual(ins.of(other.publicKey, id).toBase58(), of(id).toBase58()); o.keys[2].pubkey = ins.of(other.publicKey, id); await refused(send([o], poster), "InvalidSeeds"); }
  ok('an amount of nothing, a past deadline, a judge who is a party, a vault that is not the bounty\'s own and a place that is someone else\'s are refused');

  // ---- the plain way: no judge, the poster pays ----
  // Told wrongly how the token is divided, the poster would lock a thousand times too much or too little: Solana refuses.
  await refused(open({ decimals: 9 }), 12); count--; await refused(open({ decimals: 0 }), 12); count--;
  const a = await open({ decimals: 6 }); assert.equal(await has(poster), 900_000000n); assert.equal(await held(c, of(a), mint), 100_000000n); assert.equal((await get(a)).step, 'open');
  const box = await get(a);
  for (const ixs of [[marketIx(program, house.publicKey, label, house.publicKey)], ins.open(poster.publicKey, { ...box, only: undefined }),
    ins.take(worker.publicKey, box), ins.handIn(worker.publicKey, box, work), ins.release(box, house.publicKey),
    ins.object(box), ins.resolve({ ...box, judge: judge.publicKey }, house.publicKey, true), ins.refund(box)]) {
    const ix = ixs.at(-1)!; ix.keys[0].isSigner = false;
    await refused(send([ix]), 'MissingRequiredSignature');
  }
  const [readonly] = ins.take(worker.publicKey, box);
  readonly.keys[1].isWritable = false;
  await refused(send([readonly], worker), 'ReadonlyDataModified');
  const [wrong] = ins.take(worker.publicKey, box);
  wrong.keys[1].pubkey = poster.publicKey; await refused(send([wrong], worker), 'IllegalOwner');
  const [, fake] = ins.open(poster.publicKey, { ...box, only: undefined });
  fake.keys[1].pubkey = worker.publicKey; await refused(send([fake], poster), 'IllegalOwner');
  fake.keys[6] = { ...fake.keys[6], pubkey: other.publicKey }; await refused(send([fake], poster), 'IncorrectProgramId');
  await refused(send(ins.take(poster.publicKey, await get(a)), poster), 2);
  await refused(send(ins.handIn(worker.publicKey, await get(a), work), worker), 4);
  // The worker takes what it read, and nothing else: one changed term and Solana refuses.
  for (const wrong of [{ amount: 1n }, { deposit: 1n }, { deadline: 5 }, { window: 5 }, { judge: other.publicKey }, { mint: other.publicKey }]) await refused(send(ins.take(worker.publicKey, { ...(await get(a)), ...wrong }), worker), 11);
  await send(ins.take(worker.publicKey, await get(a)), worker); await refused(send(ins.take(other.publicKey, await get(a)), other), 4);
  await refused(send(ins.handIn(other.publicKey, await get(a), work), other), 5); await refused(send(ins.handIn(worker.publicKey, await get(a), new Uint8Array(32)), worker), 8);
  await send(ins.handIn(worker.publicKey, await get(a), work), worker); assert.equal(commitOf((await get(a)).work), 'ab'.repeat(20));
  await refused(send(ins.refund(await get(a)), poster), 7); await refused(send(ins.object(await get(a)), poster), 2); await refused(send(ins.settle(await get(a), house.publicKey), other), 7);
  await refused(send(ins.handIn(worker.publicKey, await get(a), work), worker), 4);
  // Nobody but the poster pays, and the money goes to the worker and nowhere else.
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[0].pubkey = other.publicKey; await refused(send([r], other), 5); }
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[4].pubkey = tokensOf(poster.publicKey, mint); await refused(send([r], poster), 3); }
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[5].pubkey = tokensOf(poster.publicKey, mint); await refused(send([r], poster), 3); }
  await refused(send(ins.release(await get(a), house.publicKey, workOf('cd'.repeat(20))), poster), 8);
  await send(ins.release(await get(a), house.publicKey), poster);
  assert.equal(await has(worker), 105_000000n); assert.equal(await has(house), 5_000000n); assert.equal(await c.getAccountInfo(tokensOf(of(a), mint)), null);
  { const b = await get(a); assert.deepEqual([b.step, b.paid, b.feePaid, b.worker.toBase58(), commitOf(b.work)], ['paid', 95_000000n, 5_000000n, worker.publicKey.toBase58(), 'ab'.repeat(20)]); assert.ok(b.closed); }
  await refused(send(ins.release(await get(a), house.publicKey), poster), 4); await refused(send(ins.refund(await get(a)), poster), 4);
  ok('lock, take, hand in, pay: the worker gets 95, the market 5, the vault is gone, and nothing can be paid twice');

  // ---- the poster pays before anything was handed in, and names the work ----
  const a2 = await open({ amount: 10_000000n }); await send(ins.take(worker.publicKey, await get(a2)), worker);
  await refused(send(ins.release(await get(a2), house.publicKey), poster), 8); await send(ins.release(await get(a2), house.publicKey, work), poster); assert.equal(commitOf((await get(a2)).work), 'ab'.repeat(20));
  ok('paying at the merge: the poster names the work that is paid for');

  // ---- with a judge: settled by transaction, objected to, decided, and a judge who stays silent ----
  const judged = { judge: judge.publicKey, window: 16, deposit: 2_000000n }, before = await has(worker);
  const [b, d, e, f] = [await open(judged), await open(judged), await open(judged), await open(judged)];
  for (const id of [b, d, e, f]) { await send(ins.take(worker.publicKey, await get(id)), worker); assert.equal(await held(c, of(id), mint), 102_000000n); }
  assert.equal(await has(worker), before - 8_000000n);
  for (const id of [d, e, f]) await send(ins.handIn(worker.publicKey, await get(id), work), worker);
  await refused(send(ins.refund(await get(d)), poster), 4);
  await refused(send(ins.object({ ...await get(e), poster: other.publicKey }), other), 5);
  for (const id of [e, f]) await send(ins.object(await get(id)), poster);
  await refused(send(ins.object(await get(e)), poster), 4);
  await refused(send(ins.settle(await get(d), house.publicKey), other), 7); await refused(send(ins.settle(await get(e), house.publicKey), other), 7);
  await refused(send(ins.resolve({ ...(await get(e)), judge: other.publicKey }, house.publicKey, true), other), 5);
  await send(ins.resolve(await get(e), house.publicKey, false), judge);
  await refused(send(ins.settle(await get(e), house.publicKey), other), 4);
  const dispute = await get(f), expiry = dispute.objected! + 6;
  const ruling = ins.resolve(dispute, house.publicKey, false), settle = ins.settle(dispute, house.publicKey);
  for (const offset of [-1, 0, 1]) {
    const t = expiry + offset;
    await wait('judge boundary', async () => await now() >= t);
    const [r, p] = await Promise.all([simulate(ruling, judge), simulate(settle, other)]);
    assert.equal(await now(), t);
    console.log('judge offset', offset, 'resolve', r.code, 'settle', p.code);
    assert.deepEqual([r.code, p.code], offset < 0 ? [undefined, 7] : [13, undefined]);
  }
  await refused(send(ruling, judge), 13);
  await send(settle, other);
  await refused(send(ruling, judge), 4);
  const endWindow = (await get(d)).handedIn! + judged.window;
  await wait('window boundary', async () => await now() >= endWindow);
  assert.equal((await simulate(ins.object(await get(d)), poster)).code, 6);
  assert.equal((await simulate(ins.settle(await get(d), house.publicKey))).code, undefined);
  assert.equal(await now(), endWindow);
  await refused(send(ins.object(await get(d)), poster), 6);
  await send(ins.settle(await get(d), house.publicKey), other);
  assert.equal(await has(worker), before - 8_000000n + 2n * 97_000000n);
  await send(ins.handIn(worker.publicKey, await get(b), work), worker); await send(ins.object(await get(b)), poster); await send(ins.resolve(await get(b), house.publicKey, true), judge); assert.equal((await get(b)).step, 'paid');
  ok('with a judge: settled by transaction after the window, an objection in time, both rulings, and a silent judge loses the say');

  // ---- taking the money back ----
  // A stranger puts a token in the place of the next vault before it exists. The bounty opens all the same, and the gift goes out with the rest.
  const posterHad = await has(poster), next = of(bountyId(label, count + 1)); await send([tokensIx(other.publicKey, next, mint), mintToIx(mint, tokensOf(next, mint), poster.publicKey, 1n)], other, poster);
  const g = await open({ amount: 7_000000n }); await refused(send(ins.refund(await get(g), other.publicKey), other), 5);
  await send(ins.refund(await get(g)), poster); assert.equal(await has(poster), posterHad + 1n); assert.equal((await get(g)).step, 'refunded');
  const soon = await now() + 14, h = await open({ amount: 7_000000n, deadline: soon, deposit: 1_000000n }), i = await open({ amount: 7_000000n, deadline: soon, only: worker.publicKey }), j = await open({ amount: 7_000000n, deadline: soon, deposit: 1_000000n }), workerHad = await has(worker);
  await refused(send(ins.take(other.publicKey, await get(i)), other), 5);
  await send(ins.take(worker.publicKey, await get(h)), worker); await refused(send(ins.refund(await get(h)), poster), 7);
  await send(ins.take(worker.publicKey, await get(j)), worker); await send(ins.handIn(worker.publicKey, await get(j), work), worker); await refused(send(ins.refund(await get(j)), poster), 7);
  await wait('delivery boundary', async () => await now() >= soon);
  assert.equal((await simulate(ins.handIn(worker.publicKey, await get(h), work), worker)).code, undefined);
  assert.equal((await simulate(ins.refund(await get(h)), poster)).code, 7);
  assert.equal(await now(), soon);
  await until(soon); await refused(send(ins.take(worker.publicKey, await get(i)), worker), 6); await refused(send(ins.handIn(worker.publicKey, await get(h), work), worker), 6);
  // For a while after the deadline only the poster can send the money back: that is the poster's time to look at the work. After it, anyone can.
  await refused(send(ins.refund(await get(j), other.publicKey), other), 7); await until(soon + 4);
  for (const id of [h, j]) await send(ins.refund(await get(id), other.publicKey), other);
  await refused(send(ins.refund(await get(i), other.publicKey), other), 5); await send(ins.refund(await get(i)), poster); // nobody took i, so only its poster decides
  assert.equal(await has(poster), posterHad + 1n + 1_000000n); // everything back, and the deposit of the worker who took h and did not deliver
  assert.equal(await has(worker), workerHad - 1_000000n); // the worker who handed j in has that deposit back, and lost only the one for h
  ok('money back: at once when nobody took it, after the deadline when nothing was handed in, with the deposit of a worker who did not deliver, and never with the deposit of one who did');

  await refused(send(ins.refund(await get(j)), poster), 4);
  // ---- the record, counted from Solana alone ----
  const all = await allBounties(c, program, market), mine = all.filter((x) => x.step === 'paid' && x.worker.equals(worker.publicKey));
  assert.equal(all.length, count - 8); assert.equal(mine.length, 5); assert.equal(mine.reduce((s, x) => s + x.paid, 0n), 95_000000n + 9_500000n + 3n * 97_000000n);
  assert.equal(await has(house), 5_000000n + 500000n + 3n * 5_000000n);
  ok(`the record: ${all.length} bounties read from Solana, 5 paid to the worker, and the fee adds up`);
  for (const amount of [19n, 20n, 21n]) {
    const id = await open({ amount });
    await send(ins.take(worker.publicKey, await get(id)), worker);
    await send(ins.release(await get(id), house.publicKey, work), poster);
    assert.equal((await get(id)).feePaid, amount / 20n);
  }
  // Cannot fund the maximum u64. Token rejects the transfer and no vault or record survives.
  const impossible = bountyId(label, ++count);
  const unfunded = ins.open(poster.publicKey, { id: impossible, mint, amount: (1n << 64n) - 1n, deadline: await now() + 60 });
  await refused(send(unfunded, poster), 1);
  assert.deepEqual(await c.getMultipleAccountsInfo([of(impossible), tokensOf(of(impossible), mint)]), [null, null]);
  // The poster may close their empty account after funding.
  const remaining = await has(poster), last = await open({ amount: remaining });
  const ata = tokensOf(poster.publicKey, mint);
  await send([new TransactionInstruction({ programId: TOKEN, data: Buffer.from([9]), keys: [
    { pubkey: ata, isWritable: true, isSigner: false },
    { pubkey: poster.publicKey, isWritable: true, isSigner: true },
    { pubkey: poster.publicKey, isWritable: false, isSigner: true },
  ] })], poster);
  assert.equal(await c.getAccountInfo(ata), null);
  await refused(send(ins.refund(await get(last), other.publicKey), other), 5);
  assert.equal(await c.getAccountInfo(ata), null);
  const refund = ins.refund(await get(last));
  const refundBalance = await c.getBalance(poster.publicKey), rent = (await c.getAccountInfo(tokensOf(of(last), mint)))!.lamports;
  const sim = await simulate(refund, poster);
  assert.equal(sim.code, undefined);
  await sendAll(c, refund, [sponsor, poster]);
  assert.equal((await get(last)).step, 'refunded');
  assert.equal(await has(poster), remaining);
  const restored = (await c.getAccountInfo(ata))!;
  assert.ok(restored.owner.equals(TOKEN));
  assert.equal(await c.getBalance(poster.publicKey), refundBalance + rent - restored.lamports);
  assert.equal(await c.getAccountInfo(tokensOf(of(last), mint)), null);
  await refused(send(refund, poster), 4);
  ok('refund restored the closed poster account, CU ' + sim.cu);
  console.log('maximum simulated CU per transaction', Object.fromEntries(costs));
  console.log('bounty program: ALL PASSED');
});
