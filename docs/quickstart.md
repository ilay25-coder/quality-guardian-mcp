# Quickstart — 5 minutes to first digest

This walks through the fastest path from zero to Claude Code surfacing Quality Guardian findings in your next session.

## 0. Prerequisites

```bash
node --version   # ≥ 20
pipx --version   # any recent version
```

PHP + composer are only needed if you want PHPStan / PHPMetrics / Deptrac. Semgrep MCP (Python) handles pattern-based rules out of the box.

## 1. Clone and install

```bash
git clone https://github.com/ilay25-coder/quality-guardian-mcp.git
cd quality-guardian-mcp
npm install
pipx install semgrep-mcp
```

## 2. Point it at your project

```bash
cp config.default.json config.local.json
```

Edit `config.local.json`:

```json
{
  "scan": {
    "rootPath": "/absolute/path/to/your/project",
    "includeGlobs": ["**/*.php", "**/*.js", "**/*.ts"],
    "excludeGlobs": ["**/vendor/**", "**/node_modules/**", "**/dist/**"]
  }
}
```

`rootPath` must be an **absolute path**. Globs are glob(3) syntax relative to `rootPath`.

## 3. First scan and baseline seed

```bash
npm run scan
npm run baseline:seed
```

First run takes 30-90 seconds depending on codebase size. The baseline snapshot accepts every current finding as "legacy tech-debt" — from now on the agent only sees *new* violations.

## 4. Register with Claude Code

Add to `~/.claude.json`:

```json
{
  "mcpServers": {
    "quality-guardian": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/quality-guardian-mcp/src/index.js"],
      "env": { "QG_CONFIG": "/absolute/path/to/quality-guardian-mcp/config.local.json" }
    }
  }
}
```

Restart Claude Code.

## 5. Verify

Inside a Claude Code session:

```
/mcp
```

You should see `quality-guardian` with 7 tools (`qg_digest`, `qg_scan_file`, …).

Ask the agent: *"Show me the current quality digest."* — Claude calls `mcp__quality-guardian__qg_digest` and prints the top CRITICAL findings.

## 6. Wire the SessionStart hook (optional but recommended)

Drop a one-line quality summary at the top of every session. Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "type": "command",
            "command": "node /absolute/path/to/quality-guardian-mcp/src/scripts/digest.js --format=session-reminder",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

From the next session onward, Claude sees `CRITICAL=N, WARNING=N, baseline=N` before it processes your first prompt.

## 7. Automate re-scans (optional)

Full scan is expensive; don't run it on every edit. Use cron (daily) + the `qg_scan_file` MCP tool (per-edit):

```
# /etc/cron.d/quality-guardian — daily at 03:00
0 3 * * * root cd /opt/quality-guardian-mcp && /usr/bin/node src/scripts/scan.js >> /var/log/quality-guardian.log 2>&1
```

`qg_scan_file` is called by the agent automatically before it edits a file (if you set up the post-edit hook — see [`mcp-integration.md`](mcp-integration.md)).

## What's next

- Write project-specific Semgrep rules — [`custom-rules.md`](custom-rules.md)
- Understand the architecture — [`architecture.md`](architecture.md)
- Advanced MCP integration — [`mcp-integration.md`](mcp-integration.md)
