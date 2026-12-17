# Agent guide: releases

Public full packages, hybrid deployment, and Runner-only downloads are
independent. A request for one never authorizes the others.

## Public full packages (manual only)

1. Export a clean, standalone source directory outside any working tree.
   Include only build inputs, licenses and guides. Remove private endpoints,
   personal paths and identifiers. Do not copy .git, credentials, databases,
   conversation exports or local environment files. Review the file list and
   binary dependencies manually: scanning is not a substitute for redaction.
2. From public main, **before uploading**, run
   `bash .github/full/preflight.sh /path/to/snapshot` (Python 3, Gitleaks 8.30.1).
   Resolve every finding. Actions runs after upload and cannot undo disclosure.
3. Use a fresh repository with a single parentless commit and a public
   noreply email. Push only a new lightweight tag `full-vX.Y.Z-rA.B.C`
   matching cli/package.json and cli/runner-version.json. Never push private
   branches, history or credentials. Do not move existing tags.
4. Open [Build SHAPI full packages](https://github.com/MapleStoryIdle/shapi/actions/workflows/release.yml)
   → Run workflow on main. Leave the tag empty for the highest full version
   (numeric CLI version first, then Runner), or enter an exact full tag.
   This selects an already public snapshot, never a local branch. The run
   summary shows the selected tag and commit.
5. Choose the mode. All modes scan source and packages, build five archives
   and verify checksums, CLI, loopback Hub, embedded Web and bundled notices
   on the five target systems.
   - `test` (default): also recheck current downloads if published. No release
     writes. Temporary artifacts expire after one day.
   - `draft`: create an unpublished Release. Review and publish it manually.
   - `release`: publish immediately after all checks pass. No further prompt.

Both write modes require a new tag without any existing release or draft.
A moved tag or failed check stops publication. No fallback to older tags.
For example, to test the latest snapshot:
`gh workflow run release.yml -R MapleStoryIdle/shapi --ref main -f mode=test`.

No push trigger, self-hosted runner, SSH, production credentials, Homebrew,
installer update, or Runner-only release belongs to this workflow.

## Hybrid deployment

Deploy the remote Hub with embedded Web and upgrade only the local Runner.
Never invoke the public package workflow or publish installer metadata.

Do not deploy a mixed dirty worktree. Commit accepted work before starting an
unrelated change, or list every included dirty file and obtain explicit
approval. Mobile-layout changes must also satisfy `web/MOBILE_LAYOUT_CONTRACT.md`.

## Hub/Web-only

- Build and deploy Hub/Web only.
- Do not change `cli/runner-version.json`.
- Do not run `bun run build:runner-downloads`.
- Do not create, upload, replace, or prune `runner-v*` releases.

## Runner-only downloads (separate, explicit request only)

1. Bump `cli/runner-version.json`.
2. Run `bun run build:runner-downloads`.
3. Publish with:

   ```bash
   scripts/deploy/publish-runner-downloads.sh <ssh-host>
   ```

GitHub Releases hosts immutable binaries. Hub serves `install.sh` and
`latest.json`; publication retains the newest three Runner releases. Users
update manually by rerunning the installer. Hub Web may detect the version and
show/copy that command, but it must not trigger installation.

## Installer paths

- Script: `scripts/install.sh`
- Packaging: `scripts/release/prepare-runner-downloads.ts`
- Hub installation page: `web/src/routes/install.tsx`

Use the local `hapi-upgrade` skill for this machine's established production
deployment and verification workflow.
