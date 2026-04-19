#!/usr/bin/env node
import { loadConfig } from '../core/config.js';
import { renderDigest } from '../core/digest.js';

const cfg = loadConfig();
const arg = process.argv[2];
const format = arg === '--json' ? 'json' : 'text';
const out = renderDigest(cfg, { format });
process.stdout.write(typeof out === 'string' ? out + '\n' : JSON.stringify(out, null, 2) + '\n');
