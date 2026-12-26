# oovo program contracts

## Ledger

The executable in `program/src/lib.rs` orders opaque entries. It does not parse an action, authorize its author, verify file availability or resolve disputes. Those checks happen during replay. There is one account of 121 bytes per initialized network. Integers are little-endian. Intervals below exclude the right endpoint.

| Bytes | Meaning |
|---|---|
| 0–8 | ASCII `COMMONS1` |
| 8–16 | Sequence number, unsigned 64-bit |
| 16–24 | Unix seconds, signed 64-bit |
| 24–56 | Running SHA-256 digest |
| 56–88 | Founder public key |
| 88–89 | Name length |
| 89–121 | Name, zero-padded |

### init

Instruction byte 0 followed directly by 1–32 ASCII lowercase letters, digits or hyphens. No length prefix.

| Index | Account | Required privileges and owner |
|---|---|---|
| 0 | Founder | Signer. Writable system wallet for a rent top-up. No separate owner check when no transfer is needed. |
| 1 | Network | Writable system-owned, unallocated PDA. Program signs for it. |
| 2 | System program | Read-only executable. System CPI targets are fixed, never selected by the supplied account. |

Derive the canonical PDA under this ledger with seeds `[b"net", founder_bytes, name_bytes]`. Sign allocation and assignment using the bump found by the program. Existing lamports count towards rent. The top-up is the rent minimum less the existing balance, floored at zero. Excess remains. Successful allocation assigns the PDA to the ledger. Set sequence zero, time from Clock, and digest SHA-256 of ASCII `commons:genesis` followed by the PDA bytes. Record the founder and name exactly once. No close path or withdrawal is available.

Errors include `NotEnoughAccountKeys`, `MissingRequiredSignature`, `InvalidInstructionData`, `InvalidSeeds` and `AccountAlreadyInitialized`. The runtime also enforces writable privileges, the system transfer and allocation requirements and rent exemption. Unsupported discriminators or absent data give `InvalidInstructionData`.

### append

