#!/usr/bin/env node
/**
 * F392 smoke test for dead-i18n-keys detector.
 *
 * Creates a throwaway fixture directory with:
 *   - canonical i18n file (5 key types)
 *   - JS file with exact t() usage
 *   - JS file with dynamic prefix t('prefix_' + x) usage
 *   - HTML file with data-i18n="KEY" attribute usage
 *
 * Asserts detector behavior for each key type.
 * Exit 0 on success, 1 on any failed assertion.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runDeadI18nKeys } from '../src/custom-detectors/dead-i18n-keys.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-dead-i18n-'));
const cleanup = [];
function onExit() {
  for (const p of cleanup.reverse()) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
}
process.on('exit', onExit);
cleanup.push(root);

const i18nPath = path.join(root, 'i18n-ru.js');
fs.writeFileSync(i18nPath, [
  'const i18n = {',
  "  exact_used: 'Exact',",
  "  data_i18n_used: 'Data attr',",
  "  status_new: 'Новая',",
  "  status_done: 'Готово',",
  "  status_in_progress: 'В работе',",
  "  really_dead: 'Dead',",
  "  lone_orphan_foo: 'Lone no-group',",
  '};',
  ''
].join('\n'));

fs.writeFileSync(path.join(root, 'app.js'), [
  "const title = t('exact_used');",
  "for (const s of ['new','done','in_progress']) { render(t('status_' + s)); }",
  ''
].join('\n'));

fs.writeFileSync(path.join(root, 'page.html'), [
  '<html><body>',
  '  <span data-i18n="data_i18n_used">placeholder</span>',
  '</body></html>',
  ''
].join('\n'));

const cfg = {
  scan: { rootPath: root, excludeGlobs: [] },
  customDetectors: {
    deadI18nKeys: {
      enabled: true,
      i18nFiles: [i18nPath],
      dynamicPrefixMinGroupSize: 3,
      protectedPrefixes: [],
      scanDataI18nAttribute: true,
    },
  },
};

const result = await runDeadI18nKeys(cfg);
const deadKeys = new Set(
  result.findings.map((f) => f.message.match(/'([^']+)'/)?.[1]).filter(Boolean)
);

const assertions = [
  ['exact_used NOT dead (C1)', !deadKeys.has('exact_used')],
  ['data_i18n_used NOT dead (C2)', !deadKeys.has('data_i18n_used')],
  ['status_new protected by prefix (C4)', !deadKeys.has('status_new')],
  ['status_done protected by prefix (C4)', !deadKeys.has('status_done')],
  ['status_in_progress protected by prefix (C4)', !deadKeys.has('status_in_progress')],
  ['really_dead IS dead', deadKeys.has('really_dead')],
  ['lone_orphan_foo IS dead (no group ≥3)', deadKeys.has('lone_orphan_foo')],
  ['meta.checked = 7', result.meta.checked === 7],
  ['meta.dead = 2', result.meta.dead === 2],
  ['meta.protectedByPrefix = 3', result.meta.protectedByPrefix === 3],
  ['prefix group status_ scanned (size=3)', result.meta.prefixGroupsScanned >= 1],
];

let failed = 0;
for (const [label, ok] of assertions) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
}

if (failed > 0) {
  console.log(`\nFAIL — ${failed} assertion(s) failed`);
  console.log(`Findings: ${JSON.stringify(result.findings, null, 2)}`);
  console.log(`Meta: ${JSON.stringify(result.meta, null, 2)}`);
  process.exit(1);
}
console.log(`\nPASS — ${assertions.length}/${assertions.length} assertions OK`);
process.exit(0);
