# Cutting a prerelease · for maintainers

A release of oovo is four source files and nothing else. See
[verify a release](../verify-release.md) for what a user checks. This page is
the maintainer's side: what has to be true before a tag, what the workflow
refuses, how to review the draft and what to do when a run fails.

Nothing here publishes by itself. A tag makes a **draft prerelease**. A person
publishes it, or deletes it. No program is deployed and no network changes.

No hosted run of these workflows has happened yet. The steps below are
checked by `actionlint`, by the tests in `test/release.test.ts` and
`test/artifacts.ts`, and by local builds. The first real run may still need a
fix. Do it on a release candidate number you are ready to throw away.

## What the workflow refuses

`.github/workflows/release.yml` has two jobs. `build` runs dependency and test
code with a token that can only read. `draft` holds the token that writes the
release and signs the attestation. It installs nothing and runs no test.

| The run stops when | Where |
| --- | --- |
| the tag is not `v` plus the version in `package.json` | build |
| the version is not an `-alpha.N`, `-beta.N` or `-rc.N` prerelease | build |
| the tagged commit is not on the default branch | build |
| there is no successful `Developer alpha` run for a push of that exact commit | build |
| bubblewrap cannot start, so the containment tests could only be skipped | build |
| a test fails, or the tree is not clean after the build | build |
| `release/` is not exactly the four files, a checksum is wrong, the manifest names another commit, or the archive is not byte for byte a rebuild of the tagged source | build, and again in draft |
| a release or a draft with this tag already exists | draft |

A green branch run exists only for the last commit of a push. Tag that commit.

## Before the tag

1. Set the version in `package.json` and `package-lock.json`, add the
   `CHANGELOG.md` entry, and merge to the default branch through a pull request.
2. Wait until both jobs of `Developer alpha` are green for that commit on the
   default branch.
3. In a clean clone of that commit, build and check the files yourself:

   ```sh
   npm run setup && npm run check && npm run test:artifacts && npm run release
   node scripts/verify-release.ts release --commit "$(git rev-parse HEAD)" --source .
   cat release/SHA256SUMS
   ```

   Keep the three checksum lines. The hosted build of the same commit must
   give the same three lines. The archive is not compressed, so no byte of it
   depends on the Node or the zlib that built it, and the check with
   `--source` compares the archive bytes themselves. A line that differs
   means the two builds did not use the same source. Stop and find out why
   before anything is published.
4. Tag the commit and push the tag. Only the owner can, once the tag rule is set.

   ```sh
   git tag -a v0.1.0-alpha.1 <full commit> -m "oovo v0.1.0-alpha.1"
   git push origin v0.1.0-alpha.1
   ```

## Review the draft

```sh
REPO=<owner>/<repository>   # what follows github.com/ in this repository's address
gh release view v0.1.0-alpha.1 --json isDraft,isPrerelease,tagName,assets
mkdir /tmp/oovo-draft && gh release download v0.1.0-alpha.1 --dir /tmp/oovo-draft
node scripts/verify-release.ts /tmp/oovo-draft --commit <full commit> --source .
cmp /tmp/oovo-draft/SHA256SUMS release/SHA256SUMS
for f in /tmp/oovo-draft/*; do
  gh attestation verify "$f" --repo "$REPO" \
    --signer-workflow "$REPO/.github/workflows/release.yml" \
    --source-ref refs/tags/v0.1.0-alpha.1 --source-digest <full commit>
done
```

Expect `isDraft` and `isPrerelease` true, four assets, `"ok":true` with
`a rebuild from source`, no output from `cmp`, and four verified attestations.
`SHA256SUMS` lists the other three files, so equal lists mean the draft holds
the bytes you built in step 3. Then install the archive in an
empty folder as [verify a release](../verify-release.md) describes.

Publishing is a separate decision: `gh release edit v0.1.0-alpha.1 --draft=false`.
It stays a prerelease. With release immutability switched on, the tag and the
files cannot be changed after that.

## When a run fails

First find out how far it got. Nothing is public until a person publishes.

| What happened | What exists | What to do |
| --- | --- | --- |
| `build` failed for a passing reason: network, runner, a download | Nothing | Re-run the failed jobs from the run's page. Same tag, same commit. |
| `build` refused the commit, or a test failed | Nothing. No file was signed | The tag points at a commit that must not be released. Delete the tag (`git push origin :refs/tags/<tag>`), fix on the default branch, wait for a green run, tag again. |
| `draft` failed before the attestation | The built files, kept for 7 days as a run artifact | Re-run the failed job. It checks the same files again. |
| `draft` failed after the attestation, before the draft was saved | A true attestation for these files and this commit | Re-run the failed job. A second, identical attestation is harmless. If the artifact has expired, re-run all jobs: the build gives the same bytes and the check proves it. |
| A draft exists and is wrong or incomplete | A draft only you can see | Delete the draft only: `gh release delete <tag> --yes`. Never add `--cleanup-tag`. Then re-run. The workflow does not write over a draft. |
| An attestation exists and the commit turns out to be wrong | A public statement tying this tag name to that commit | Do not move the tag. Delete the draft, leave the name unused and release the next number, for example `-alpha.2`. Say so in the changelog. |
| Something was published and is wrong | A public release | Never replace its files or move its tag. Mark it in its notes, publish the next number. |

To start the workflow by hand, choose the tag as the ref. Started on a branch
it does nothing: both jobs are skipped.

A hosted Ubuntu 24.04 runner may not let bubblewrap create user namespaces.
`scripts/require-sandbox.sh` then loads the AppArmor profile Ubuntu ships for
bubblewrap and tries again. It never switches the restriction off. That path
has not run on a hosted runner yet. If it stops there, the run fails with the
reason, and the containment tests are not skipped.