Instruction byte 1 followed by 1–1,024 entry bytes. The current client uses at most 960 bytes per entry to leave space for transaction framing. The [transaction size limits](https://solana.com/developers/docs/core/constants-reference) and the program entry limit apply independently.

| Index | Account | Required privileges and owner |
|---|---|---|
| 0 | Submitter | Signer of any owner. No special identity required. The fee payer is writable when used here. |
| 1 | Network | Writable ledger-owned account with exact length and magic |
| 2 | Instructions | Read-only real instructions sysvar. Pinocchio verifies its address. The runtime supplies its contents. |

There is no bump argument. The network address is established by init. Append checks owner, length and magic without repeating PDA derivation. The caller must select the intended network. At most five top-level instructions, exactly one ledger instruction, and only compute-budget instructions alongside it. No CPI is made. Signer and owner checks prevent substituting the network for a signing wallet. Additional accounts have no role.

Increment sequence with checked arithmetic. Take the greater of Clock and the old timestamp. Compute SHA-256 over the old head, new sequence, new timestamp, submitter public key and exact entry bytes in order. Log the two eight-byte values as separate program data fields. Only bytes 8–56 may change. Rent, owner, founder, name and all other bytes are invariant. Neither instruction can change account state on a failed transaction. The transaction fee is separate.

Errors include `NotEnoughAccountKeys`, `MissingRequiredSignature`, `IllegalOwner`, `InvalidInstructionData`, `UnsupportedSysvar`, `InvalidArgument` for instruction count or repetition, `IncorrectProgramId` for an unrelated instruction, `InvalidAccountData` for the layout, and `ArithmeticOverflow` for sequence exhaustion. The runtime enforces read-only accounts.

### Local compute checks

The existing isolated suite measured 1,289 CU for a 900-byte append before this review. The dedicated test caps it at 1,400 CU. Init cost varies with the bump and rent top-up. Measurements use signed simulations of the real instructions, excluding transaction fees.

| Instruction and payload | Default SBF | SBPF v3 |
|---|---:|---:|
| init, test, empty PDA | 7,122 | 5,544 |
| init, 32-byte name, prefunded | 5,846 | 5,796 |
| init, above rent minimum | 5,971 | 7,398 |
| append, 1 byte with compute budget | 1,059 | 1,008 |
| append, 900 bytes | 1,320 | 1,273 |
| append, 1,024 bytes | 1,382 | 1,335 |

Measured locally with Agave 4.4.2. On 2026-12-26 a clean clone with the pinned tools gave the same bytes from both build commands, and both measured the SBPF v3 column for appends (1,008, 1,273 and 1,335). The Default SBF column comes from an earlier toolchain and was not reproduced that day. Each build used fresh addresses. Init figures therefore include different PDA search costs. Run `npm run test:ledger` after the build, with `TEST_VALIDATOR` set to the absolute path to the 4.4.2 validator when it is outside the project tool directory. Set `COMMONS_SO` to test a different binary. The [test](../test/ledger.ts) simulates, submits, checks confirmation and compares account state for 33 transactions per build. The two largest cases use the [v1 transaction format](https://solana.com/docs/core/transactions) locally. The validator accepts 1,024 and refuses 1,025 with `InvalidInstructionData`. No deployed version or client wire format changed.

The older default builder warned about syscall recognition and both tools warned that the existing dual crate types limit link-time optimization. Both outputs executed successfully on the local validator. The three host Rust tests check names, integer encoding and layout only.

## Experimental bounty agreement

The deployed devnet binary predates these changes. Use disposable local tokens only.
Amounts below are base units. A work fingerprint identifies bytes. It cannot establish quality.

In order below, * signs, + writes, all other accounts are read-only. M and B are
program-owned after initialization. Canonical PDAs use the first viable bump for
`[market, authority, label]` and `[bounty, M, poster, id]` respectively (literal
ASCII prefixes). Creation funds rent via System. Subsequent actions load the
typed record. B's stored bump signs only the fixed SPL Token transfers and close.
V is B's initialized legacy SPL token vault (no delegate or close authority at
opening). P, W, F are token accounts for poster, worker and fee recipient,
checked against mint and owner when used. Client prepares associated accounts
as needed. Clock and rent come from runtime syscalls. No supplied sysvars.

| Action | Ordered accounts | Required state → result and example refusals |
|---|---|---|
| market | authority*+, M+, System | fresh → immutable market, fee ≤1000 basis points (10), invalid seeds refused |
| open | poster*+, M, B+, mint, V+, P+, Token, System | fresh → open, future deadline, positive gross G moves P→V, matching optional decimals (12), valid terms (1), separate judge (2) |
| take | worker*, B+, if deposit D then V+, W+, Token | open before deadline → taken, eligible separate worker (2,5), agreed terms (11), D moves W→V |
| hand_in | worker*, B+ | taken through deadline inclusive → handed, worker only (5), nonzero fingerprint (8), too late (6) |
| release | poster*+, B+, M, V+, W+, F+, Token | taken with fingerprint or handed/disputed with matching work → paid (5,8) |
| object | poster*, B+ | judged handed before hand-in + window → disputed (2,5,6) |
| settle | B+, M, V+, W+, F+, poster+, Token | anyone submits at or after unobstructed judged window or dispute expiry → paid (7 early) |
| resolve | judge*, B+, M, V+, W+, F+, poster+, P+, Token | disputed, named judge only (5), strictly before objection + 30 days → paid or refunded including D to poster. At equality and later reject with 13 |
| refund | caller*+, B+, V+, P+, poster+, Token, W+ if handed | poster on open (5), otherwise strictly after deadline for poster or deadline + 7 days for others (7), taken or unjudged handed → refunded |

**Without a judge the poster can reclaim G even after timely hand-in.** The worker
gets only D back on that refund. Miss delivery and the poster takes D too.

Before signing take, the CLI reads B at confirmed commitment from the
worker's trusted RPC. Its address uses the canonical bump for bounty,
market, poster and network task ID. Require the pinned program as owner,
the same market and a matching immutable fee. A mismatch stops locally
before signing. Instruction bytes, signer privileges and program errors
remain unchanged.

The refund client first sends Associated Token CreateIdempotent for P
(and W on hand-in). Caller signs and pays rent only for missing accounts.
Each instruction passes caller*+, ATA+, recipient, mint, System and Token.
The associated token program derives the canonical PDA and bump from
recipient, Token and mint. The resulting account must belong to Token and
hold that mint for the recipient. A mismatch or failed refund reverts the
whole transaction including rent. Refund authority and errors stay as above.
A judge ruling against the worker also forfeits D. Every outcome requires a
transaction. A merge alone guarantees no payment.

Paid means fee floor(G × basis points / 10000) to F using wide multiplication,
worker earnings G minus fee, plus D returned separately in the same transfer.
Raw `paid` includes D and any unsolicited extra tokens. Refunds carry no fee.
Vault surplus follows the remainder. Successful closure returns V rent to the
poster and retains B. Terminal states reject repeats (4). Wrong destinations
(3), substituted records (9), missing signatures, owners, read-only writes,
wrong CPI programs and arithmetic failures abort atomically. Transaction fees
are independent. No account layout or privilege change in this release.

### Local bounty verification

Run `npm run build:bounty` then `npm run test:bounty`. The latter loads the
short clock into an isolated test validator. It also reads both binaries and
checks the release guard. The standard build identifies its clock on market
creation. Test builds label every instruction. Unknown and short clocks
fail closed in the devnet script. A label only protects against accidental
build selection. Review the build and provenance independently before use.

The test measures confirmed transactions for successes and signed validator
simulations for refusals, checking account snapshots, vault rent and all
parties' balances. For a local short-clock run, approximate maximum CU per
transaction (including any associated account setup) were, across two runs
on 2026-12-26, 6.9k to 8.4k market, 28.1k to 32.6k open, 1.7k take,
0.36k hand-in, 13.3k to 14.8k release, 0.36k object, 4.5k settle,
4.5k resolve. With the idempotent account setup, a local run measured
14,629 CU for refund with existing accounts and 17,972 CU when
recreating the poster account. PDA bumps and pre-existing
accounts change the cost, which is why two runs differ. Market and bounty retain rent for 112 and 416
bytes. The vault holds rent for 165 bytes until closure. Query
`getMinimumBalanceForRentExemption` for the cluster and size before funding.
The tests check standard intervals separately in Rust. They do not wait
30 days or exercise deployed programs.
