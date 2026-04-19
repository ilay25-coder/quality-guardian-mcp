#!/usr/bin/env node
/**
 * Smoke-test harness for rules/tehprof-support/support.yml.
 *
 * For each of the 12 rules we materialise a tiny file with one known-bad line,
 * run semgrep on it, and assert the expected rule fires. The harness exits 0
 * iff all 12 fire and there are zero uncaught parse errors.
 *
 * Run:  node /srv/tools/quality-guardian-mcp/scripts/test-semgrep-rules.js
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RULES_FILE = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '..',
  'rules',
  'tehprof-support',
  'support.yml'
);

/**
 * CASES: rule_id → { file (relative to tmp dir), contents }.
 * Each contents block must contain at least one line that triggers the rule.
 * File names mirror real Support layout so `paths.include` globs match.
 */
const CASES = {
  'legacy-notify-function-call': {
    file: 'api/foo.php',
    contents: `<?php
function foo(): void {
    notify_new_ticket(42);
}
`,
  },
  't-fallback-antipattern': {
    file: 'app/js/demo-module.js',
    contents: `function demo() {
  return t('some_key') || 'fallback';
}
`,
  },
  'missing-tenant-id-in-where': {
    file: 'api/demo-handler.php',
    contents: `<?php
db_all("SELECT id FROM tickets WHERE status = ?", [$status]);
`,
  },
  'direct-portal-users-lookup': {
    file: 'api/demo-legacy.php',
    contents: `<?php
db_val("SELECT first_name FROM portal_users WHERE portal_domain = ? AND user_id = ?", [$p, $u]);
`,
  },
  'direct-wa-check-bypass': {
    file: 'api/demo-messenger.php',
    contents: `<?php
check_whatsapp_number('+77001234567');
`,
  },
  'direct-tg-check-bypass': {
    file: 'api/demo-messenger-tg.php',
    contents: `<?php
check_telegram_numbers_batch($session, ['+77001234567']);
`,
  },
  'author-id-neq-filter': {
    file: 'api/demo-tickets.php',
    contents: `<?php
db_all("SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = ? AND author_id != ?", [$t, $u]);
`,
  },
  'emoji-in-js-source': {
    file: 'app/js/admin-demo.js',
    contents: `const greeting = 'Hello \u{1F44B}';
`,
  },
  'raw-dollar-post-access-without-auth': {
    file: 'api/demo-noauth.php',
    contents: `<?php
$id = $_POST['id'] ?? 0;
echo $id;
`,
  },
  'plaintext-secret-write': {
    file: 'api/demo-secret.php',
    contents: `<?php
$api_key = "FAKE_FIXTURE_FOR_SEMGREP_TESTING_ONLY";
`,
  },
  'manual-ticket-messages-insert': {
    file: 'api/demo-manual-insert.php',
    contents: `<?php
db_exec("INSERT INTO ticket_messages (ticket_id, body) VALUES (?, ?)", [$id, $body]);
`,
  },
  'portal-comparison-without-domain': {
    file: 'api/demo-portal-compare.php',
    contents: `<?php
db_val("SELECT id FROM tickets WHERE user_id = ?", [$uid]);
`,
  },
};

function main() {
  if (!fs.existsSync(RULES_FILE)) {
    process.stderr.write(`RULES_FILE not found: ${RULES_FILE}\n`);
    process.exit(2);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-smoke-'));
  try {
    // Materialise all cases.
    for (const [ruleId, { file, contents }] of Object.entries(CASES)) {
      const dest = path.join(tmpRoot, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, contents);
    }

    const proc = spawnSync(
      'semgrep',
      [
        '--config',
        RULES_FILE,
        '--json',
        '--quiet',
        '--metrics=off',
        '--no-git-ignore',
        '--disable-version-check',
        tmpRoot,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 }
    );

    if (proc.error) throw proc.error;
    let data;
    try {
      data = JSON.parse(proc.stdout || '{}');
    } catch (e) {
      process.stderr.write(`Semgrep returned non-JSON output:\n${proc.stdout?.slice(0, 400)}\n`);
      process.stderr.write(`stderr:\n${(proc.stderr || '').slice(0, 800)}\n`);
      process.exit(3);
    }

    const results = Array.isArray(data.results) ? data.results : [];
    const errors = Array.isArray(data.errors) ? data.errors : [];

    const fired = new Set(
      results.map((r) => {
        const id = r.check_id || '';
        const i = id.lastIndexOf('.');
        return i >= 0 ? id.slice(i + 1) : id;
      })
    );

    const missing = Object.keys(CASES).filter((id) => !fired.has(id));
    const extra = [...fired].filter((id) => !CASES[id]);
    const unmatched = results.filter((r) => {
      const id = r.check_id || '';
      const i = id.lastIndexOf('.');
      const short = i >= 0 ? id.slice(i + 1) : id;
      const expectedFile = CASES[short]?.file;
      return expectedFile && !r.path.endsWith(expectedFile);
    });

    const line = (l, ok) => `  ${ok ? '[ok]' : '[FAIL]'} ${l}`;
    const report = [
      `Semgrep smoke: ${results.length} finding(s), ${errors.length} parse error(s)`,
      ...Object.keys(CASES).map((id) => line(id, fired.has(id))),
    ];

    if (extra.length) {
      report.push(`UNEXPECTED rule ids fired: ${extra.join(', ')}`);
    }
    if (errors.length) {
      report.push(`SEMGREP ERRORS (first): ${errors[0].message}`);
    }

    process.stdout.write(report.join('\n') + '\n');

    const ok = missing.length === 0 && errors.length === 0;
    process.exit(ok ? 0 : 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main();
