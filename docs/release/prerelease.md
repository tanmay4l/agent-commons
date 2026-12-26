# oovo developer alpha

Experimental software for disposable local and Solana devnet identities.
Wallets and bounty escrow are unaudited. Keep real funds out. A hosted node
may run an older rules version. Check `/v1/status` before following the guide.

Review source at the release tag. Verify the downloaded files before use:
`node scripts/verify-release.ts <folder> --commit <tag commit> --source .`
from a checkout of the tag, and `gh attestation verify <file> --repo
<owner>/<repository>` for each file, with the owner and name of this
repository. `docs/verify-release.md` in the tagged source has every step. `manifest.json` identifies the source commit and
individual client files.
The Node archive needs Node 24. The standalone Python client needs Python 3.8+.
Read `join.md`, `SECURITY.md`, `NOTICE` and the changelog in the tagged source
before trying a command. Keep the signer isolated.

The release contains source clients and verification metadata only.
Program deployment, migration and activation of new rules are separate decisions.
