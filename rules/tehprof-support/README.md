# Tehprof Support — Custom Semgrep Rules

This directory hosts **Tehprof-specific** invariants consumed by Quality-Guardian MCP through
the `semgrep-custom` collector. Open-source users can delete this directory; it's shipped as an
example of the customization layer (`rules/<project>/`).

## Rules (W3, 2026-04-18)

| # | Rule ID | Severity | Category | Ref |
|---|---------|----------|----------|-----|
| 1 | `legacy-notify-function-call` | critical | invariant | F330 |
| 2 | `t-fallback-antipattern` | warning | style | i18n |
| 3 | `missing-tenant-id-in-where` | critical | invariant | multi-tenant |
| 4 | `direct-portal-users-lookup` | warning | deprecated | B24 Decoupling Wave 4 |
| 5 | `direct-wa-check-bypass` | critical | gateway | F336 |
| 6 | `direct-tg-check-bypass` | critical | gateway | F336 |
| 7 | `author-id-neq-filter` | critical | invariant | B24 Decoupling Phase 2 Wave 8 |
| 8 | `emoji-in-js-source` | warning | style | UI |
| 9 | `raw-dollar-post-access-without-auth` | warning | security | auth |
| 10 | `plaintext-secret-write` | critical | security | Vault |
| 11 | `manual-ticket-messages-insert` | warning | invariant | add_message |
| 12 | `portal-comparison-without-domain` | critical | invariant | multi-portal identity |

## How findings map to QG

Severity in QG comes from `metadata.severity` (authoritative), not from Semgrep's ERROR/WARNING
tag. `metadata.category` groups findings into digest buckets. Rules without `metadata.*` are
still accepted (severity falls back to Semgrep's tag), but new rules SHOULD populate both.

## Testing

After editing rules, run:

```bash
node /srv/tools/quality-guardian-mcp/scripts/test-semgrep-rules.js
```

The smoke harness materialises 12 temp files (one per rule) with a known-bad line, runs Semgrep,
asserts each rule fires at least once, then removes the temp files. Exit 0 = all green.

## Adding a new rule

1. Add a YAML block with `metadata.severity` and `metadata.category` populated.
2. Add a smoke case to `scripts/test-semgrep-rules.js` → `CASES` map.
3. Run the harness; make sure 100% pass, 0 new errors in `qg_digest`.
4. Re-seed baseline only if the new rule intentionally accepts old tech-debt:
   `node src/scripts/scan.js --seed-baseline --trigger=re-seed`.
