import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

function deepMerge(target, source) {
  if (!source || typeof source !== 'object') return target;
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = target[key];
    if (sv && typeof sv === 'object' && !Array.isArray(sv) && tv && typeof tv === 'object' && !Array.isArray(tv)) {
      deepMerge(tv, sv);
    } else {
      target[key] = sv;
    }
  }
  return target;
}

export function loadConfig() {
  const defaultsPath = path.join(ROOT, 'config.default.json');
  const localPath = process.env.QG_CONFIG || path.join(ROOT, 'config.local.json');

  const defaults = JSON.parse(fs.readFileSync(defaultsPath, 'utf8'));
  const local = fs.existsSync(localPath) ? JSON.parse(fs.readFileSync(localPath, 'utf8')) : {};

  const cfg = deepMerge(JSON.parse(JSON.stringify(defaults)), local);

  if (!path.isAbsolute(cfg.storage.dbPath)) {
    cfg.storage.dbPath = path.resolve(ROOT, cfg.storage.dbPath);
  }
  cfg._rootDir = ROOT;
  return cfg;
}
