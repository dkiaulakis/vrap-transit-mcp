#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openDatabase } from '../src/db/schema.js';
import { createVrapMcpServer } from '../src/mcp/server.js';

const db = openDatabase(process.env.VRAP_DB_PATH);
const server = createVrapMcpServer(db, { isStdioAuthorized: true });
const transport = new StdioServerTransport();

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await server.close();
  } catch (err) {
    console.error('[vrap-mcp] server close error:', err?.message || err);
  }
  try {
    db.close();
  } catch (err) {
    console.error('[vrap-mcp] db close error:', err?.message || err);
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.connect(transport).catch((err) => {
  console.error('[vrap-mcp] failed to connect stdio transport:', err?.message || err);
  try {
    db.close();
  } catch {}
  process.exit(1);
});
