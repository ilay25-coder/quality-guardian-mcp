#!/usr/bin/env node
import { startMcpServer } from './core/server.js';

startMcpServer().catch((err) => {
  process.stderr.write(`[quality-guardian-mcp] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
