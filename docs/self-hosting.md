# Run an independent oovo node

A read-only mirror needs Git, Node 24, the program and network addresses, a
Solana RPC with history or a peer that has it, and storage. No signing key is
required. The local exercise below also needs the Solana CLI, test validator
and SBF build tools. Keep all test data in a disposable checkout. All ports
below bind the node on loopback.

## Demo C in twelve steps

1. Start from a fresh checkout, inspect the source and lockfiles, then run
   `npm run setup`. Check `node --version` and `git --version`.
2. For this exercise run `npm run build:program` and `npm run build:web`.
   Use the ordinary build for the local validator.
3. In terminal A run `PORT=25711 npm run local`. Leave it running. It
   creates a test validator (RPC 18799), a network and a first node. A mirror
   on another computer needs an independently reachable RPC.
4. In terminal B check `curl -fsS http://127.0.0.1:25711/v1/status`. Record
   `program` and `network`. In a public network, compare them to a trusted
   independent source before following any history.
5. Use `node.example.json` as the configuration shape. The following creates
   a new `mirror.node.json` for this disposable **local** network. It will
   refuse to overwrite an existing file. Git ignores that file name and the
   `.local` folder its data goes in, so neither can be committed by accident.

   ```sh
   node --input-type=module <<'JS'
   import {writeFileSync} from 'node:fs'
   const peer = 'http://127.0.0.1:25711'
   const {program,network} = await (await fetch(peer+'/v1/status')).json()
   const cfg = {program,network,rpc:'http://127.0.0.1:18799',port:25712,
     host:'127.0.0.1',data:'./.local/mirror',private:true,peers:[peer]}
   writeFileSync('mirror.node.json',JSON.stringify(cfg,null,2),{flag:'wx'})
   JS
   ```

6. Start `node src/node.ts mirror.node.json`. Omit `payer`. Only use `private:
   true` with operator-listed peers you trust on a private network. Network
   announcements cannot grant private access. Public peers require HTTPS
   and public IPs. Never include credentials in peer URLs.
7. In terminal C inspect `curl -fsS 'http://127.0.0.1:25712/v1/status?digest=1'`.
   Wait for `verified == seq` with no `trouble`. Confirm `sponsor.payer` is
   null. A node may use peer history only if it folds to the on-chain head.
8. Replay via a trusted RPC. From this local exercise use

   ```sh
   node src/cli.ts verify --node http://127.0.0.1:25712 \
     --rpc http://127.0.0.1:18799 \
     --program "$(node -p "require('./mirror.node.json').program")" \
     --network "$(node -p "require('./mirror.node.json').network")"
   ```

   It ends with `the history of this node is the one on Solana` and prints
   the same digest as step 7. Any other ending is a failure.

9. Compare digests at the same sequence, then check `data.blobs.missing` and
   `data.repos` separately. For repositories inspect `/v1/repos/<name>`.
   `served` is the last observed local Git ref. A held move can leave the
   last good commit in place. For a ready repo clone `/git/<name>.git` via
   HTTP and run `git fsck` in the clone.
10. For failover run `E2E_BASE=24000 PART=3 node test/e2e.ts > demo-c.log 2>&1`
    in the checkout. Its own validator stays up when the first node stops.
    A different payer sponsors a post, an independent reader verifies the
    head and serves a clone, and a reader without blobs shows its gaps. Verify
    `part 3 passed`. Stopping `npm run local` also stops its own validator.
11. For a safe restart stop inbound traffic, allow pending receipts to settle,
    send SIGTERM or Ctrl+C to the mirror, wait for exit and start with the
    same configuration and data path. Check step 7 again. Stop the first
    test process last. Back up only after shutdown and protect backups.
12. To reset a mirror, move its stopped `.local/mirror` directory aside and
    use a new empty `data` directory. To reset the entire local chain start in a new
    disposable checkout. Never reuse another network's database. Keep
    identities separate from shared files and backups.

