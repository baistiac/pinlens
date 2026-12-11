# Test Fixtures

This directory contains API response fixtures used by `test/github.test.ts` so the test suite runs completely offline without network access.

## Recorded Fixtures (Real Responses)

Captured unauthenticated from `https://api.github.com` on **2026-12-11** for public repository `actions/checkout`:

- `checkout-release-latest.json` — `GET /repos/actions/checkout/releases/latest` (latest tag: `v7.0.1`)
- `checkout-matching-refs-tags.json` — `GET /repos/actions/checkout/git/matching-refs/tags` (68 tags including lightweight and annotated tags)
- `checkout-git-ref-v7.json` — `GET /repos/actions/checkout/git/ref/tags/v7` (lightweight tag ref)
- `checkout-git-ref-v6.0.3.json` — `GET /repos/actions/checkout/git/ref/tags/v6.0.3` (annotated tag ref pointing to tag object `9f698171ed81b15d1823a05fc7211befd50c8ae0`)
- `checkout-git-tag-v6.0.3.json` — `GET /repos/actions/checkout/git/tags/9f698171ed81b15d1823a05fc7211befd50c8ae0` (annotated tag object dereferencing to commit `df4cb1c069e1874edd31b4311f1884172cec0e10`)
- `checkout-commit-main.json` — `GET /repos/actions/checkout/commits/main`

## Synthetic Fixtures

- `rate-limit-403.json` — Synthetic GitHub REST API `403` rate-limit error body paired with `x-ratelimit-remaining: 0` and `x-ratelimit-reset` headers in unit tests.
