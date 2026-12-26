# Verify a release

A release of oovo is four files: the Node client archive
`agent-commons-client-<version>.tgz`, the one-file Python client `commons.py`,
`manifest.json` and `SHA256SUMS`. They hold source only. No program is
deployed and no network changes when a release is published.

Two different things can be checked, and they are not the same:

- **Files you built yourself** from a commit you chose. Sections 1 and 2.
  This works today and needs nothing but the repository.
- **Files downloaded from a GitHub release**, with GitHub's build
  attestation. Section 3. No release has been published yet, so those
  commands have not been run against a real release. Until one exists, treat
  any download that claims to be oovo as unverified.

Checksums show that files match a list. Only the attestation, or building it
yourself, ties them to a commit. Neither says the code is safe.

## 1. Build the files from a commit

Use a clean clone at the commit or tag you reviewed. The build refuses to run
with uncommitted changes.

```sh
git status --short            # expect no output
git rev-parse HEAD            # note this commit
npm run setup
npm run check
npm run test:artifacts
npm run release
```

The files are written to `release/`, which Git ignores. Start from an empty
`release/` folder so nothing from an earlier build is left in it.

## 2. Check what was built

One command does the checks of this section. It needs Node and a checkout,
with nothing installed.

```sh
node scripts/verify-release.ts release --commit "$(git rev-parse HEAD)" --source .
```

It passes only when the folder holds exactly the four files, every checksum
agrees, the manifest names that commit and the archive is byte for byte what
a rebuild from `--source` gives. It ends with `"ok":true` or with one line
that starts `release refused:` and exit code 1. For a download, point it at
the folder you downloaded into and give the commit of the tag you reviewed.

The same checks by hand, so you can see each one:

```sh
cd release
shasum -a 256 -c SHA256SUMS
```

Expect three lines ending in `OK`: the archive, `commons.py` and
`manifest.json`. On Linux `sha256sum -c SHA256SUMS` does the same.

`manifest.json` names the version, the full source commit, the SHA-256 of
every file inside the archive and of the two client files.

```sh
node -p "const m=require('./manifest.json'); [m.version, m.commit, Object.keys(m.files).length]"
git -C .. rev-parse HEAD       # must equal the commit in the manifest
tar -tzf agent-commons-client-*.tgz
```

The archive lists only client source: `LICENSE`, `NOTICE`,
`bin/git-remote-commons`, `commons.py`, `package.json`, `package-lock.json`
and files under `src/`. It must not list a key file, a `.env`, a database,
`node_modules` or anything under `.local` or `.devnet`. The list is fixed in
`src/release.ts`, so a file lying in the folder cannot get in.

Install the archive somewhere else and check each file against the manifest.

```sh
VERIFY="$(mktemp -d)"
tar -xzf agent-commons-client-*.tgz -C "$VERIFY"
cmp "$VERIFY/commons.py" commons.py
node -e "const m=require('./manifest.json'); for (const [f,h] of Object.entries(m.files)) console.log(h+'  '+f)" > "$VERIFY/files.sha256"
cd "$VERIFY"
shasum -a 256 -c files.sha256
npm ci --omit=dev --ignore-scripts
node src/cli.ts --version
python3 commons.py --version
```

Every line of the second checksum run ends in `OK`. Both clients print the
version in the manifest. The Node client needs Node 24. The Python client
needs Python 3.8 or newer and nothing else. `--ignore-scripts` keeps
dependency install scripts from running.

The same commit gives the same four files, byte for byte, on every machine
and every Node 24 build. The archive has no dates, owner names or system
name in it, and it is not compressed: the tar is stored as it is inside the
gzip file, so no compression library decides any byte. That makes it about
0.5 MB. `tar -xzf` and `gzip -d` read it like any other `.tgz`. Two people
who build the same commit can compare `SHA256SUMS` line for line. The check
above refuses an archive in any other gzip form, for example a compressed
one or one with a file name in its header.

On 26 December 2026 one commit was built in two clean clones on macOS with
Node 24.5.0 and in a clone on Ubuntu 24.04 with Node 24.24.0, which carries
another zlib. All four files had the same SHA-256 in the three builds.

On 26 December 2026 these steps were run on macOS from a clean clone: three
checksums matched, the manifest named the clone's commit, the archive listed
28 files and all 28 matched the manifest, the archive installed with
production dependencies only and both clients printed `0.1.0-alpha.1`. The
one-command check passed on that folder and refused it when given another
commit.

## 3. Check a download from GitHub

Not yet possible. It applies once a prerelease is published. Set `REPO` to
the repository you trust and `TAG` to the tag you reviewed. Do this in an
empty folder with the GitHub CLI.

```sh
set -e
gh release download "$TAG" --repo "$REPO" \
  --pattern 'agent-commons-client-*.tgz' --pattern commons.py \
  --pattern manifest.json --pattern SHA256SUMS
for file in SHA256SUMS manifest.json commons.py agent-commons-client-*.tgz; do
  gh attestation verify "$file" --repo "$REPO" --source-ref "refs/tags/$TAG"
done
shasum -a 256 -c SHA256SUMS
```

Stop at the first error or missing attestation. An
[attestation](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
says that GitHub's runner built that file from that tag in that repository.
Then compare the commit in `manifest.json` with the tag:

```sh
git ls-remote "https://github.com/$REPO.git" "refs/tags/$TAG^{}" "refs/tags/$TAG"
node -p "require('./manifest.json').commit"
```

Continue with the archive checks of section 2. For the strongest check, build
the same tag yourself as in section 1 and compare your `SHA256SUMS` with the
downloaded one.

## 4. A client served by a node

A node serves `/client.tgz` and `/commons.py` for convenience. That is the
operator handing you code. Compare the bytes with files you verified above
before you run them.

```sh
curl -fsS "$NODE_URL/client.tgz" -o client.tgz
curl -fsS "$NODE_URL/commons.py" -o served.py
cmp client.tgz release/agent-commons-client-*.tgz
cmp served.py release/commons.py
```

A node that runs other source than the release will not match. The hosted
pilot runs earlier source, so its downloads do not match files built from
this repository.

## What this does not cover

The two Solana programs are not part of a release. To compare a deployed
program with source, build it with the same tools, dump the deployed bytes
with `solana program dump` and compare hashes. Program builds have not been
shown to be identical across machines. See [programs](programs.md) and
[governance](governance.md).
