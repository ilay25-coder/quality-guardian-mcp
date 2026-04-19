# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/ilay25-coder/quality-guardian-mcp/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ilay25-coder/quality-guardian-mcp/releases/tag/v0.1.0
