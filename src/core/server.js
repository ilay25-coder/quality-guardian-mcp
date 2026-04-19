import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { loadConfig } from './config.js';
import { openDb, lastRunSummary, topOpenViolations } from './baseline.js';
import { renderDigest } from './digest.js';
import { getModuleFiles, knownModules } from '../bridge/architect-reader.js';

function buildMcp(cfg) {

  const mcp = new McpServer(
    { name: cfg.mcp.name, version: cfg.mcp.version },
    { capabilities: { tools: {}, resources: {} } }
  );

  mcp.registerTool(
    'qg_digest',
    {
      title: 'Quality digest of last run',
      description:
        'Returns a priority-ordered digest of the last quality scan: counts by severity, top-N NEW findings (not in baseline). Use at session start or before starting a task on a module.',
      inputSchema: {
        severity: z.enum(['critical', 'warning', 'info']).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        format: z.enum(['text', 'json']).optional(),
      },
    },
    async ({ severity, limit, format }) => {
      const out = renderDigest(cfg, { severity, limit, format: format ?? 'text' });
      if (format === 'json') {
        return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
      }
      return { content: [{ type: 'text', text: out }] };
    }
  );

  mcp.registerTool(
    'qg_baseline_status',
    {
      title: 'Baseline size and last-seen snapshot',
      description:
        'Reports how many findings are in the baseline (accepted tech-debt) vs currently open (new code). Useful to decide whether to re-seed baseline.',
      inputSchema: {},
    },
    async () => {
      const db = openDb(cfg.storage.dbPath);
      const baselineCount = db.prepare(`SELECT COUNT(*) AS c FROM quality_baseline`).get().c;
      const summary = lastRunSummary(db);
      db.close();
      const text = [
        `Baseline entries: ${baselineCount}`,
        summary
          ? `Last run #${summary.run.id} at ${summary.run.finished_at ?? summary.run.started_at}: total=${summary.run.violations_count}, new=${summary.run.new_count}, fixed=${summary.run.fixed_count}`
          : 'No runs yet.',
      ].join('\n');
      return { content: [{ type: 'text', text }] };
    }
  );

  mcp.registerTool(
    'qg_list_open',
    {
      title: 'List open (new) findings',
      description:
        'Lists findings that are NOT in baseline (i.e., new since last seed). Optionally filter by severity or file prefix.',
      inputSchema: {
        severity: z.enum(['critical', 'warning', 'info']).optional(),
        file_prefix: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    async ({ severity, file_prefix, limit }) => {
      const db = openDb(cfg.storage.dbPath);
      let rows = topOpenViolations(db, { limit: limit ?? 50, severity });
      db.close();
      if (file_prefix) rows = rows.filter((r) => r.file.startsWith(file_prefix));
      return {
        content: [
          {
            type: 'text',
            text: rows.length
              ? rows
                  .map(
                    (r) =>
                      `[${r.severity.toUpperCase()}] ${r.tool}:${r.rule_id}  ${r.file}${r.line ? ':' + r.line : ''}\n    ${r.message.slice(0, 240)}`
                  )
                  .join('\n')
              : 'No open findings.',
          },
        ],
      };
    }
  );

  mcp.registerTool(
    'qg_scan_file',
    {
      title: 'Cached findings for a single file',
      description:
        'Returns findings for a file from the last completed run. Both absolute and project-relative paths are tried. For a fresh scan use qg_scan_full.',
      inputSchema: { path: z.string() },
    },
    async ({ path: filePath }) => {
      const db = openDb(cfg.storage.dbPath);
      const runRow = db.prepare(`SELECT id FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`).get();
      if (!runRow) {
        db.close();
        return { content: [{ type: 'text', text: 'No runs yet. Run qg_scan_full first to populate cache.' }] };
      }
      const rows = db
        .prepare(
          `SELECT severity, category, tool, rule_id, line, message, status
           FROM quality_violations
           WHERE run_id = ? AND (file = ? OR file = ? OR file LIKE ?)
           ORDER BY line`
        )
        .all(runRow.id, filePath, filePath.replace(/^.*\/srv\/apps\/support\//, ''), '%' + filePath.split('/').pop());
      db.close();
      const lines = rows.length
        ? rows.map((r) => `[${r.severity.toUpperCase()} / ${r.status}] ${r.tool}:${r.rule_id}${r.line ? ' L' + r.line : ''}  ${r.message.slice(0, 220)}`)
        : ['No cached findings for this file.'];
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }
  );

  mcp.registerTool(
    'qg_scan_full',
    {
      title: 'Run full project scan (fresh)',
      description:
        'Spawns scripts/scan.js to re-scan the configured root with enabled collectors (knip, dead-i18n-keys, dead-db-columns, dead-css-classes). Expensive — use sparingly; prefer scheduled cron.',
      inputSchema: {
        seed_baseline: z.boolean().optional(),
        trigger: z.string().optional(),
      },
    },
    async ({ seed_baseline, trigger }) => {
      const { execFileSync } = await import('node:child_process');
      const path = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const scanScript = path.resolve(__dirname, '..', 'scripts', 'scan.js');
      const args = ['--trigger=' + (trigger ?? 'mcp_tool')];
      if (seed_baseline) args.push('--seed-baseline');
      try {
        const out = execFileSync('node', [scanScript, ...args], {
          encoding: 'utf8',
          timeout: 10 * 60 * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return { content: [{ type: 'text', text: out.trim() || 'Scan completed (no stdout).' }] };
      } catch (err) {
        const stderr = err?.stderr?.toString?.() || '';
        return { content: [{ type: 'text', text: `Scan failed: ${err?.message || err}\n${stderr.slice(0, 800)}` }] };
      }
    }
  );

  mcp.registerTool(
    'qg_scan_module',
    {
      title: 'Quality findings scoped to a logical module',
      description:
        'Resolves a module name (e.g. "billing", "router", "ai", "auth") to the Support files that belong to it via the support-architect dependency map, then returns open findings from the last run filtered to those files. Useful before starting work on a subsystem.',
      inputSchema: {
        module: z.string(),
        severity: z.enum(['critical', 'warning', 'info']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ module, severity, limit }) => {
      const spec = getModuleFiles(module, cfg);
      if (!spec.known) {
        return {
          content: [
            {
              type: 'text',
              text: `Unknown module "${module}". Known: ${knownModules().join(', ')}`,
            },
          ],
        };
      }
      const db = openDb(cfg.storage.dbPath);
      const runRow = db
        .prepare(`SELECT id FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`)
        .get();
      if (!runRow) {
        db.close();
        return { content: [{ type: 'text', text: 'No runs yet. Call qg_scan_full.' }] };
      }
      const sevClause = severity ? `AND severity = @sev` : '';
      const rows = db
        .prepare(
          `SELECT rule_id, tool, severity, category, file, line, message
           FROM quality_violations
           WHERE run_id = @run AND status = 'open' ${sevClause}
           ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, file, line`
        )
        .all({ run: runRow.id, sev: severity ?? null });
      db.close();

      const fileSet = new Set(spec.files);
      const matches = rows.filter(
        (r) => fileSet.has(r.file) || [...fileSet].some((f) => r.file.endsWith(f) || r.file.includes('/' + f))
      );
      const capped = matches.slice(0, limit ?? 50);

      const head = [
        `Module: ${spec.module} (files=${spec.files.length}, tables=${spec.tables.length})`,
        `Open findings in scope: ${matches.length} (showing ${capped.length})`,
      ];
      const lines = capped.length
        ? capped.map(
            (r) =>
              `[${r.severity.toUpperCase()}] ${r.tool}:${r.rule_id}  ${r.file}${r.line ? ':' + r.line : ''}\n    ${r.message.slice(0, 220)}`
          )
        : ['No open findings in this module.'];
      return { content: [{ type: 'text', text: [...head, '', ...lines].join('\n') }] };
    }
  );

  mcp.registerTool(
    'qg_info',
    {
      title: 'Server info and enabled tools',
      description: 'Reports MCP server version, configured scan root, which analyzers are enabled.',
      inputSchema: {},
    },
    async () => {
      const enabled = Object.entries(cfg.tools)
        .filter(([, v]) => v.enabled)
        .map(([k]) => k)
        .join(', ');
      const detectors = Object.entries(cfg.customDetectors || {})
        .filter(([, v]) => v.enabled)
        .map(([k]) => k)
        .join(', ') || '(none)';
      const text = [
        `quality-guardian-mcp v${cfg.mcp.version}`,
        `Scan root: ${cfg.scan.rootPath}`,
        `Analyzers enabled: ${enabled || '(none)'}`,
        `Custom detectors: ${detectors}`,
        `DB: ${cfg.storage.dbPath}`,
      ].join('\n');
      return { content: [{ type: 'text', text }] };
    }
  );

  return mcp;
}

async function startStdio(cfg) {
  const mcp = buildMcp(cfg);
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  process.stderr.write(`[quality-guardian-mcp] stdio ready, tools: qg_digest, qg_baseline_status, qg_list_open, qg_scan_file, qg_scan_full, qg_scan_module, qg_info\n`);
}

function handleRestApi(cfg, req, res, body) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const send = (status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const db = openDb(cfg.storage.dbPath);
  try {
    if (pathname === '/api/stats' && req.method === 'GET') {
      const sum = lastRunSummary(db);
      const baseline = db.prepare(`SELECT COUNT(*) AS c FROM quality_baseline`).get().c;
      return send(200, { baseline, run: sum?.run || null, bySeverity: sum?.newOpen || [] });
    }
    if (pathname === '/api/violations' && req.method === 'GET') {
      const severity = url.searchParams.get('severity');
      const statusF = url.searchParams.get('status') || 'open';
      const tool = url.searchParams.get('tool');
      const filePrefix = url.searchParams.get('file');
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '100', 10), 500);
      const offset = parseInt(url.searchParams.get('offset') || '0', 10) || 0;
      const runRow = db.prepare(`SELECT id FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`).get();
      if (!runRow) return send(200, { rows: [], total: 0 });
      const where = ['run_id = @run', `status = @status`];
      const params = { run: runRow.id, status: statusF };
      if (severity) { where.push(`severity = @sev`); params.sev = severity; }
      if (tool) { where.push(`tool = @tool`); params.tool = tool; }
      if (filePrefix) { where.push(`file LIKE @file`); params.file = filePrefix + '%'; }
      const total = db.prepare(`SELECT COUNT(*) AS c FROM quality_violations WHERE ${where.join(' AND ')}`).get(params).c;
      const rows = db.prepare(
        `SELECT id, rule_id, tool, severity, category, file, line, message, status, created_at
         FROM quality_violations WHERE ${where.join(' AND ')}
         ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, file, line
         LIMIT @limit OFFSET @offset`
      ).all({ ...params, limit, offset });
      return send(200, { rows, total, limit, offset });
    }
    if (pathname === '/api/runs' && req.method === 'GET') {
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '20', 10), 100);
      const rows = db.prepare(
        `SELECT id, started_at, finished_at, trigger, violations_count, new_count, fixed_count
         FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT ?`
      ).all(limit);
      return send(200, { rows });
    }
    if (pathname === '/api/trends' && req.method === 'GET') {
      const days = Math.min(parseInt(url.searchParams.get('days') || '30', 10), 365);
      const rows = db.prepare(
        `SELECT strftime('%Y-%m-%d', finished_at) AS day,
                SUM(violations_count) AS total,
                SUM(new_count) AS new_count,
                SUM(fixed_count) AS fixed_count
         FROM quality_runs WHERE finished_at IS NOT NULL
         AND finished_at >= datetime('now', '-' || ? || ' days')
         GROUP BY day ORDER BY day`
      ).all(days);
      return send(200, { rows });
    }
    if (pathname === '/api/resolve' && req.method === 'POST') {
      const id = parseInt(body?.id, 10);
      const note = String(body?.note || '').slice(0, 200);
      if (!id) return send(400, { error: 'id required' });
      const info = db.prepare(
        `UPDATE quality_violations SET status = 'resolved', message = message || CASE WHEN ? <> '' THEN ' [resolved: ' || ? || ']' ELSE '' END WHERE id = ?`
      ).run(note, note, id);
      return send(200, { ok: true, changed: info.changes });
    }
    if (pathname === '/api/snooze' && req.method === 'POST') {
      const id = parseInt(body?.id, 10);
      const note = String(body?.note || '').slice(0, 200);
      if (!id) return send(400, { error: 'id required' });
      const row = db.prepare(`SELECT fingerprint, rule_id, tool, file, line FROM quality_violations WHERE id = ?`).get(id);
      if (!row) return send(404, { error: 'not found' });
      db.prepare(
        `INSERT OR IGNORE INTO quality_baseline (fingerprint, rule_id, tool, file, line, ack_note) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(row.fingerprint, row.rule_id, row.tool, row.file, row.line, note || 'snoozed via UI');
      db.prepare(`UPDATE quality_violations SET status = 'baseline' WHERE fingerprint = ?`).run(row.fingerprint);
      return send(200, { ok: true });
    }
    return send(404, { error: 'not found' });
  } finally {
    db.close();
  }
}

async function startHttp(cfg) {
  const { host, port, path: mcpPath } = cfg.mcp.http;
  const httpServer = createServer(async (req, res) => {
    if (req.url && req.url.startsWith('/api/')) {
      try {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body;
        try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; }
        return handleRestApi(cfg, req, res, body);
      } catch (err) {
        process.stderr.write(`[quality-guardian-mcp] rest error: ${err?.stack || err}\n`);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        try { res.end(JSON.stringify({ error: String(err?.message || err) })); } catch {}
        return;
      }
    }
    if (!req.url || !req.url.startsWith(mcpPath)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const mcp = buildMcp(cfg);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
      });
      await mcp.connect(transport);
      res.on('close', () => {
        try { transport.close?.(); } catch {}
        try { mcp.close?.(); } catch {}
      });

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      await transport.handleRequest(req, res, body);
    } catch (err) {
      process.stderr.write(`[quality-guardian-mcp] http error: ${err?.stack || err}\n`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      try { res.end(JSON.stringify({ error: String(err?.message || err) })); } catch {}
    }
  });
  await new Promise((resolve) => httpServer.listen(port, host, resolve));
  process.stderr.write(`[quality-guardian-mcp] http ready on http://${host}:${port}${mcpPath}\n`);
}

export async function startMcpServer() {
  const cfg = loadConfig();
  const transport = process.env.QG_TRANSPORT || cfg.mcp.transport || 'stdio';
  if (transport === 'http') return startHttp(cfg);
  return startStdio(cfg);
}
