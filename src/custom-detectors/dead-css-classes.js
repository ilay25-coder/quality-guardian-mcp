import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

/**
 * Dead CSS classes detector.
 *
 * Config:
 *   customDetectors.deadCssClasses.enabled
 *   customDetectors.deadCssClasses.cssFiles — array of absolute paths to CSS files
 *   customDetectors.deadCssClasses.htmlJsRoots — dirs to grep for class usage (default: scan.rootPath)
 *   customDetectors.deadCssClasses.classPrefixWhitelist — array of prefixes; classes starting with
 *     any of these are excluded from the dead-check (e.g. `"msg-"` for chat rows built via
 *     `'msg-' + type` — static grep can't see them).
 *
 * Strategy:
 *   1. Extract class selectors from CSS: `.class-name` (word chars incl. dash/underscore)
 *   2. For each class, grep for any of:
 *        - class="...classname..."   (HTML attributes — with word boundaries)
 *        - classList.add/remove/toggle('classname')
 *        - className = / += '...classname...'
 *        - jQuery/vanilla: '.classname'  (CSS selector usage in JS)
 *   3. Report classes that appear 0 times outside the CSS file itself.
 *
 * Limitations:
 *   - Utility classes generated dynamically (`'tab-' + id`) are NOT detected — will look dead.
 *     Mitigated via `classPrefixWhitelist` config.
 *   - Pseudo-selectors (`.foo:hover`, `.foo.bar`) are stripped to base `.foo` / `.bar`.
 */

const CLASS_SELECTOR_REGEX = /\.([a-zA-Z][a-zA-Z0-9_-]{1,80})/g;
const COMMON_SHORT_CLASSES = new Set(['row', 'col', 'btn', 'tab', 'hint', 'box', 'tag', 'pill']);

function extractClassesWithLines(cssPath) {
  const content = fs.readFileSync(cssPath, 'utf8');
  const lines = content.split('\n');
  const classes = new Map();
  for (let i = 0; i < lines.length; i++) {
    // Only look at lines that contain selectors (i.e., likely ending with `{` or comma).
    const line = lines[i];
    if (!/[{,]/.test(line)) continue;
    // Strip string contents to avoid picking up `.class` in url() or content:'.'.
    const safeLine = line.replace(/(['"]).*?\1/g, '""').replace(/\/\*.*?\*\//g, '');
    let m;
    CLASS_SELECTOR_REGEX.lastIndex = 0;
    while ((m = CLASS_SELECTOR_REGEX.exec(safeLine)) !== null) {
      const cls = m[1];
      if (!classes.has(cls)) classes.set(cls, i + 1);
    }
  }
  return classes;
}

export async function runDeadCssClasses(cfg) {
  const dCfg = cfg.customDetectors?.deadCssClasses;
  if (!dCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };
  const cssFiles = (dCfg.cssFiles || []).filter((f) => fs.existsSync(f));
  if (!cssFiles.length) return { findings: [], meta: { skipped: 'no css files on disk' } };
  const prefixWhitelist = Array.isArray(dCfg.classPrefixWhitelist) ? dCfg.classPrefixWhitelist : [];

  const root = dCfg.htmlJsRoots?.[0] || cfg.scan.rootPath;
  const excludes = (cfg.scan.excludeGlobs || []).map((g) => `--glob '!${g}'`);
  // Exclude css files themselves from usage search.
  for (const f of cssFiles) {
    const rel = path.relative(root, f);
    if (rel && !rel.startsWith('..')) excludes.push(`--glob '!**/${rel}'`);
  }
  const excludeArgs = excludes.join(' ');

  const findings = [];
  let totalClasses = 0, dead = 0, whitelisted = 0;

  for (const cssPath of cssFiles) {
    const classes = extractClassesWithLines(cssPath);
    const relCss = path.relative(cfg.scan.rootPath, cssPath) || cssPath;

    for (const [cls, line] of classes.entries()) {
      if (cls.length < 4 && !COMMON_SHORT_CLASSES.has(cls)) continue;
      if (COMMON_SHORT_CLASSES.has(cls)) continue;
      if (prefixWhitelist.length && prefixWhitelist.some((p) => p && cls.startsWith(p))) {
        whitelisted++;
        continue;
      }
      totalClasses++;

      // F370 W1: use an OR alternation in rg covering 4 branches.
      // Backticks removed from character classes — bash execSync expands them as command
      // substitution → rg errors out → all classes were being reported as dead (1616 FP).
      // Branch 4 added: bare string literal ("class-name" in object values / ternaries /
      // concatenations) — catches `'priority-medium'`, `' msg-channel-whatsapp'`, etc.
      //   1. class="... cls ..."   (HTML attribute)
      //   2. classList.(add|remove|toggle|contains|replace)('cls'|"cls")
      //   3. '.cls' or ".cls" as selector string in JS
      //   4. "...cls..." or '...cls...' — bare string literal
      const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern =
        `(class\\s*=\\s*["'][^"']*\\b${escaped}\\b|` +
        `classList\\.(add|remove|toggle|contains|replace)\\(['"]${escaped}['"]|` +
        `\\.${escaped}["']|` +
        `["'][^"']*\\b${escaped}\\b[^"']*["'])`;

      let found = false;
      try {
        execSync(
          `command -v rg >/dev/null 2>&1 && rg --count-matches --max-count 1 --quiet ${excludeArgs} -e ${JSON.stringify(pattern)} ${JSON.stringify(root)}`,
          { timeout: 4000, stdio: 'ignore', shell: '/bin/bash' }
        );
        found = true;
      } catch {
        found = false;
      }
      if (!found) {
        dead++;
        findings.push({
          tool: 'dead-css-classes',
          rule_id: 'dead-css-class',
          severity: 'info',
          category: 'dead_code',
          file: relCss,
          line,
          message: `CSS class ".${cls}" defined but never used in HTML/JS (class=, classList.*, className, or string selector)`,
        });
      }
    }
  }

  return { findings, meta: { cssFiles: cssFiles.length, classesChecked: totalClasses, dead, whitelisted } };
}
