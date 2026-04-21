# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **`dead-i18n-keys` detector hardening** (2026-04-19 → simplified 2026-04-21). A real-world incident in a downstream codebase (Support service) revealed that the detector's original single-regex `t\(['"]KEY['"]` approach missed three canonical usage patterns: (1) alias wrappers like `function tl(key) { return t(key); }`, (2) ternary literals inside `t()` args `t(cond ? 'KEY_A' : 'KEY_B')`, and (3) keys held by variables/object-values/array-elements and passed to `t()` indirectly. Detector now catches patterns (2) and (3) natively via:
  - **Phase 1: multi-level prefix extraction** — keys like `aag_status_pending` belong to prefix groups `aag` AND `aag_status` simultaneously. Either group matching its `t('prefix_' + x)` concat pattern protects all members.
  - **Phase 1.5: indirect-literal scan** — new `scanIndirectLiterals` option (default `true`) protects keys appearing as string literals in structural contexts: `{key: 'KEY'}`, `['KEY', ...]`, `cond ? 'KEY' :`, `= 'KEY'`. Conservative by design — only counts structural positions, not free-text occurrences.
  - **Phase 2: tolerant inner-arg regex** — `\bt\((?:[^)]{0,300}?)?['"\`]KEY['"\`]` matches KEY anywhere inside `t()` args (ternary / concat / template literal).
- **Alias detection removed** (2026-04-21) — `detectAliasFunctions()` workaround was added briefly (2026-04-19) to auto-detect functions that delegate to `t()`, then **removed** in favour of a *fail-visibly* invariant: projects adopting this detector should maintain a zero-alias contract on `t()`. If an alias sneaks in, the detector will flag its callsites' keys as dead — treat that as a *loud signal* to remove the alias, not to add it to a whitelist.
- **Config defaults** — `dynamicPrefixMinGroupSize` lowered from 3 → 2 (supports tight 2-key groups like `aag_status_{pending,revoked}`). `scanDataI18nAttribute` default `true`. `scanIndirectLiterals` default `true`.
- **Prefix-concat regex broadened** — matches `'PREFIX_' + x` concat *anywhere* in JS, not only inside `t()` args. Safe because the prefix set is bounded by actual i18n keys.

### Fixed

- **rg `-o -r '$1'` requires `--no-filename`** — otherwise stdout contains `path:captured` instead of `captured`. Was blocking alias auto-detection during the 2026-04-19 interim workaround.

## [0.1.0] — 2026-04-19

Initial public release.

### Added

- **MCP server** with stdio + Streamable HTTP transports (spec 2025-03-26).
- **7 MCP tools**: `qg_digest`, `qg_scan_file`, `qg_scan_module`, `qg_scan_full`, `qg_baseline_status`, `qg_list_open`, `qg_info`.
- **6 REST endpoints** for Admin UI: `/api/stats`, `/api/violations`, `/api/runs`, `/api/trends`, `/api/resolve`, `/api/snooze`.
- **Baseline-aware quality gate** — fingerprint `sha256(tool|rule|file|line|msg)`, snapshot + new-code-only diff.
- **Collectors**: Semgrep, PHPStan, Knip, PHPMetrics, Deptrac 4.x (wrapper scripts with JSON normalisation).
- **Custom cross-stack detectors**:
  - `dead-db-columns.js` — PRAGMA + rg word-boundary, excludes migrations and FTS shadow tables.
  - `dead-i18n-keys.js` — literal + dynamic-prefix usage detection (whitelists entire `status_*` groups when `t('status_' + x)` is seen).
  - `dead-css-classes.js` — selector usage vs. class / classList / className / literal string references.
- **Generic + domain rules separation**: `rules/generic/` (tracked) + `rules/<your-project>/` (user-committed).
- **Two-file config layering**: `config.default.json` (tracked) + `config.local.json` (gitignored).
- **Orchestrator** (`src/scripts/scan.js`) with memory guard — aborts if free RAM < 2 GB.
- **Session Start digest** script for Claude Code hook integration.
- **Docs**: Quickstart, Architecture, Custom Rules, MCP Integration (`docs/`).
- **MIT License**.

### Security

- No secrets in default config; `config.local.json` gitignored.
- SQLite-only state; no network calls outside MCP transport and spawned collectors.
- CORS not applicable (stdio + local HTTP).

[Unreleased]: https://github.com/tehprof/quality-guardian-mcp/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/tehprof/quality-guardian-mcp/releases/tag/v0.1.0
