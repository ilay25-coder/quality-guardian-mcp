## What and why

One paragraph: what this PR changes, and the motivation.

## How

Key implementation choices. If you spawn a new collector / detector, link to the upstream tool.

## Tests

- [ ] New code has smoke tests in `test/`
- [ ] `npm test` passes locally
- [ ] Baseline fingerprints not affected, or migration documented

## Docs

- [ ] `README.md` updated if user-facing
- [ ] `CHANGELOG.md` entry added under `[Unreleased]`
- [ ] Relevant `docs/` page updated (quickstart / architecture / custom-rules / mcp-integration)

## Checklist

- [ ] One concern per PR
- [ ] No new runtime dependencies (or justified in PR description)
- [ ] Backwards-compat: existing `config.local.json` files continue to work
- [ ] Secrets audit: no `.env`, `config.local.json`, or credentials touched
