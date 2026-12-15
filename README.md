# PinLens — GitHub Actions SHA Pinning

**PinLens** makes SHA-pinned GitHub Actions readable, verifiable, and easy to keep up to date right inside VS Code.

Pinning GitHub Actions to full 40-character commit SHAs protects your CI/CD pipelines from mutable tag hijacking — but raw SHAs are hard to read and tedious to maintain. PinLens solves that with inline CodeLens, hover tooltips, one-click pinning and upgrades, and accurate local workflow resolution.

## Features

- **Inline CodeLens & Hover for SHA-pinned actions**
  - Resolves 40-hex commit SHAs in `.github/workflows/*.yml|*.yaml` and `action.yml|action.yaml` to the exact tag(s) pointing at that commit (e.g. `v4.2.2, v4`) and shows whether a newer release is available (`latest: v4.3.0` or `up to date`).
  - Clearly flags cross-major updates (e.g. `PinLens: v4.0.3 · latest: v7.2.0 (major update)`) and shows the highest release within the current major line in Hover (e.g. `Latest in v4: v4.4.0`) without extra API calls.
  - Highlights unpinned tag/branch refs (e.g. `@v4`) with an inline `unpinned → pin to SHA` lens.
- **One-click Pin & Upgrade Quick Fixes**
  - **Pin to SHA**: Converts `@v4` → `@<40-hex-commit-sha> # v4.x.y`, picking the most specific semver tag pointing at that commit and dereferencing annotated git tags to the underlying commit SHA.
  - **Upgrade to latest release**: Updates a pinned SHA to the latest release's commit SHA and updates the trailing `# vX.Y.Z` comment cleanly (preserving quotes and indentation). Minor and patch upgrades apply directly; cross-major upgrades label the Quick Fix `(major update — check release notes)` and show a modal confirmation dialog with the release notes URL before editing.
  - **Pin all actions in file**: Command `PinLens: Pin all actions in file` pins every unpinned remote action in the active workflow or composite action file in one edit.
- **Supports all `uses:` forms**
  - `owner/repo@ref`, `owner/repo/sub/path@ref`, reusable workflow calls (`owner/repo/.github/workflows/x.yml@ref`), quoted values, trailing comments, list item `- uses:`, and job-level `uses:`. Ignores `docker://` images and dynamic `${{ ... }}` expressions.
- **Accurate local reusable workflow & local action resolution**
  - Resolves `uses: ./.github/workflows/x.yml` and local actions (`uses: ./path` containing `action.yml` or `action.yaml`) relative to the **workspace root containing `.github`** (not the workflow file's directory), avoiding false "not found" errors.
  - Provides clickable `DocumentLink` and Go-to-Definition navigation, and emits a warning diagnostic only when the target genuinely does not exist.
- **Workspace Status Bar & Findings Summary**
  - Shows `PinLens: N unpinned · M outdated` in the status bar. Clicking opens `PinLens: Show Summary` to jump straight to any finding or refresh release info on demand.

## Screenshots

### Inline CodeLens & Workspace Status Bar
Shows unpinned refs, outdated cross-major pins (`major update`), up-to-date SHA pins, and the workspace status bar summary:

![PinLens CodeLens overview showing unpinned, major-update outdated, and up-to-date SHA pins](images/screenshots/codelens-overview.png)

### Local Reusable Workflows, Local Actions & Missing-Target Diagnostics
Resolves `./.github/workflows/*.yml` and `./.github/actions/*` relative to the `.github` workspace root, flagging only genuinely missing targets:

![PinLens local workflow links, missing-target diagnostic, and CodeLens in VS Code](images/screenshots/codelens-ci.png)

### Hover Details & Same-Major Release Info
Hovering over a SHA-pinned action displays matching tags, major-update status, the latest release within the current major line, and a link to release notes:

![PinLens hover tooltip on an outdated SHA-pinned action showing major update and latest release in v4](images/screenshots/hover.png)

## Commands

| Command | Description |
| --- | --- |
| `PinLens: Pin all actions in file` | Pin all unpinned remote actions in the active workflow or `action.yml` file. |
| `PinLens: Show Summary` | List unpinned actions, cached outdated pins, and missing local references across the workspace. |
| `PinLens: Refresh Release Info` | Clear cached release metadata and refresh lookups for SHA-pinned repositories in the workspace. |
| `PinLens: Set GitHub Token` | Store a personal access token securely in VS Code `SecretStorage` for higher rate limits. |
| `PinLens: Clear GitHub Token` | Remove the stored GitHub token from `SecretStorage`. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `pinlens.useGitHubAuth` | `false` | Use VS Code's existing GitHub authentication session (if signed in) when querying `api.github.com`. |
| `pinlens.cacheTtlMinutes` | `360` | Cache TTL in minutes for GitHub release and tag metadata (default: 6 hours). |
| `pinlens.enableCodeLens` | `true` | Show inline CodeLens annotations above `uses:` lines. |
| `pinlens.enableLocalRefDiagnostics` | `true` | Validate local reusable workflows and local actions relative to the `.github` workspace root. |

## Privacy & Security

- **Zero telemetry**: PinLens collects no analytics, usage metrics, or crash reports.
- **Strict network scope**: Network requests are made **only** to `https://api.github.com` to look up public tag and release metadata for actions referenced in your open workflow files.
- **Token handling**: Unauthenticated by default. Optional tokens configured via `PinLens: Set GitHub Token` are stored solely in VS Code's encrypted `SecretStorage` and are never written to settings, disk files, or logs.

## Rate Limits

GitHub's unauthenticated REST API allows 60 requests per hour per IP. PinLens minimizes API calls by:
- Caching responses in memory and VS Code `globalState` (6-hour TTL by default).
- Deduplicating concurrent requests for the same repository.
- Using only already-cached metadata for background status bar outdated counts unless you explicitly trigger a refresh.

If a rate limit (`403` / `429`) is encountered, PinLens backs off until the reset window, displays a single warning notification, and reports status as `unknown` instead of failing. For higher limits (5,000 requests/hour), either enable `pinlens.useGitHubAuth` or run `PinLens: Set GitHub Token`.

## Limitations

- Private repositories require authentication (either `pinlens.useGitHubAuth` or a token via `PinLens: Set GitHub Token` with read access).
- Dynamic expressions inside `uses:` (such as `${{ inputs.ref }}`) and `docker://` container actions are intentionally skipped.
- Untagged commit SHAs display as `untagged SHA` alongside the latest release, without assuming whether the commit is ahead of or behind the latest release.

---

Related: [CalmCI reusable workflow templates](https://baistiac.github.io/calmci-site/)

*PinLens is an independent project and is not affiliated with GitHub or any employer.*

## Related

- [calmci-speedup-examples](https://github.com/baistiac/calmci-speedup-examples): free example workflows (MIT), all SHA-pinned.
- [calmci-lite](https://github.com/baistiac/calmci-lite): two free, commented workflows, including a workflow hygiene check.
- Paid, from the same author (disclosure: I make and sell both): the [CalmCI Reusable GitHub Actions Workflow Pack](https://buy.polar.sh/polar_cl_qvj6QXRawhkFOXmhJ9gohlATxRJtanHrpaoH24PIPu9?utm_source=github&utm_medium=readme&utm_campaign=calmci-evergreen&utm_content=readme) (US$19) and the [GitHub Actions CI Speed-Up Guide](https://buy.polar.sh/polar_cl_fWhAqV3aN3KGwGvwAwUsbLN0ns5hgoR3BOMFu05EHAS?utm_source=github&utm_medium=readme&utm_campaign=speedup-guide&utm_content=readme) (US$7).
