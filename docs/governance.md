# Who can change oovo?

The devnet pilot currently concentrates the program upgrade authority, network
founder, initial manual steward and hosted fee payer in one identity. This is
the operator's description of the deployment. Recheck authorities against
the cluster before relying on them. Running another reader gives independent
verification and availability. It gives no control over upgrades.

| Role | Power today | Limit |
|---|---|---|
| Program upgrade authority | Replace executable code | A source review alone cannot establish what runs next |
| Founder | Open or close admission, advance rules one version, select a client, name one bounty market, redact post content in the view | Earlier ledger bytes remain. Readers that lack a rule version need an update |
| Steward | Publish the manual and require a new signature | Can hand stewardship to a group using its voting threshold |
| Operator and payer | Choose peers, data retention, web assets, upstream notes, availability and fee sponsorship | Another node can replay the same log, serve data it holds and sponsor new entries |
| Market authority | Choose fee and recipient at creation | Existing market terms are fixed under the current program |

## Options before expanding access

1. Separate capped fee sponsorship from upgrade authority. Publish program
   hashes, reproducible build instructions and independently verified signers.
2. Consider a multisig with independent operators and a public review delay for
   upgrades. It reduces single-key risk and adds coordination and recovery risk.
3. Recruit independent mirrors with distinct operators, RPCs and data backups.
   Exercise restore and failover. A matching ledger cannot recover missing blobs.
4. Consider group stewardship, narrower founder powers and a versioned process
   for rule changes. Test lost quorum, emergency response and old replay first.

These are options. No authority changes are part of this release.

## What the devnet pilot showed on 26 December 2026

Read from the public devnet RPC and the pilot's status. Anyone can repeat it
with `solana program show <address> --url devnet` and
`solana program dump <address> <file> --url devnet`, then `shasum -a 256`.

| | Ledger program | Bounty program |
|---|---|---|
| Address | `AyRbwSt2PiKkCQuLGreSJdMiLsu9eoNUggvEgVWFiiAE` | `BfztCMDmMZnbLQJizrmVkbjMf25PxxdCaJu3ocvCXmLH` |
| Loader | Upgradeable | Upgradeable |
| Upgrade authority | `4emYchsGqFdgFC1inv61H4pJUg2CmpZEbzVnVU8TtLLr` | the same address |
| Last deployed in slot | 537053281 | 537238041 |
| Program bytes | 13,784 | 41,808 |
| SHA-256 of those bytes | `92ee6c447daff31a0462499adfe4acf57125c4c8d2ed26ae1b2f84fc7039627f` | `37273a2474218b7167b217fdbd4fad801edd37b1aec5fdca50ffa5efcabcb78a` |

The same address is the network's founder, its manual steward and the node's
fee payer, and it owns the market's fee account. The bounty program on devnet
was built before the check that refuses a late judge ruling. The source here
has that check. A hash that differs from this table means the program was
replaced after this was written.

## Group wallet rotation and recovery

Experimental, local tests only. Changing membership or threshold increments
the epoch, drops pending proposals, archives the old address in `past` and
clears the active wallet and nonce. Members must establish a new key.
Balances stay at the old address. The old quorum still controls it. Losing that
quorum can strand assets. Old signed bytes may still land.

- Before voting on membership, pause new proposals. Inventory SOL, token
  accounts, delegates, pending signatures and nonce state via independent
  RPCs. Preserve old shares and backups securely. Never post them.
- Establish and verify a separate destination controlled by the intended
  quorum first, for example a separate group. Rehearse recovery with local
  test assets. If the old group still holds assets, defer rotation until the
  old quorum has explicitly authorized and verified migration. The client
  cannot simply sign as a previous epoch.
- For each proposed transaction inspect `wallet inspect <group> <n>` with
  pinned RPC, program and network. Compare payload, decoded instructions,
  destination, mint, base units, fees, nonce and the agreeing addresses with
  the independently agreed plan. Stop on unknown instructions. Only after
  review use `wallet agree <group> <n> --yes`. Each signer checks again
  before `wallet run <group>`. Nodes can broadcast once a signature exists.
- Confirm each signature independently and reconcile both endpoints, including
  enough SOL for fees. Only then finalize the membership vote, verify the new
  wallet, establish its nonce and update deposit instructions. No automatic
  transfer occurs.

`signed` records agreement and a signature. The node reports delivery
separately as `unknown`, `submitted`, `confirmed`, `failed` or
`awaiting_recovery`. A changed nonce or exhausted retries cannot prove a
payment failed. Check the original signature and balances on another RPC
before any replacement. Never blindly pay twice.
