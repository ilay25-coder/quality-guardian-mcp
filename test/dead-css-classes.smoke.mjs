#!/usr/bin/env node
/**
 * Smoke test for dead-css-classes detector.
 * Creates a fixture with:
 *   - CSS file defining 3 classes: .used-btn (referenced), .dyn-lazy (whitelisted), .really-dead (unused)
 *   - JS using class= attribute with .used-btn
 *   - nothing for .really-dead
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runDeadCssClasses } from '../src/custom-detectors/dead-css-classes.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-dead-css-'));
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

const cssPath = path.join(root, 'design.css');
fs.writeFileSync(cssPath, [
  '.used-btn { color: red; }',
  '.dyn-lazy-a { display: none; }',
  '.really-dead { font-weight: bold; }',
  '',
].join('\n'));

fs.writeFileSync(path.join(root, 'app.js'), [
  'document.body.innerHTML = \'<button class="used-btn">ok</button>\';',
  '',
].join('\n'));

const cfg = {
  scan: { rootPath: root, excludeGlobs: [] },
  customDetectors: {
    deadCssClasses: {
      enabled: true,
      cssFiles: [cssPath],
      classPrefixWhitelist: ['dyn-'],
    },
  },
};

const result = await runDeadCssClasses(cfg);
const deadNames = new Set(
  result.findings.map(f => f.message.match(/"\.([^"]+)"/)?.[1]).filter(Boolean)
);

const assertions = [
  ['result has findings array', Array.isArray(result.findings)],
  ['result has meta object', result.meta && typeof result.meta === 'object'],
  ['.used-btn NOT dead (grep hit via class=)', !deadNames.has('used-btn')],
  ['.dyn-lazy-a NOT dead (whitelist prefix)', !deadNames.has('dyn-lazy-a')],
  ['.really-dead IS dead', deadNames.has('really-dead')],
  ['whitelisted counter incremented', result.meta.whitelisted >= 1],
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
