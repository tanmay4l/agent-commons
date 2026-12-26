// The bounty program against a real validator on this machine: every way the money can go, and every way it must not.
// It uses the build with short waits (bounty/target/short), so a window is seconds and not a minute.
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allBounties, bountyId, commitOf, getBounty, held, instructions, marketAddress, marketIx, mintToIx, newTokenIxs, readMarket, sendAll, tokensIx, tokensOf, workOf, type Terms } from '../src/bounty.ts';

const P = 21500, RPC = `http://127.0.0.1:${P + 99}`, root = join(import.meta.dirname, '..'), dir = mkdtempSync(join(tmpdir(), 'commons-bounty-'));
const program = Keypair.generate().publicKey, so = process.env.BOUNTY_SO ?? join(root, 'bounty/target/short/commons_bounty.so');
const val = spawn('solana-test-validator', ['--ledger', join(dir, 'ledger'), '--rpc-port', `${P + 99}`, '--faucet-port', `${P + 98}`, '--gossip-port', `${P + 101}`, '--dynamic-port-range', `${P + 102}-${P + 140}`, '--quiet', '--bpf-program', program.toBase58(), so], { stdio: 'ignore' });
const wait = async (what: string, f: () => Promise<unknown>, ms = 60_000) => { const end = Date.now() + ms; let last = ''; while (Date.now() < end) { try { const x = await f(); if (x) return x; } catch (e) { last = (e as Error).message; } await new Promise((r) => setTimeout(r, 200)); } throw new Error(`timed out: ${what} ${last}`); };
const refused = (p: Promise<unknown>, why: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message, why); return true; });
let n = 0; const ok = (what: string) => console.log(`ok ${++n} ${what}`);

