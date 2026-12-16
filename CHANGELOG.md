# Changelog

All notable changes to **PinLens** will be documented in this file.

## [0.1.1] - 2026-12-16

### Changed
- Docs: README updates (Related projects). No code changes.

## [0.1.0] - Unreleased

### Added
- Parser for `uses:` lines across `.github/workflows/*.yml|*.yaml` and `action.yml|action.yaml` (remote actions, subpath actions, reusable workflows, local workflows/actions, quoted values, trailing comments).
- Inline CodeLens and Hover tooltips showing tag(s) for 40-hex commit SHAs, latest release status, same-major latest release info on hover for cross-major updates, and unpinned action prompts.
- Major-version upgrade safeguards: `(major update)` labeling in CodeLens/Hover, `(major update — check release notes)` in Quick Fixes, and modal confirmation with release notes URL before applying cross-major upgrades (while minor/patch upgrades apply directly).
- Quick Fixes for **Pin to SHA** (with annotated tag dereferencing and most-specific semver tag selection) and **Upgrade to latest release**.
- Command **PinLens: Pin all actions in file**.
- Workspace-root-aware local reusable workflow and local action resolution (`.github` root), with DocumentLink, Go-to-Definition, and accurate missing-target diagnostics.
- Workspace status bar counter (`PinLens: N unpinned · M outdated`) and **PinLens: Show Summary** QuickPick.
- GitHub REST client with in-memory + `globalState` TTL caching, per-SHA annotated-tag scan caching (capped at 3 unauthenticated / 10 authenticated), request deduplication, rate-limit backoff, optional VS Code GitHub auth, and `SecretStorage` token commands.
- Real VS Code headless integration test suite (`npm run test:integration` via `@vscode/test-electron` + `xvfb-run`).
