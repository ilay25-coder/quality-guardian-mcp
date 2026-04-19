# Architecture

Quality Guardian is a thin orchestration layer over best-of-breed code-quality tools. No novel analysis — just aggregation, baseline state, and an MCP surface.

## High-level flow

```
AI agent
   │ 1. tools/call qg_digest          (session start)
   │ 2. tools/call qg_scan_file FILE  (before each edit)
   │ 3. tools/call qg_scan_module MOD (when planning a refactor)
   ▼
MCP server (src/core/server.js)
   │  ─ baseline.js  (read/write quality.db)
   │  ─ digest.js    (formats findings for agent)
   │  ─ config.js    (deep-merged config.default + config.local)
   ▼
Orchestrator (src/scripts/scan.js)
   │  ─ Collectors:
   │      Semgrep      (pattern rules + domain invariants)
   │      PHPStan      (PHP type-analysis)
   │      Knip         (JS/TS dead code)
   │      PHPMetrics   (complexity metrics)
   │      Deptrac      (architectural boundaries)
   │  ─ Custom detectors:
   │      dead-db-columns.js   (PRAGMA + rg)
   │      dead-i18n-keys.js    (locale file diff vs. usage)
   │      dead-css-classes.js  (CSS selector diff vs. usage)
   ▼
quality.db (SQLite)
   └─ quality_runs, quality_violations, quality_baseline, quality_trends
```

## Components

### `src/core/`

| File | Purpose |
|------|---------|
| `server.js` | MCP tool registry. Listens on stdio or Streamable HTTP |
| `baseline.js` | Fingerprint (`sha256(tool\|rule\|file\|line\|msg)`), upsert, mark-as-baseline, resolve, snooze |
| `config.js` | Deep merge of `config.default.json` + `config.local.json` (or `QG_CONFIG`) |
| `digest.js` | Format findings into text (agent) or JSON (CI) |

### `src/collectors/`

Each collector is a small wrapper that:

1. Spawns the upstream tool with JSON output.
2. Normalises findings into the QG shape: `{ tool, rule, severity, file, line, message, metadata? }`.
3. Returns an array — no DB writes.

New languages = new collectors. A collector is ~50-100 LOC.

### `src/custom-detectors/`

Detectors that have no upstream equivalent — they operate across stacks:

- **dead-db-columns.js** — reads `PRAGMA table_info` for every table, greps for column name with word boundaries across the codebase. Finding = column never referenced. Excludes `*.sql`, `*migrations*`, FTS shadow columns.
- **dead-i18n-keys.js** — enumerates keys from your i18n files, greps for usages (literal + dynamic prefixes like `t('status_' + x)`). Finding = key never referenced. Prefix-group protection: if `t('status_' + var)` is detected, entire `status_*` group is whitelisted.
- **dead-css-classes.js** — enumerates selectors from CSS, greps for `class=`, `classList`, `className`, and literal string selectors. Severity `info` (dynamic class names produce some false-positives — hence the whitelist in `config.local.json`).

### `src/scripts/scan.js`

Orchestrator. For each enabled collector:

1. Spawn collector, capture findings.
2. Write to `quality.db` (`quality_violations`), status `open` or `baseline` (based on fingerprint match).
3. Record metadata in `quality_runs` (duration, file count, tool version).
4. Emit trend snapshot every N runs.

Memory guard: if `free -m` drops below 2 GB, aborts (prevents OOM on 8 GB servers).

### `quality.db` schema

```sql
CREATE TABLE quality_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT,
  completed_at TEXT,
  total_findings INTEGER,
  metadata_json TEXT
);

CREATE TABLE quality_violations (
  id INTEGER PRIMARY KEY,
  run_id INTEGER REFERENCES quality_runs(id),
  fingerprint TEXT,                -- sha256(tool|rule|file|line|msg)
  tool TEXT, rule TEXT, severity TEXT,
  file TEXT, line INTEGER, message TEXT,
  metadata_json TEXT,
  status TEXT,                     -- open | baseline | resolved | snoozed
  snooze_until TEXT NULL
);

CREATE TABLE quality_baseline (
  fingerprint TEXT PRIMARY KEY,
  first_seen_at TEXT
);

CREATE TABLE quality_trends (
  captured_at TEXT PRIMARY KEY,
  severity TEXT, count INTEGER
);

CREATE INDEX idx_qv_fingerprint ON quality_violations(fingerprint);
CREATE INDEX idx_qv_status      ON quality_violations(status);
CREATE INDEX idx_qv_severity    ON quality_violations(severity, status);
```

## Baseline semantics

"New code only" gate, 200 LOC implementation:

1. Every finding has a stable `fingerprint = sha256(tool|rule|file|line|msg)`.
2. On `baseline:seed`, all current fingerprints are inserted into `quality_baseline`.
3. On subsequent scans, findings whose fingerprint exists in `quality_baseline` → `status=baseline` (invisible to the agent's digest).
4. New fingerprints → `status=open` (visible).
5. Developer resolves → `status=resolved` (both baseline and open resolves count as progress).

Line numbers drift with edits above. The fingerprint tolerates ±3 lines before considering a finding new. (Full details in `baseline.js`.)

## MCP transport

Dual transport:

- **stdio** — default for Claude Code. Agent spawns the server as a subprocess; JSON-RPC framing via newline-delimited stdin/stdout.
- **Streamable HTTP** (MCP spec 2025-03-26) — set `QG_TRANSPORT=http`. Listens on `QG_HOST:QG_PORT`. Sessions in memory, SSE for streaming.

For team deployments, HTTP + a reverse proxy + mTLS is the canonical setup.

## Configuration layering

```
config.default.json  (tracked)
     ↓ deep merge
config.local.json    (gitignored, overrides defaults)
     ↓ optional
$QG_CONFIG env var   (points to any JSON file, overrides above)
```

Rule: the tracked defaults are **generic**. Anything specific to your codebase goes in `config.local.json`.

## Performance

Reference numbers on a ~3,000-file PHP + JS codebase (Support SaaS, ~114K LOC):

| Collector | Runtime |
|-----------|---------|
| Semgrep (custom + official) | 10 s |
| PHPMetrics | 2 s |
| Deptrac | 0.25 s |
| Knip | 4 s |
| dead-i18n-keys | 41 s (3,500 keys × 3,000 files) |
| dead-css-classes | 4.6 s |
| dead-db-columns | 1 s (100 tables) |
| **Full scan** | **~65 s** |

`qg_scan_file` is single-file Semgrep — < 1 s. Digest is a single SQLite read — instant.

## See also

- [`quickstart.md`](quickstart.md) — 5-minute install
- [`custom-rules.md`](custom-rules.md) — writing your first Semgrep rule
- [`mcp-integration.md`](mcp-integration.md) — Claude Code / Cursor / Windsurf config
