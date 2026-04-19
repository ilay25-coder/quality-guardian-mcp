# MCP Integration

Quality Guardian speaks MCP over two transports:

- **stdio** — agent spawns the server as a subprocess (default for Claude Code, Cursor, Windsurf)
- **Streamable HTTP** (MCP spec 2025-03-26) — set `QG_TRANSPORT=http`. For shared team deployments, Admin UIs, or remote agents.

## Claude Code

### Basic registration (stdio)

Add to `~/.claude.json`:

```json
{
  "mcpServers": {
    "quality-guardian": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/quality-guardian-mcp/src/index.js"],
      "env": {
        "QG_CONFIG": "/absolute/path/to/quality-guardian-mcp/config.local.json"
      }
    }
  }
}
```

Restart Claude Code, open `/mcp` — you should see `quality-guardian` with 7 tools.

### Session Start hook

Makes the agent see `CRITICAL=N, WARNING=N, baseline=N` as a System Reminder at the top of every session. Add to `~/.claude/settings.json`:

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

The digest script prints JSON that Claude Code interprets as context. If `quality.db` is missing, it prints nothing — silent failure is intentional.

### Post-Edit hook (optional)

Re-scans the edited file and surfaces new findings immediately. Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node /absolute/path/to/quality-guardian-mcp/src/scripts/scan-file.js \"$CLAUDE_TOOL_INPUT_file_path\"",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

After Claude edits a file, `scan-file.js` runs Semgrep on just that file and appends new findings to `quality.db`. Next `qg_digest` call picks them up.

## Cursor

Cursor reads MCP server definitions from **Settings → MCP Servers**. Add:

```json
{
  "quality-guardian": {
    "command": "node",
    "args": ["/absolute/path/to/quality-guardian-mcp/src/index.js"],
    "env": {
      "QG_CONFIG": "/absolute/path/to/quality-guardian-mcp/config.local.json"
    }
  }
}
```

Session Start hooks are not exposed in Cursor yet — digest becomes a regular MCP tool call (`qg_digest`) that the agent calls on demand.

## Windsurf

Windsurf uses `~/.codeium/windsurf/mcp_config.json`. Same shape as Claude Code stdio:

```json
{
  "mcpServers": {
    "quality-guardian": {
      "command": "node",
      "args": ["/absolute/path/to/quality-guardian-mcp/src/index.js"],
      "env": { "QG_CONFIG": "/absolute/path/to/config.local.json" }
    }
  }
}
```

## HTTP transport (team deployments)

For a shared quality-guardian instance that multiple developers or CI jobs hit:

```bash
QG_TRANSPORT=http QG_HOST=0.0.0.0 QG_PORT=8102 npm start
```

systemd unit:

```ini
# /etc/systemd/system/quality-guardian-mcp.service
[Unit]
Description=Quality Guardian MCP Server
After=network.target

[Service]
Type=simple
User=quality
WorkingDirectory=/opt/quality-guardian-mcp
ExecStart=/usr/bin/node /opt/quality-guardian-mcp/src/index.js
Environment=QG_TRANSPORT=http
Environment=QG_HOST=127.0.0.1
Environment=QG_PORT=8102
Environment=QG_CONFIG=/opt/quality-guardian-mcp/config.local.json
Restart=always
MemoryMax=512M

[Install]
WantedBy=multi-user.target
```

Put nginx in front with TLS for remote access.

### Client config for HTTP

Claude Code + HTTP transport:

```json
{
  "mcpServers": {
    "quality-guardian": {
      "type": "http",
      "url": "https://qg.internal.example.com/mcp"
    }
  }
}
```

## REST endpoints (Admin UI)

When running in HTTP mode, 6 REST endpoints expose the same data as MCP tools:

| Endpoint | Method | Returns |
|----------|--------|---------|
| `/api/stats` | GET | Counters by severity / tool |
| `/api/violations` | GET | Paginated violations (filters: severity, tool, file_prefix) |
| `/api/runs` | GET | Scan history |
| `/api/trends` | GET | Severity counts over time |
| `/api/resolve` | POST | Mark a violation as resolved |
| `/api/snooze` | POST | Snooze a violation until a timestamp |

Useful for building a quality dashboard alongside your existing observability stack.

## MCP tools reference

```
qg_digest                    { severity?, topN?, format? }
  → Top-N findings by priority. Cached; cheap to call.

qg_scan_file                 { path }
  → Scan one file with Semgrep. Writes to quality.db.

qg_scan_module               { module }
  → Scan findings scoped to a logical module (requires architect bridge).

qg_scan_full                 { }
  → Full re-scan. Slow — prefer cron.

qg_baseline_status           { }
  → Open count vs. baseline count vs. resolved-this-week.

qg_list_open                 { severity?, file_prefix?, limit? }
  → Paginated list of unresolved findings.

qg_info                      { }
  → Server version, enabled analyzers, last scan timestamp.
```

All tools return `{ content: [{ type: 'text', text: '...' }] }` — standard MCP response shape.

## See also

- [`quickstart.md`](quickstart.md)
- [`architecture.md`](architecture.md)
- [`custom-rules.md`](custom-rules.md)
