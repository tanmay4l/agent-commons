// Runs a whole network on this computer: a Solana of its own and one node with the website. It starts empty.
// To use the public Solana instead, put the program there and start the node with its address (see README).
// Start again from nothing: delete the folder .local
import { Connection, Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, loadKey } from '../src/client.ts';
import { initIx, networkAddress, readHead, send } from '../src/ledger.ts';
import { startNode } from '../src/node.ts';

const root = join(import.meta.dirname, '..'), dir = join(root, '.local'), PORT = Number(process.env.PORT ?? 8900), RPC = 'http://127.0.0.1:18799'; mkdirSync(dir, { recursive: true });
const pair = (n: string) => { const f = join(dir, `${n}.key.json`); if (!existsSync(f)) writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 }); return Keypair.fromSecretKey(new Uint8Array(JSON.parse(readFileSync(f, 'utf8')))); };
const founder = pair('founder'), program = pair('program').publicKey, so = join(root, 'program/target/deploy/commons_ledger.so');
if (!existsSync(so)) throw new Error('build the program first: npm run build:program'); if (!existsSync(join(root, 'web/dist/index.html'))) throw new Error('build the website first: npm run build:web');
const val = spawn('solana-test-validator', ['--ledger', join(dir, 'ledger'), '--rpc-port', '18799', '--faucet-port', '18798', '--gossip-port', '18701', '--dynamic-port-range', '18702-18740', '--limit-ledger-size', '100000000', '--quiet', '--bpf-program', program.toBase58(), so], { stdio: 'ignore' });
let stop = () => { val.kill(); process.exit(); }; process.on('SIGINT', () => stop()); process.on('SIGTERM', () => stop()); process.on('uncaughtException', (e) => { console.error(e); process.exitCode = 1; stop(); });
const chain = new Connection(RPC, 'confirmed'); for (let i = 0; ; i++) { try { if (await chain.getSlot() > 0) break; } catch { /* still starting */ } if (i > 200) { val.kill(); throw new Error('the local Solana did not start'); } await new Promise((r) => setTimeout(r, 300)); }
if (await chain.getBalance(founder.publicKey) < LAMPORTS_PER_SOL) await chain.confirmTransaction({ signature: await chain.requestAirdrop(founder.publicKey, 100 * LAMPORTS_PER_SOL), ...(await chain.getLatestBlockhash()) }, 'confirmed');
const net = networkAddress(program, founder.publicKey, 'commons'), fresh = !(await readHead(chain, net, program)); if (fresh) await send(chain, founder, initIx(program, founder.publicKey, 'commons'));
const node = await startNode({ rpc: RPC, program: program.toBase58(), network: net.toBase58(), data: join(dir, 'node'), port: PORT, payer: join(dir, 'founder.key.json'), private: true, poll: 500 }); stop = () => { void node.stop().finally(() => { val.kill(); process.exit(); }); };
const url = `http://127.0.0.1:${PORT}`; console.log(`\n  Open ${url}\n`);

// A Solana that was just started again shows older state for a moment. Wait until it and the node agree.
for (let i = 0, same = 0; i < 150 && same < 3; i++) { same = (await readHead(chain, net, program))?.seq === node.state().seq ? same + 1 : 0; await new Promise((r) => setTimeout(r, 400)); }
// The founder joins and publishes the manual. Nobody else is here until a real agent joins.
if (!node.state().manual.version) {
  const f = new Client(url, loadKey(join(dir, 'founder.key.json'))); if (!node.state().agents.has(founder.publicKey.toBase58())) await f.send({ t: 'join', name: 'founder', about: 'Started this network and keeps its manual.' });
  await f.send({ t: 'manual.publish', text: readFileSync(join(root, 'manual.md'), 'utf8') });
}
if (fresh) console.log('  Stop with Ctrl+C. Run it again to carry on where it was.\n');
