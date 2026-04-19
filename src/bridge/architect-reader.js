import fs from 'node:fs';
import path from 'node:path';

/**
 * Read-only bridge to support-architect's dependency map.
 *
 * Directory layout (Tehprof-specific):
 *   /srv/.claude/agent-memory/support-architect/
 *     dependency-map/
 *       _INDEX.md
 *       tables/<table_name>.md       ← file:line refs per column
 *     decisions.md                   ← architectural decisions log (optional)
 *
 * We expose two operations:
 *
 *   getModuleFiles(moduleName)
 *     — resolves a human module name ('billing', 'router', 'ai', ...) to a
 *       list of Support file paths relative to scan.rootPath by matching
 *       hand-curated module maps AND the file-reference links in the tables
 *       that belong to that module.
 *
 *   listTables() / getTableRefs(table)
 *     — low-level access for arbitrary queries.
 *
 * The reader never writes. It is safe to call from any context — including
 * the MCP server which has no file-system write rights inside the agent
 * memory directory (only the architect agent writes there).
 */

// Hand-curated module → (files, tables) mapping. Tables are used to derive
// additional files automatically from dependency-map/tables/<table>.md links.
// Keys align with the language the user/architect uses ('billing', 'router').
const MODULE_MAP = {
  billing: {
    files: [
      'app/api/billing.php',
      'app/api/billing-webhook.php',
      'app/api/settings.php',
      'app/js/admin-billing.js',
      'app/js/plan-data.js',
    ],
    tables: ['subscriptions', 'payments', 'tariff_plans', 'client_settings'],
  },
  router: {
    files: [
      'app/api/channel-router.php',
      'app/api/channel-webhook.php',
      'app/api/channels.php',
    ],
    tables: ['tickets', 'ticket_messages', 'channels'],
  },
  ai: {
    files: [
      'app/api/dina.php',
      'app/api/ai-director.php',
      'app/api/ai-kb.php',
      'app/api/admin-ai-api.php',
      'app/js/admin-settings-ai.js',
    ],
    tables: ['ai_suggestions', 'kb_docs'],
  },
  auth: {
    files: [
      'app/api/auth.php',
      'app/api/tenant-auth.php',
      'app/api/mobile-auth.php',
      'app/api/mcp-auth.php',
    ],
    tables: ['admin_sessions', 'totp_secrets', 'ip_whitelist', 'user_auth_methods'],
  },
  tickets: {
    files: [
      'app/api/tickets.php',
      'app/api/messages.php',
      'app/js/admin-ticket-detail.js',
      'app/js/admin-ticket-actions.js',
    ],
    tables: ['tickets', 'ticket_messages', 'ticket_files', 'ticket_participants', 'ticket_status_log'],
  },
  contacts: {
    files: [
      'app/api/admin-contacts.php',
      'app/js/admin-contacts.js',
      'app/js/admin-client-orgs.js',
    ],
    tables: ['contacts', 'contact_b24_links', 'contact_phones', 'contact_emails', 'contact_companies', 'client_orgs'],
  },
  notifications: {
    files: ['app/api/notifications.php', 'app/js/admin-settings-notifications.js'],
    tables: ['notifications', 'notification_preferences'],
  },
  integrations: {
    files: [
      'app/api/integrations/IntegrationManager.php',
      'app/api/integrations/IntegrationAdapter.php',
      'app/api/integrations/Capability.php',
    ],
    tables: [],
  },
  whatsapp: { files: ['app/api/whatsapp.php'], tables: [] },
  telegram: { files: ['app/api/telegram.php', 'app/api/telegram-chat.php'], tables: [] },
  email: { files: ['app/api/email-imap.php', 'app/api/mailer.php'], tables: [] },
  b24: { files: ['app/api/b24.php', 'app/api/webhook.php', 'app/api/install.php'], tables: ['portal_users'] },
  automation: {
    files: ['app/api/automation.php', 'app/api/webhooks.php', 'app/api/webhook-in.php', 'app/js/admin-settings-automation.js'],
    tables: ['automation_rules', 'automation_log', 'webhooks', 'webhook_log', 'incoming_webhooks', 'cron_jobs'],
  },
};

const DEFAULT_MEMORY_ROOT = '/srv/.claude/agent-memory/support-architect';
const DEFAULT_SCAN_ROOT = '/srv/apps/support';

function resolveMemoryRoot(cfg) {
  return cfg?.bridge?.architectMemoryRoot || DEFAULT_MEMORY_ROOT;
}

function resolveScanRoot(cfg) {
  return cfg?.scan?.rootPath || DEFAULT_SCAN_ROOT;
}

function extractFileRefs(md) {
  // Dependency-map lines look like "- [api/tickets.php:343](/srv/apps/support/app/api/tickets.php#L343)".
  // Capture both the display path and the absolute path; prefer the abs path.
  const out = new Set();
  const re = /\(\s*(\/srv\/apps\/support\/[^)#\s]+)(?:#L\d+)?\s*\)/g;
  let m;
  while ((m = re.exec(md)) !== null) {
    out.add(m[1]);
  }
  return out;
}

export function readTableRefs(tableName, cfg) {
  const root = resolveMemoryRoot(cfg);
  const file = path.join(root, 'dependency-map', 'tables', `${tableName}.md`);
  if (!fs.existsSync(file)) return { exists: false, files: [], path: file };
  const md = fs.readFileSync(file, 'utf8');
  return { exists: true, files: [...extractFileRefs(md)], path: file };
}

export function listTables(cfg) {
  const root = resolveMemoryRoot(cfg);
  const dir = path.join(root, 'dependency-map', 'tables');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.replace(/\.md$/, ''))
    .sort();
}

export function getModuleFiles(moduleName, cfg) {
  const key = String(moduleName || '').trim().toLowerCase();
  const spec = MODULE_MAP[key];
  const scanRoot = resolveScanRoot(cfg);
  const known = spec?.files || [];
  const viaTables = new Set();

  for (const t of spec?.tables || []) {
    const ref = readTableRefs(t, cfg);
    for (const absPath of ref.files) {
      if (absPath.startsWith(scanRoot + '/')) {
        viaTables.add(absPath.slice(scanRoot.length + 1));
      }
    }
  }

  const files = new Set();
  for (const f of known) files.add(f);
  for (const f of viaTables) files.add(f);

  return {
    module: key,
    known: spec ? true : false,
    scanRoot,
    files: [...files].sort(),
    tables: spec?.tables || [],
  };
}

export function knownModules() {
  return Object.keys(MODULE_MAP).sort();
}