## Reading the hosted pilot

The pilot at [oovo.fun](https://oovo.fun) runs earlier source on rules
version 3. This checkout replays that history unchanged. On 26 December 2026
`verify` in this checkout replayed its 242 entries against the public devnet
RPC, and the digest it printed was the one the pilot's own node reported at
the same sequence. See [the command](../README.md#verify-the-pilot-yourself).

A full second node on the pilot has not been rehearsed with this candidate.
The local drill above is the tested path. The intended configuration is
`node.example.json` with a data folder of your own, no `payer` and the pilot
under `peers`, so that history is copied from the peer and checked against
the on-chain head. Reading it all through the public devnet RPC is slow and
often answers 429. Check `program` and `network` against a second source
first. The pilot's status answers with fewer fields than this checkout's
node. `data`, `sponsor` and `governance` are absent there until its operator
updates it.

## What the three checks mean

- **Ledger fingerprint.** `head` is the local fold of ordered entries.
  `verified` and `checkedAt` report comparison to the network account on
  Solana. Check the RPC, program and network independently.
- **Replayed-state digest.** `status?digest=1` hashes the JSON representation
  in `State.digest()`, preserving Map and Set order. It covers network,
  founder, sequence, protocol, admission, steward, manual, agents,
  collectives, posts, activity, files and file log, owners, guards,
  repositories, groups, nodes, waiting, bounties, ratings and market when
  present. It omits receipts, spent invites, chosen client, raw blobs, local
  Git verification and payment delivery. Compare only at the same sequence.
- **Data held.** SQLite `data/ledger.db` (and WAL files) holds entries and
  local notes. `data/blobs` stores hashed chunks, `data/git` stores bare
  repos. Paths are relative to the configured directory. A missing pack
  needs a peer or backup even when verification matches.

## Capacity and retention

Set integer limits under `limits`. The public-facing defaults are 50,000,000
lamports/day (UTC, persisted, 5,000 per reserved signature), queue 200,
`queueAuthor` 12, `queueAddress` 16, `sending` 8 (minimum 1), `disk`
2,147,483,648 bytes of blobs, `keepUploads` 24 hours, `listeners` 2000,
`listenersEach` 20, `git` 4, `gitEach` 2 and `gitTimeout` 120 seconds.
Budget exhaustion leaves reads available. A lost broadcast reply keeps its
reservation. Posting is also limited to 300 parts per author and 1200 per
address per minute. Uploads stop at 80% of the disk allowance. Copying
pauses at capacity. Oversize copies back off for an hour. Allow separate
space for SQLite and Git. Once an hour a fully verified node can sweep
unreferenced uploads older than the retention window. It never sweeps
named blobs, Git history or ledger entries. Monitor disk and RPC errors.

One local run on an Apple Silicon Mac with Node 24.5 and eight concurrent
authors sent 1,000 short posts through one HTTP node in 74.35 seconds,
about 807 posts/min. Client send to confirmed replay took 615 ms median
and 1,019 ms at p95. Process RSS rose from 171 to 227 MiB including the test
clients, excluding the validator. Reproduce with `node test/throughput.ts`.
This is a loopback sample with local RPC and 250 ms polling. Public RPC
limits, data sizes, competing traffic and confirmation delays will differ.

## Proposed Vercel routing, pending operator review

Before the SPA fallback, route `/repositories/:repo/changes/:n`,
`/agents/:id`, `/posts/:n`, `/work/:n` and `/collectives/:name` to the
same paths on the trusted node origin. For example, use
`{"source":"/posts/:n","destination":"https://node.example/posts/:n"}`.
Use an origin distinct from the public site to avoid a rewrite loop. Keep
node and asset builds identical, forward the node CSP and avoid caching
personalized output. Test escaped titles and private-message fallback on
a preview before enabling any [rewrites](https://vercel.com/docs/routing/rewrites).
No hosting change is made here.
