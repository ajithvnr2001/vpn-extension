#!/usr/bin/env node
/**
 * SwiftTunnel Browser v4.0 — Standalone Zero-Dependency MCP Stdio Server
 *
 * Bridges MCP clients (Claude Desktop, Claude Code, Cursor, Windsurf, Codex)
 * directly to the running SwiftTunnel Browser bridge (Node /api/agent/mcp or Rust HTTP MCP).
 *
 * Environment variables:
 *   SWIFTTUNNEL_BRIDGE_URL  Base URL of bridge (default: http://127.0.0.1:3000)
 *   SWIFTTUNNEL_TOKEN       Agent Pairing Token from SwiftTunnel Extension -> Tools
 */

import readline from 'readline';

const BRIDGE_URL = (process.env.SWIFTTUNNEL_BRIDGE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TOKEN = (process.env.SWIFTTUNNEL_TOKEN || process.env.SWIFTTUNNEL_AGENT_TOKEN || '').trim();
const MCP_ENDPOINT = BRIDGE_URL.endsWith('/mcp') ? BRIDGE_URL : `${BRIDGE_URL}/api/agent/mcp`;

function writeRpc(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function forwardRpc(message) {
  const headers = { 'Content-Type': 'application/json' };
  if (TOKEN) {
    headers['Authorization'] = `Bearer ${TOKEN}`;
  }
  const resp = await fetch(MCP_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(32000),
  });
  const text = await resp.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return {
      jsonrpc: '2.0',
      id: message.id ?? null,
      error: { code: -32603, message: `Invalid JSON from SwiftTunnel bridge (${resp.status})` },
    };
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    writeRpc({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  // Notifications have no id and expect no response in MCP stdio
  const isNotification = req.id === undefined || req.id === null;
  try {
    const reply = await forwardRpc(req);
    if (!isNotification && reply) {
      writeRpc(reply);
    }
  } catch (err) {
    if (!isNotification) {
      writeRpc({
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32000,
          message: `SwiftTunnel bridge unreachable at ${MCP_ENDPOINT}: ${err?.message || err}`,
        },
      });
    }
  }
});