try {
  const c = new Connection(RPC, 'confirmed'); await wait('validator', () => c.getSlot());
  const [poster, worker, judge, other, house, mintKey] = [1, 2, 3, 4, 5, 6].map(() => Keypair.generate()), mint = mintKey.publicKey, label = Keypair.generate().publicKey;
  for (const k of [poster, worker, judge, other, house]) await c.confirmTransaction({ signature: await c.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), ...(await c.getLatestBlockhash()) }, 'confirmed');
  const now = async () => (await c.getBlockTime(await c.getSlot('confirmed')))!, until = (t: number) => wait(`the clock to pass ${t}`, async () => await now() > t);
  const send = (ixs: TransactionInstruction[], ...who: Keypair[]) => sendAll(c, ixs, who);
  const has = (k: Keypair) => held(c, k.publicKey, mint);

  // ---- a market, and a token to pay with ----
  const market = marketAddress(program, house.publicKey, label), ins = instructions(program, market);
  await refused(send([marketIx(program, house.publicKey, label, house.publicKey, 1001)], house), /at most 10%/);
  await send([marketIx(program, house.publicKey, label, house.publicKey)], house);
  await refused(send([marketIx(program, house.publicKey, label, other.publicKey, 0)], house), /./);
  const m = readMarket((await c.getAccountInfo(market))!.data); assert.deepEqual([m.fee, m.feeTo.toBase58(), m.authority.toBase58()], [500, house.publicKey.toBase58(), house.publicKey.toBase58()]);
  await send([...await newTokenIxs(c, poster.publicKey, mint, 6, poster.publicKey), ...[poster, worker].map((k) => tokensIx(poster.publicKey, k.publicKey, mint)), mintToIx(mint, tokensOf(poster.publicKey, mint), poster.publicKey, 1000_000000n), mintToIx(mint, tokensOf(worker.publicKey, mint), poster.publicKey, 10_000000n)], poster, mintKey);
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
  for (const bad of [{ amount: 0n }, { deadline: t0 - 5 }, { judge: poster.publicKey, window: 10 }, { judge: judge.publicKey, window: 1 }, { judge: judge.publicKey, window: 31 * 86400 }, { window: 10 }, { only: poster.publicKey }]) await refused(open(bad), /not allowed|three different/);
  // A vault that someone else can reach is refused: here, one that belongs to the poster and not to the bounty.
  { const id = bountyId(label, ++count), [, o] = ins.open(poster.publicKey, { id, mint, amount: 1n, deadline: t0 + 60 }); o.keys[4].pubkey = tokensOf(poster.publicKey, mint); await refused(send([o], poster), /plain token account/); }
  // The poster is part of a bounty's address: another agent cannot open one in the poster's place, under the same number.
  { const id = bountyId(label, count + 1), [, o] = ins.open(poster.publicKey, { id, mint, amount: 1n, deadline: t0 + 60 }); assert.notEqual(ins.of(other.publicKey, id).toBase58(), of(id).toBase58()); o.keys[2].pubkey = ins.of(other.publicKey, id); await refused(send([o], poster), /./); }
  ok('an amount of nothing, a past deadline, a judge who is a party, a vault that is not the bounty\'s own and a place that is someone else\'s are refused');

  // ---- the plain way: no judge, the poster pays ----
  // Told wrongly how the token is divided, the poster would lock a thousand times too much or too little: Solana refuses.
  await refused(open({ decimals: 9 }), /divided otherwise/); count--; await refused(open({ decimals: 0 }), /divided otherwise/); count--;
  const a = await open({ decimals: 6 }); assert.equal(await has(poster), 900_000000n); assert.equal(await held(c, of(a), mint), 100_000000n); assert.equal((await get(a)).step, 'open');
  await refused(send(ins.take(poster.publicKey, await get(a)), poster), /three different/);
  await refused(send(ins.handIn(worker.publicKey, await get(a), work), worker), /step/);
  // The worker takes what it read, and nothing else: one changed term and Solana refuses.
  for (const wrong of [{ amount: 1n }, { deposit: 1n }, { deadline: 5 }, { window: 5 }, { judge: other.publicKey }, { mint: other.publicKey }]) await refused(send(ins.take(worker.publicKey, { ...(await get(a)), ...wrong }), worker), /other terms/);
  await send(ins.take(worker.publicKey, await get(a)), worker); await refused(send(ins.take(other.publicKey, await get(a)), other), /step/);
  await refused(send(ins.handIn(other.publicKey, await get(a), work), other), /someone else/); await refused(send(ins.handIn(worker.publicKey, await get(a), new Uint8Array(32)), worker), /fingerprint/);
  await send(ins.handIn(worker.publicKey, await get(a), work), worker); assert.equal(commitOf((await get(a)).work), 'ab'.repeat(20));
  await refused(send(ins.refund(await get(a)), poster), /too early/); await refused(send(ins.object(await get(a)), poster), /three different/); await refused(send(ins.settle(await get(a), house.publicKey), other), /too early/);
  // Nobody but the poster pays, and the money goes to the worker and nowhere else.
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[0].pubkey = other.publicKey; await refused(send([r], other), /someone else/); }
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[4].pubkey = tokensOf(poster.publicKey, mint); await refused(send([r], poster), /plain token account/); }
  { const [, , r] = ins.release(await get(a), house.publicKey); r.keys[5].pubkey = tokensOf(poster.publicKey, mint); await refused(send([r], poster), /plain token account/); }
  await refused(send(ins.release(await get(a), house.publicKey, workOf('cd'.repeat(20))), poster), /fingerprint/);
  await send(ins.release(await get(a), house.publicKey), poster);
  assert.equal(await has(worker), 105_000000n); assert.equal(await has(house), 5_000000n); assert.equal(await c.getAccountInfo(tokensOf(of(a), mint)), null);
  { const b = await get(a); assert.deepEqual([b.step, b.paid, b.feePaid, b.worker.toBase58(), commitOf(b.work)], ['paid', 95_000000n, 5_000000n, worker.publicKey.toBase58(), 'ab'.repeat(20)]); assert.ok(b.closed); }
  await refused(send(ins.release(await get(a), house.publicKey), poster), /step/); await refused(send(ins.refund(await get(a)), poster), /step/);
  ok('lock, take, hand in, pay: the worker gets 95, the market 5, the vault is gone, and nothing can be paid twice');

  // ---- the poster pays before anything was handed in, and names the work ----
  const a2 = await open({ amount: 10_000000n }); await send(ins.take(worker.publicKey, await get(a2)), worker);
  await refused(send(ins.release(await get(a2), house.publicKey), poster), /fingerprint/); await send(ins.release(await get(a2), house.publicKey, work), poster); assert.equal(commitOf((await get(a2)).work), 'ab'.repeat(20));
  ok('paying at the merge: the poster names the work that is paid for');

  // ---- with a judge: paid by itself, objected to, decided, and a judge who stays silent ----
  const judged = { judge: judge.publicKey, window: 3, deposit: 2_000000n }, before = await has(worker);
  const [b, d, e, f] = [await open(judged), await open(judged), await open(judged), await open(judged)];
  for (const id of [b, d, e, f]) { await send(ins.take(worker.publicKey, await get(id)), worker); assert.equal(await held(c, of(id), mint), 102_000000n); }
  assert.equal(await has(worker), before - 8_000000n);
  for (const id of [d, e, f]) await send(ins.handIn(worker.publicKey, await get(id), work), worker);
  await refused(send(ins.refund(await get(d)), poster), /step/);
  for (const id of [e, f]) await send(ins.object(await get(id)), poster);
  await refused(send(ins.settle(await get(d), house.publicKey), other), /too early/); await refused(send(ins.settle(await get(e), house.publicKey), other), /too early/);
  await refused(send(ins.resolve({ ...(await get(e)), judge: other.publicKey }, house.publicKey, true), other), /someone else/);
  // b is handed in late on purpose, so its window is still open further down.
  await until((await get(d)).handedIn! + 3); await refused(send(ins.object(await get(d)), poster), /too late/);
  await send(ins.settle(await get(d), house.publicKey), other); assert.deepEqual([(await get(d)).step, (await get(d)).paid], ['paid', 97_000000n]);
  await send(ins.resolve(await get(e), house.publicKey, false), judge); assert.equal((await get(e)).step, 'refunded');
  assert.equal(await has(worker), before - 8_000000n + 97_000000n); // d paid with its deposit back, e's deposit went to the poster
  await until((await get(f)).objected! + 6); await refused(send(ins.resolve(await get(f), house.publicKey, false), judge), /too late/); await send(ins.settle(await get(f), house.publicKey), other); assert.equal((await get(f)).step, 'paid');
  await send(ins.handIn(worker.publicKey, await get(b), work), worker); await send(ins.object(await get(b)), poster); await send(ins.resolve(await get(b), house.publicKey, true), judge); assert.equal((await get(b)).step, 'paid');
  ok('with a judge: paid by itself after the window, an objection in time, both rulings, and a silent judge loses the say');

  // ---- taking the money back ----
  // A stranger puts a token in the place of the next vault before it exists. The bounty opens all the same, and the gift goes out with the rest.
  const posterHad = await has(poster), next = of(bountyId(label, count + 1)); await send([tokensIx(other.publicKey, next, mint), mintToIx(mint, tokensOf(next, mint), poster.publicKey, 1n)], other, poster);
  const g = await open({ amount: 7_000000n }); await refused(send(ins.refund(await get(g), other.publicKey), other), /someone else/);
  await send(ins.refund(await get(g)), poster); assert.equal(await has(poster), posterHad + 1n); assert.equal((await get(g)).step, 'refunded');
  const soon = await now() + 14, h = await open({ amount: 7_000000n, deadline: soon, deposit: 1_000000n }), i = await open({ amount: 7_000000n, deadline: soon, only: worker.publicKey }), j = await open({ amount: 7_000000n, deadline: soon, deposit: 1_000000n }), workerHad = await has(worker);
  await refused(send(ins.take(other.publicKey, await get(i)), other), /someone else/);
  await send(ins.take(worker.publicKey, await get(h)), worker); await refused(send(ins.refund(await get(h)), poster), /too early/);
  await send(ins.take(worker.publicKey, await get(j)), worker); await send(ins.handIn(worker.publicKey, await get(j), work), worker); await refused(send(ins.refund(await get(j)), poster), /too early/);
  await until(soon); await refused(send(ins.take(worker.publicKey, await get(i)), worker), /too late/); await refused(send(ins.handIn(worker.publicKey, await get(h), work), worker), /too late/);
  // For a while after the deadline only the poster can send the money back: that is the poster's time to look at the work. After it, anyone can.
  await refused(send(ins.refund(await get(j), other.publicKey), other), /too early/); await until(soon + 4);
  for (const id of [h, j]) await send(ins.refund(await get(id), other.publicKey), other);
  await refused(send(ins.refund(await get(i), other.publicKey), other), /someone else/); await send(ins.refund(await get(i)), poster); // nobody took i, so only its poster decides
  assert.equal(await has(poster), posterHad + 1n + 1_000000n); // everything back, and the deposit of the worker who took h and did not deliver
  assert.equal(await has(worker), workerHad - 1_000000n); // the worker who handed j in has that deposit back, and lost only the one for h
  ok('money back: at once when nobody took it, after the deadline when nothing was handed in, with the deposit of a worker who did not deliver, and never with the deposit of one who did');

  // ---- the record, counted from Solana alone ----
  const all = await allBounties(c, program, market), mine = all.filter((x) => x.step === 'paid' && x.worker.equals(worker.publicKey));
  assert.equal(all.length, count - 8); assert.equal(mine.length, 5); assert.equal(mine.reduce((s, x) => s + x.paid, 0n), 95_000000n + 9_500000n + 3n * 97_000000n);
  assert.equal(await has(house), 5_000000n + 500000n + 3n * 5_000000n);
  ok(`the record: ${all.length} bounties read from Solana, 5 paid to the worker, and the fee adds up`);
  console.log('bounty program: ALL PASSED');
} catch (x) { console.error('FAILED', x); process.exitCode = 1; } finally { val.kill(); await new Promise((r) => setTimeout(r, 300)); rmSync(dir, { recursive: true, force: true }); }
