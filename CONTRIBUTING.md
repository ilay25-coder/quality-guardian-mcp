# Contributing to Quality Guardian

Thanks for considering a contribution. This doc describes how we work so your PR has the best chance of merging quickly.

## Before you open an issue or PR

- **Bug reports:** include Node version, OS, and the exact command you ran. Minimal reproducer in `test/` ideal.
- **Feature requests:** describe the problem first, then the proposed solution. "I'd like a new detector for X" is better framed as "My codebase has dead code pattern X that none of the existing detectors catch — here's what it looks like."
- **Questions:** open a [Discussion](https://github.com/ilay25-coder/quality-guardian-mcp/discussions), not an issue.

## Development setup

```bash
git clone https://github.com/ilay25-coder/quality-guardian-mcp.git
cd quality-guardian-mcp
npm install
npm test
```

Point it at a test codebase with `config.local.json` to iterate on collectors/detectors.

## Code style

- **Vanilla Node.js 20+**, ESM modules, no build step.
- `better-sqlite3` for DB, `zod` for schemas — these are the only runtime deps. Adding a dep requires a reason in the PR description.
- No TypeScript in `src/` yet — the goal is a single executable JS file per entry point.
- `test/` uses `node --test`. One `.smoke.mjs` per feature.

## What makes a good PR

- **One concern per PR.** A new collector and a README typo fix go in separate PRs.
- **Test coverage.** New detector = new smoke test. New MCP tool = new integration test.
- **Keep baseline semantics.** If you change the fingerprint formula, ship a migration that re-fingerprints existing baselines — don't force users to re-seed.
- **Backwards compat.** `config.local.json` from an older version should keep working. If it can't, bump the major version.
- **Docs.** User-facing changes need an update to `README.md` or `docs/`. Internal refactors don't.

## What we're unlikely to merge

- **New SaaS integrations.** QG is deliberately self-hosted; SaaS bridges belong in separate projects.
- **Analyzers that duplicate existing collectors.** If Semgrep already catches your pattern, add a Semgrep rule rather than a new collector.
- **Config-breaking changes** without a migration path.

## License

Contributions are MIT-licensed under the terms of [LICENSE](LICENSE). By opening a PR you agree to this.
