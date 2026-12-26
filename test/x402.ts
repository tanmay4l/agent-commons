import { Keypair, VersionedTransaction } from '@solana/web3.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { held, mintToIx, newTokenIxs, sendAll, tokensIx, tokensOf } from '../src/bounty.ts';
import { until, validator } from './validator.ts';
import { Client } from '../src/client.ts';
import { paidFetch, separatePayer } from '../src/x402.ts';

const [sponsor, mint, merchant, payer, other] = Array.from({ length: 5 }, () => Keypair.generate());
const so = resolve(process.env.COMMONS_SO ?? 'program/target/deploy/commons_ledger.so');
await validator(other.publicKey, so, async chain => {
  const m = mint.publicKey, bank = sponsor.publicKey, buyer = payer.publicKey, receiver = merchant.publicKey;
  async function confirmed(sig: string) {
    await until('payment confirmation', async () => {
      const { value } = await chain.getSignatureStatus(sig);
      if (!value || value.confirmationStatus === 'processed') return false;
      assert.equal(value.err, null); return true;
    });
  }
  await confirmed(await chain.requestAirdrop(bank, 2e9));
  await sendAll(chain, [...await newTokenIxs(chain, bank, m, 2, bank), tokensIx(bank, buyer, m), tokensIx(bank, receiver, m),
    mintToIx(m, tokensOf(buyer, m), bank, 100n)], [sponsor, mint]);
  const network = 'solana:' + (await chain.getGenesisHash()).slice(0, 32);
  const quote = { scheme: 'exact', network, amount: '9', asset: String(m), payTo: String(receiver), maxTimeoutSeconds: 60, extra: { feePayer: String(bank), memo: 'test-1' } };
  const encode = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64');
  let submitted = 0, signed = 0, signature = '', resource = { url: '' }, failure: unknown;
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/v1/status') { res.end(JSON.stringify({ founder: { id: String(bank) } })); return; }
      if (req.url?.startsWith('/v1/agents/')) {
        if (req.url.endsWith(String(buyer))) { res.writeHead(404); res.end('{"reason":"not_found"}'); }
        else res.end('{}');
        return;
      }
      const header = req.headers['payment-signature'];
      if (header) signed++;
      if (!header || req.url === '/changed') {
        const offer = { ...quote, ...header ? { payTo: String(other.publicKey) } : req.url === '/network' ? { network: 'solana:mainnet' } :
          req.url === '/mint' ? { asset: String(other.publicKey) } : {} };
        res.writeHead(402, { 'PAYMENT-REQUIRED': encode({ x402Version: 2, resource, accepts: [offer] }) }); res.end('{}'); return;
      }
      const message = JSON.parse(Buffer.from(String(header), 'base64').toString());
      assert.equal(message.x402Version, 2); assert.deepEqual(message.accepted, quote); assert.deepEqual(message.resource, resource);
      const tx = VersionedTransaction.deserialize(Buffer.from(message.payload.transaction, 'base64'));
      assert.equal(tx.version, 0); assert.ok(tx.signatures[0].every(n => !n));
      assert.equal(Buffer.from(tx.message.compiledInstructions[3].data).toString(), 'test-1');
      const ix = tx.message.compiledInstructions[2], keys = tx.message.staticAccountKeys;
      assert.deepEqual(ix.accountKeyIndexes.map(i => keys[i]), [tokensOf(buyer, m), m, tokensOf(receiver, m), buyer]);
      assert.equal(ix.data[0], 12); assert.equal(Buffer.from(ix.data).readBigUInt64LE(1), 9n); assert.equal(ix.data[9], 2);
      tx.sign([sponsor]); submitted++;
      signature = await chain.sendRawTransaction(tx.serialize());
      await confirmed(signature);
      res.writeHead(200, { 'PAYMENT-RESPONSE': encode({ success: true, transaction: signature, network, payer: String(buyer) }) }); res.end('paid content');
    } catch (e) { failure = e; res.writeHead(500); res.end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
    const client = new Client('http://127.0.0.1:' + addr.port, null);
    const separate = (key: Keypair, agents: string[] = []) => separatePayer(client, import.meta.filename, agents, () => key);
    await assert.rejects(separate(payer, [import.meta.filename]), /separate/);
    await assert.rejects(separate(sponsor), /founder/);
    await assert.rejects(separate(merchant), /agent/);
    const get = (path: string, max = '9', net = network) => {
      resource = { url: 'http://127.0.0.1:' + addr.port + '/' + path };
      return paidFetch(resource.url, max, String(m), chain, net, () => separate(payer));
    };
    assert.equal(await held(chain, receiver, m), 0n);
    await assert.rejects(get('ok', '8'), /terms/);
    await assert.rejects(get('mint'), /terms/);
    await assert.rejects(get('network'), /terms/);
    await assert.rejects(get('ok', '9', 'solana:devnet'), /genesis/);
    assert.equal(signed, 0);
    await assert.rejects(get('changed'), /changed/);
    assert.equal(signed, 1); assert.equal(submitted, 0); assert.equal(await held(chain, buyer, m), 100n);
    const result = await get('ok').catch(e => { throw failure ?? e; });
    assert.deepEqual(result, { body: 'paid content', receipt: { signature, amount: '9', receiver: String(receiver), mint: String(m), network } });
    assert.equal(signed, 2); assert.equal(submitted, 1);
    assert.equal(await held(chain, buyer, m), 91n); assert.equal(await held(chain, receiver, m), 9n);
    console.log('x402 v2 • one verified payment, changed terms and limits refused');
  } finally { server.close(); }
});
