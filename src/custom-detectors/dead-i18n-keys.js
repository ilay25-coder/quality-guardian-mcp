import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Dead i18n keys detector.
 *
 * Config:
 *   customDetectors.deadI18nKeys.enabled
 *   customDetectors.deadI18nKeys.i18nFiles — array of absolute paths
 *   customDetectors.deadI18nKeys.usagePattern — legacy, unused (kept for back-compat)
 *   customDetectors.deadI18nKeys.dynamicPrefixMinGroupSize — min keys in prefix group to consider
 *     dynamic-prefix candidate (default 3). Groups with ≥N members whose prefix is referenced
 *     via t('prefix_' + x) / t(`prefix_${x}`) in JS are protected as a whole.
 *     Multi-level prefixes are extracted, so key `aag_status_pending` belongs to groups
 *     `aag` AND `aag_status` simultaneously. Either group matching its usage pattern
 *     protects the key.
 *   customDetectors.deadI18nKeys.protectedPrefixes — explicit whitelist of prefix tokens
 *     (without trailing underscore). All keys matching these prefixes are protected
 *     regardless of runtime detection.
 *   customDetectors.deadI18nKeys.scanDataI18nAttribute — also count `data-i18n="KEY"`
 *     attribute as usage (for HTML-rendered public pages). Default true.
 *   customDetectors.deadI18nKeys.scanIndirectLiterals — F393: if true (default), also
 *     protect keys that appear as string literals in JS in indirect-usage contexts
 *     (object value `{k:'KEY'}`, array element `['KEY', ...]`, ternary branch `? 'KEY' :`,
 *     assignment `= 'KEY'`). Catches patterns where the key is passed to t() via a
 *     variable instead of a direct literal.
 *
 * For each key defined in the first i18n file (treated as the canonical key set):
 *   Phase 1:   detect dynamic-prefix protection (whole-group safety) — F392 canonical.
 *   Phase 1.5: detect indirect literal usage (object-key/array/ternary/assignment) — F393.
 *   Phase 2:   grep scan root for exact usage; if not protected and 0 hits -> key is dead.
 *
 * Reported as ONE finding per dead key, pointing to the file:line where the key lives
 * in the canonical i18n file.
 */

