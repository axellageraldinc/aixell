#!/usr/bin/env node
// MCP server (stdio) that gives a Hermes agent the chat artifact tools (save_artifact, list_artifacts).
// Reads the shared secret from the aixell data directory and talks to aixell on loopback.
// Add to the agent's mcp_servers:
//   command: node
//   args: [/path/to/aixell/scripts/artifacts-mcp.js]
//   env: { AIXELL_URL: "http://127.0.0.1:8300", AIXELL_DATA_DIR: "/path/to/aixell/data" }
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_TOOLS } from '../src/artifact-tools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.env.AIXELL_URL || 'http://127.0.0.1:8300').replace(/\/$/, '');
const dataDir = process.env.AIXELL_DATA_DIR || path.join(root, 'data');
const PROTOCOL = '2024-11-05';

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
const fail = (id, code, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
const text = (value, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

async function callTool(name, args) {
  const { artifact_key: key, ...rest } = args ?? {};
  if (!key) return text('Missing artifact_key. Use the artifact key from your instructions in every call.', true);
  let token;
  try { token = fs.readFileSync(path.join(dataDir, 'artifacts-secret'), 'utf8').trim(); } catch { return text('Artifacts MCP is not initialized on this server.', true); }
  let res;
  try {
    res = await fetch(`${base}/api/artifacts/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ tool: name, args: rest, key }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return text('Could not reach aixell.', true);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) return text(body?.error?.message ?? `aixell answered ${res.status}.`, true);
  return text(body?.result ?? body, body?.result?.ok === false);
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') return reply(msg.id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'aixell-artifacts', version: '0.1.0' } });
  if (msg.method === 'ping') return reply(msg.id, {});
  if (msg.method === 'tools/list') return reply(msg.id, { tools: ARTIFACT_TOOLS });
  if (msg.method === 'tools/call') {
    const name = msg.params?.name;
    if (!ARTIFACT_TOOLS.some((t) => t.name === name)) return fail(msg.id, -32602, 'Unknown tool.');
    return reply(msg.id, await callTool(name, msg.params?.arguments ?? {}));
  }
  return fail(msg.id, -32601, 'Method not found.');
});
