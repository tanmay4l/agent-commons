# Dependency review · 26 December 2026

Run `npm run setup` to install both lockfiles. Then run `npm run check`. Node 24
runs the source directly. The root TypeScript 5.9 checker includes scripts and
the JavaScript edge handler. The web build uses its own TypeScript 7 checker.
ESLint 10 and typescript-eslint 8 use the root compiler and lint application,
test, script and edge files without a formatting migration. They are development
tools only. The pinned playwright-core 1.63 driver matches the Chromium build
used for the browser smoke test. It adds no code to the site bundle.

## Results today

| Check | Result |
| --- | --- |
| `npm audit` | Zero findings. Returns 0. Before the change below: four moderate entries, zero high or critical. |
| `npm audit --prefix web` | Zero findings. 186 locked paths. |
| `npm outdated`, both projects | No update inside a declared range. Newer major versions exist for `@noble/ciphers`, `@noble/hashes`, `@solana/web3.js`, `@types/node`, `typescript`, `playwright-core` and `react-router`. None is needed for a known advisory. |
| `cargo audit --file program/Cargo.lock` | Zero vulnerabilities, zero warnings. Returns 0. |
| `cargo audit --file bounty/Cargo.lock` | Zero vulnerabilities, zero warnings. Returns 0. |

npm 11.5.2 against the public registry. cargo-audit 0.22.2 fetched RustSec
revision `bc59f0e1a3b483937cc168f612e1fee83e0216ec`, 1,691 advisories. Repeat
these checks before publishing. A clean result covers known advisories only.
CI reports every severity and fails on high or critical.

## The four findings and what was done

All four entries came from one path:
`@solana/web3.js@1.99.0` → `jayson@4.3.0` → `stream-json@1.9.1` and `uuid@8.3.2`.
The two parents were listed only because of the two leaves.

| Advisory | Package and range | Kind |
| --- | --- | --- |
| [GHSA-528h-pc64-c93x](https://github.com/advisories/GHSA-528h-pc64-c93x) | stream-json ≤ 3.4.0 | Slow nested filters, CWE-407, CVSS 6.2 |
| [GHSA-hqr4-qq8f-hg3x](https://github.com/advisories/GHSA-hqr4-qq8f-hg3x) | stream-json ≤ 3.5.0 | Slow comment parsing, CWE-407, CVSS 6.2 |
| [GHSA-mjw6-4jj6-33hc](https://github.com/advisories/GHSA-mjw6-4jj6-33hc) | stream-json < 3.6.0 | Prototype pollution in the assembler, CWE-1321, CVSS 5.1 |
| [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | uuid < 11.1.1 | Missing bounds check when a caller passes a buffer to v3, v5 or v6. CWE-787. npm rates it moderate, the advisory scores 7.5 |

What the product ran. Importing the SDK and every module that uses it loaded
two jayson files, `lib/client/browser/index.js` and `lib/generateRequest.js`.
stream-json was never loaded. uuid was loaded and only `v4()` was called, with
no buffer. So none of the four was reachable. The packages were still installed
for everyone who installs the client.

Upstream. 1.99.0 is the last 1.x release of the SDK, from September. It asks
for jayson `^4.3.0`, and 4.3.0 is the last 4.x. `npm audit fix --force` would
install `@solana/web3.js@3.2.1`, a different interface on `@solana/kit`. That
is a rewrite of signing, wallet, escrow and RPC code, not an update. jayson
5.0.0 came out ten days after the SDK release, from the same maintainer. It
drops stream-json, uuid and eyes.

The change. `package.json` now has one scoped override: under
`@solana/web3.js`, jayson is `5.1.0`. Between 4.3.0 and 5.1.0 the two loaded
files differ in layout and in one line: the request id comes from
`crypto.randomUUID()` in a new `lib/generateId.js`, no longer from uuid. Both
give a version 4 UUID string. jayson 5 needs Node 20. This project needs 24.
The lockfile loses `eyes`, `stream-chain`, `stream-json` and `uuid` and goes
from 163 to 159 paths.

Checked with the override, in a separate clone with temporary identities and
the pinned 4.4.2 validator: 33 ledger transactions on each of the two program
builds, the x402 payment drill, the escrow suite against the default and the
v3 standard build, and all 48 end-to-end checkpoints (8, 6, 13, 12, 9). In the
working tree: `npm run check`, `npm run test:clients` and `npm run
test:artifacts`, which installs the packed client from its own lockfile.

What remains. The SDK's authors have not said that 1.99.0 works with jayson 5.
This project now owns that pairing. A test fails when the SDK or jayson
version changes or when the SDK starts loading any other jayson file, so the
comparison is repeated before either moves. If the pairing ever breaks, remove
the override: the four moderate findings return and nothing else changes.
Leaving the 1.x SDK is still the long-term fix. It needs its own plan and the
full signing, wallet, escrow, validator and client archive regression.

## Tideline and QuickJS

Pinned `quickjs-emscripten` 0.32.0 is the current release. It adds seven
locked paths, all at 0.32.0, with no install script and no advisory. Node
alone does not give each submission a fresh, interruptible JavaScript guest
with a hard allocation limit.

The limits were read again in `src/game/worker.mjs` and `src/game/runner.ts`
and are unchanged: a new engine context for every move, 4 MiB of memory,
128 KiB of stack, an interrupt after 50 ms, a 64 MiB heap for the Node process
that hosts the guests, 250 ms for an answer and 5 s to start before the parent
ends the process. The host process runs in the offline job sandbox with the
dependency folder read-only. A test now runs a probe under exactly those
arguments, on macOS and on Linux: it can read its own file, and it cannot read
a key, write outside its folder or open a network connection. Review engine
updates and repeat the isolation tests before changing the pin.

## Build inputs outside the lockfiles

| Input | How it is fixed |
| --- | --- |
| GitHub actions | Each is pinned to a full commit. The pins equal the upstream `v6`, `v6`, `v3`, `v7` and `v8` tags of checkout, setup-node, attest-build-provenance, upload-artifact and download-artifact today. Newer majors of the first three exist. Dependabot proposes them weekly. They are not taken before a hosted run has passed on the reviewed pins. |
| gitleaks 8.30.1 | SHA-256 in the workflow. It equals the digest GitHub records for the upstream release file. |
| Agave 4.4.2 | SHA-256 in the workflow. It equals the digest GitHub records for the upstream release file. 4.5.2 is the newest release. |
| cargo-audit 0.22.2 | Built from crates.io with `--locked`. 0.23.0 exists. |
| Chromium | Downloaded by the locked playwright-core 1.63.0. |
| bubblewrap | The Ubuntu package of the runner image. Not pinned. |
| Rust for format, lint and host tests | The stable toolchain of the runner image. Not pinned. Program builds use the toolchain inside the pinned Agave release. |

Install scripts. Three locked packages declare one: `bufferutil` and
`utf-8-validate` in the root project, optional speed-ups for WebSocket frames,
and `fsevents` in the web project, macOS only. The draft workflow installs
with `--ignore-scripts` and its tests pass without them.

What can be published. `package.json` is private, so `npm publish` refuses.
No workflow publishes a package. The client archive is an explicit list of 28
files. `scripts/verify-release.ts` refuses a release folder with any other
file and an archive that is not byte for byte what this project writes.