const KEY_DEFINITION_REGEX = /^\s*(['"]?)([a-zA-Z_][a-zA-Z0-9_.-]{1,120})\1\s*:\s*['"`]/;
const REGEX_META = /[.*+?^${}()|[\]\\]/g;

function parseKeysWithLines(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const keys = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(KEY_DEFINITION_REGEX);
    if (m) {
      const key = m[2];
      if (!keys.has(key)) keys.set(key, i + 1);
    }
  }
  return keys;
}

function escapeRegex(s) {
  return s.replace(REGEX_META, '\\$&');
}

function grepAny(root, pattern, excludeGlobs, extraArgs = []) {
  const args = ['--count-matches', '--max-count', '1', '--quiet'];
  for (const g of excludeGlobs || []) args.push('--glob', `!${g}`);
  for (const a of extraArgs) args.push(a);
  args.push('-e', pattern, root);
  try {
    const res = spawnSync('rg', args, { timeout: 10000, encoding: 'utf8' });
    if (res.error || res.signal) return false;
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * F392 / F393: extract ALL prefix boundaries for a key.
 *
 * For `aag_status_pending` → `['aag', 'aag_status']` (stops before the final segment
 * to avoid treating the key itself as its own prefix).
 *
 * For a 2-part key like `cj_sun` → `['cj']`.
 * For a 1-part key like `calls` → `[]` (no underscore, no prefix).
 */
function extractAllPrefixes(key) {
  const parts = key.split('_');
  if (parts.length < 2) return [];
  const out = [];
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? acc + '_' + parts[i] : parts[i];
    if (acc.length >= 2) out.push(acc);
  }
  return out;
}

/**
 * F392: detect dynamic-prefix usage and return set of keys whose prefix is accessed
 * via `t('prefix_' + x)` / `t(\`prefix_${x}\`)` in JS files. If ANY such access exists
 * for a given prefix, ALL keys belonging to that prefix become protected.
 *
 * F393: now extracts ALL prefix boundaries per key (multi-level), so nested prefixes
 * like `aag_status` are checked in addition to top-level `aag`.
 *
 * Also applies explicit whitelist from cfg.customDetectors.deadI18nKeys.protectedPrefixes.
 */
function scanDynamicPrefixes(root, keys, dCfg, combinedExcludes) {
  const minGroupSize = Number.isFinite(dCfg?.dynamicPrefixMinGroupSize)
    ? dCfg.dynamicPrefixMinGroupSize
    : 3;
  const explicitPrefixes = Array.isArray(dCfg?.protectedPrefixes) ? dCfg.protectedPrefixes : [];

  const prefixMap = new Map();
  for (const key of keys.keys()) {
    for (const p of extractAllPrefixes(key)) {
      if (!prefixMap.has(p)) prefixMap.set(p, new Set());
      prefixMap.get(p).add(key);
    }
  }

  const protectedKeys = new Set();

  for (const raw of explicitPrefixes) {
    const p = String(raw).replace(/_+$/, '');
    if (prefixMap.has(p)) {
      for (const k of prefixMap.get(p)) protectedKeys.add(k);
    }
  }

  const candidates = [];
  for (const [p, set] of prefixMap.entries()) {
    if (set.size >= minGroupSize) candidates.push(p);
  }

  for (const p of candidates) {
    const pe = escapeRegex(p);
    // Match prefix concat anywhere in JS — the key builder may be assigned to a
    // variable first ('aag_status_' + g.status; t(statusKey)). Since the prefix set
    // is bounded by actual i18n keys, this cannot over-match unrelated concats.
    const pattern = `['"]${pe}_['"]\\s*\\+|\`${pe}_\\$\\{`;
    const found = grepAny(root, pattern, combinedExcludes, ['--type', 'js']);
    if (found) {
      for (const k of prefixMap.get(p)) protectedKeys.add(k);
    }
  }

  return { protectedKeys, prefixGroupsScanned: candidates.length };
}

/**
 * F393: protect keys that appear as string literals in JS in indirect-usage contexts,
 * where the key is held by a variable / object-key / array element / ternary branch
 * and passed to t() dynamically.
 *
 * Matches the key literal `'KEY'` or `"KEY"` when preceded by one of `: = ? , [`
 * (i.e. in object-value / assignment / ternary / array / first-element position).
 * This is conservative by design — bare occurrences in free text or comments do NOT
 * protect. Only structural positions.
 *
 * Example matches (all become protected):
 *   { key: 'md_tickets_mo' }          // object value
 *   const X = 'md_tickets_mo'         // assignment
 *   ch === 'a' ? 'k1' : 'k2'          // ternary branches
 *   ['cj_sun', 'cj_mon', ...]         // array elements
 */
function scanIndirectLiterals(root, keys, protectedAlready, combinedExcludes) {
  const protectedNow = new Set();
  for (const key of keys.keys()) {
    if (protectedAlready.has(key)) continue;
    const ek = escapeRegex(key);
    const pattern = `(?::|=|\\?|,|\\[)\\s*['"]${ek}['"]`;
    if (grepAny(root, pattern, combinedExcludes, ['--type', 'js'])) {
      protectedNow.add(key);
    }
  }
  return protectedNow;
}

export async function runDeadI18nKeys(cfg) {
  const dCfg = cfg.customDetectors?.deadI18nKeys;
  if (!dCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };
  const files = dCfg.i18nFiles || [];
  if (!files.length) return { findings: [], meta: { skipped: 'no i18nFiles configured' } };
  const canonicalFile = files.find((f) => fs.existsSync(f));
  if (!canonicalFile) return { findings: [], meta: { skipped: 'no i18n file exists on disk' } };

  const keys = parseKeysWithLines(canonicalFile);
  if (keys.size === 0) return { findings: [], meta: { skipped: 'no keys extracted from i18n file' } };

  const root = cfg.scan.rootPath;
  const excludes = cfg.scan.excludeGlobs || [];
  const i18nExcludes = files
    .map((f) => path.relative(root, f))
    .filter((r) => r && !r.startsWith('..'))
    .map((r) => `**/${r}`);
  const combinedExcludes = [...excludes, ...i18nExcludes];

  const { protectedKeys, prefixGroupsScanned } = scanDynamicPrefixes(
    root,
    keys,
    dCfg,
    combinedExcludes
  );

  const scanIndirect = dCfg.scanIndirectLiterals !== false;
  let protectedByLiteral = 0;
  if (scanIndirect) {
    const indirect = scanIndirectLiterals(root, keys, protectedKeys, combinedExcludes);
    for (const k of indirect) protectedKeys.add(k);
    protectedByLiteral = indirect.size;
  }

  // F395 Hotfix Unification (2026-04-21): alias-functions for t() are BANNED by
  // Support CLAUDE.md invariant. Detector relies on that contract — only `t(` is
  // scanned. If an alias is ever introduced in violation, QG will correctly surface
  // it as N false-positive dead keys = loud signal to remove the alias.
  const scanDataI18n = dCfg.scanDataI18nAttribute !== false;
  const findings = [];
  const canonicalRel = path.relative(root, canonicalFile) || canonicalFile;
  let checked = 0;
  let dead = 0;
  let protectedSkipped = 0;

  for (const [key, line] of keys.entries()) {
    checked++;
    if (protectedKeys.has(key)) {
      protectedSkipped++;
      continue;
    }
    const k = escapeRegex(key);
    // Match `KEY` as literal anywhere inside t(...) args. Covers:
    //   t('KEY')                      — direct literal
    //   t(cond ? 'KEY' : 'OTHER')     — ternary branch
    //   t(`KEY`)                      — template literal
    //   t(prefix + 'KEY')             — concat with literal
    // The `[^)]{0,300}` tolerates ternary / concat / comment inside the call.
    const innerT = `\\bt\\((?:[^)]{0,300}?)?['"\`]${k}['"\`]`;
    const pattern = scanDataI18n
      ? `(?:${innerT}|data-i18n="${k}")`
      : innerT;
    const found = grepAny(root, pattern, combinedExcludes);
    if (!found) {
      dead++;
      findings.push({
        tool: 'dead-i18n-keys',
        rule_id: 'dead-i18n-key',
        severity: 'warning',
        category: 'dead_code',
        file: canonicalRel,
        line,
        message: `i18n key '${key}' is defined but never used via t('...') or data-i18n="..."`,
      });
    }
  }

  return {
    findings,
    meta: {
      canonicalFile: canonicalRel,
      checked,
      dead,
      protectedSkipped,
      prefixGroupsScanned,
      protectedByLiteral,
    },
  };
}
