# Custom Rules

Quality Guardian ships with a `rules/generic/` directory of baseline Semgrep patterns. Domain-specific rules live in `rules/<your-project>/` — you commit those.

## Directory layout

```
rules/
├── generic/                    # baseline — safe for any codebase
│   └── *.yml
└── tehprof-support/            # example — Support SaaS invariants
    └── support.yml
```

Point your `config.local.json` at the directory you want:

```json
{
  "tools": {
    "semgrep": {
      "rulesPaths": [
        "./rules/generic",
        "./rules/my-project"
      ]
    }
  }
}
```

Both paths are scanned — finding fingerprints include the rule ID, so rules from different directories don't collide.

## Writing a Semgrep rule

Full Semgrep syntax: [semgrep.dev/docs](https://semgrep.dev/docs/writing-rules/rule-syntax).

Minimal rule file:

```yaml
rules:
  - id: my-project-missing-tenant-id
    message: "Query on tenant-scoped table is missing tenant_id filter"
    languages: [php]
    severity: WARNING
    pattern-either:
      - pattern: db_query("SELECT ... FROM tickets WHERE ...")
      - pattern: db_query("UPDATE tickets SET ...")
    pattern-not-regex: 'tenant_id'
    metadata:
      category: security
      subcategory: multi-tenancy
```

Place it in `rules/my-project/tenant-isolation.yml`, re-run `npm run scan`, and new violations appear in the next `qg_digest`.

## Adding a smoke test for a new rule

Semgrep rules go stale silently when the codebase refactors. Ship a fixture:

```
rules/my-project/tests/
├── tenant-isolation.bad.php     # MUST match
└── tenant-isolation.good.php    # MUST NOT match
```

Run:

```bash
semgrep --test --config rules/my-project/
```

Every rule with a `.bad.`/`.good.` pair is verified. Add to your CI to catch regressions.

## Cross-stack detectors

The 3 custom detectors (`dead-db-columns`, `dead-i18n-keys`, `dead-css-classes`) are configured, not written. Each takes:

### `deadI18nKeys`

```json
{
  "deadI18nKeys": {
    "enabled": true,
    "i18nFiles": ["./locale/en.js", "./locale/ru.js"],
    "keyExtractor": "\\b([a-z_]+)\\s*:",
    "usagePattern": "t\\(['\"]([^'\"]+)['\"]",
    "dynamicPrefixes": ["status_", "category_"]
  }
}
```

`dynamicPrefixes` is the W5/F392 feature: if `t('status_' + x)` appears anywhere, the detector whitelists the entire `status_*` group — no false-positives on prefix-grouped keys.

### `deadDbColumns`

```json
{
  "deadDbColumns": {
    "enabled": true,
    "dbPath": "./data/app.db",
    "excludeFiles": ["**/db-migrations.php", "**/*.sql"],
    "excludeTables": ["fts_shadow_*"]
  }
}
```

Reads `PRAGMA table_info` for each table, greps for column name with word boundaries.

### `deadCssClasses`

```json
{
  "deadCssClasses": {
    "enabled": true,
    "cssFiles": ["./css/design.css"],
    "classPrefixWhitelist": ["dyn-", "lp-"]
  }
}
```

Class prefix whitelist handles dynamic class construction (`className={\`btn-${variant}\`}`).

## Adding a collector

A collector is a Node module that returns findings in the QG shape.

1. Create `src/collectors/my-tool.js`:

```js
import { spawn } from 'node:child_process';

export async function run(config) {
  const proc = spawn('my-tool', ['--json', config.tools.myTool.path]);
  // ... collect stdout, parse, normalise
  return [
    {
      tool: 'my-tool',
      rule: 'some-rule-id',
      severity: 'WARNING',     // CRITICAL | WARNING | INFO
      file: '/absolute/path.ts',
      line: 42,
      message: 'Human-readable description',
      metadata: { columnOffset: 12 }
    }
  ];
}
```

2. Register in `src/scripts/scan.js`:

```js
import * as myTool from '../collectors/my-tool.js';
// ...
collectors.push({ name: 'my-tool', run: myTool.run, config: cfg.tools.myTool });
```

3. Enable in `config.local.json`:

```json
{ "tools": { "myTool": { "enabled": true, "path": "./src" } } }
```

Re-run `npm run scan`. The new tool's findings appear under the `my-tool` prefix.

## Tips

- **Start narrow.** A rule that only fires in 2-3 places is more useful than one that fires 500 times — the agent can't process 500 findings.
- **Use `pattern-not-regex`** for whitelists. Semgrep regex is PCRE2.
- **Version your rules** by setting `metadata.version`. Rule ID rewrites break baseline fingerprints — bump the version and let baseline reconcile on next scan.
- **Test fixtures > prod test runs.** A `.bad.` + `.good.` fixture takes 30 seconds to write and catches 80 % of regressions.

## See also

- [`quickstart.md`](quickstart.md)
- [`architecture.md`](architecture.md)
- [`mcp-integration.md`](mcp-integration.md)
