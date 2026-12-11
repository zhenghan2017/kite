#!/usr/bin/env node
/**
 * Antigravity (agy) Lifecycle Hook Bridge for Kite.
 * Reads hook JSON payload from stdin, forwards to local Kite server,
 * and outputs strict protojson response to stdout.
 * Exits with code 1 if Kite server is offline/unreachable so agy triggers fail-open.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function getPort() {
  if (process.env.KITE_SERVER_URL) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.kite', 'config.json'), 'utf8'));
    if (cfg.port) return cfg.port;
  } catch {
    // default
  }
  return 5656;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main() {
  // ACP-managed sessions handle permissions, tool lifecycle, and turn completion
  // natively over JSON-RPC; skip shell hooks to prevent duplicate approvals/pushes.
  if (process.env.KITE_ACP_MANAGED === '1') {
    const raw = await readStdin();
    let isPreTool = false;
    try {
      isPreTool = JSON.parse(raw)?.hookEventName === 'PreToolUse';
    } catch {
      // ignore malformed payload
    }
    process.stdout.write(JSON.stringify(isPreTool ? { decision: 'allow' } : {}));
    return;
  }

  const raw = await readStdin();
  if (!raw) {
    process.exitCode = 1;
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.exitCode = 1;
    return;
  }

  const baseUrl = process.env.KITE_SERVER_URL || `http://127.0.0.1:${getPort()}`;
  const body = {
    ...payload,
    kiteSessionId: process.env.KITE_SESSION_ID || null,
    tmuxPane: process.env.TMUX_PANE || null,
  };

  const controller = new AbortController();
  const isPreTool = payload.hookEventName === 'PreToolUse';
  const timeoutMs = isPreTool ? 275000 : 4000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${baseUrl}/api/hooks/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      process.exitCode = 1;
      return;
    }
    const text = await res.text();
    const parsed = JSON.parse(text);
    if (isPreTool && !parsed.decision) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }
    process.stdout.write(text);
  } catch {
    // Kite server offline or timed out -> exit 1 to trigger fail-open
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
  }
}

main();
