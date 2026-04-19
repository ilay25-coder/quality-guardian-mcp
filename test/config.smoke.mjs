#!/usr/bin/env node
/**
 * Smoke test for config.js — loadConfig + deep-merge semantics.
 *
 * We can't unit-test loadConfig in isolation (it resolves paths relative to the
 * package ROOT), so this test asserts the shipped config is valid and that
 * setting QG_CONFIG to an override JSON applies deep-merge correctly.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadConfig } from '../src/core/config.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-config-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

// Baseline: load default config (no QG_CONFIG set)
delete process.env.QG_CONFIG;
const base = loadConfig();

const assertions = [];

assertions.push(['loadConfig returns object', base && typeof base === 'object']);
assertions.push(['config has scan section', !!base.scan]);
assertions.push(['config has storage section', !!base.storage]);
assertions.push(['storage.dbPath is absolute', path.isAbsolute(base.storage.dbPath)]);
assertions.push(['_rootDir is absolute', path.isAbsolute(base._rootDir)]);
assertions.push(['scan.includeGlobs is array', Array.isArray(base.scan?.includeGlobs)]);

// Override: write a local override, set QG_CONFIG, verify deep merge
const overridePath = path.join(tmp, 'override.json');
fs.writeFileSync(overridePath, JSON.stringify({
  scan: { rootPath: '/tmp/fake-root' },
  customField: 'marker-value',
}));

process.env.QG_CONFIG = overridePath;
const merged = loadConfig();

assertions.push(['override rootPath applied', merged.scan.rootPath === '/tmp/fake-root']);
assertions.push(['customField added', merged.customField === 'marker-value']);
assertions.push(['non-overridden storage preserved', merged.storage !== undefined]);
// includeGlobs preserved when override only touches rootPath (deep merge inside scan{})
assertions.push(['includeGlobs preserved (deep merge)',
  Array.isArray(merged.scan.includeGlobs) && merged.scan.includeGlobs.length > 0]);

// Cleanup env so next tests don't inherit
delete process.env.QG_CONFIG;

let failed = 0;
for (const [label, ok] of assertions) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
}

if (failed > 0) {
  console.log(`\nFAIL — ${failed} assertion(s) failed`);
  process.exit(1);
}
console.log(`\nPASS — ${assertions.length}/${assertions.length} assertions OK`);
process.exit(0);
