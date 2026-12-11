#!/usr/bin/env node
/**
 * Kite environment & runtime diagnostics (`npm run doctor`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG_PATH } from '../server/config.mjs';
import { TMUX_BIN, TAILSCALE_BIN, AGY_BIN, getTailscaleInfo } from '../server/tmux.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

let warnings = 0;
let failures = 0;

function ok(label, detail = '') {
  console.log(`  [OK]   ${label}${detail ? ` — ${detail}` : ''}`);
}
function warn(label, detail = '') {
  warnings += 1;
  console.log(`  [WARN] ${label}${detail ? ` — ${detail}` : ''}`);
}
function fail(label, detail = '') {
  failures += 1;
  console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function checkHttp(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const body = await res.json().catch(() => null);
    return { ok: res.ok && Boolean(body?.ok), status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log('\nKite Doctor\n-----------');

  // 1. Core binaries
  for (const [name, bin] of [
    ['tmux', TMUX_BIN],
    ['agy', AGY_BIN],
    ['tailscale', TAILSCALE_BIN],
  ]) {
    if (fs.existsSync(bin)) ok(`Binary ${name}`, bin);
    else warn(`Binary ${name}`, `using PATH lookup (${bin})`);
  }

  // 2. node-pty spawn-helper executable bit
  const helpers = [
    path.join(ROOT_DIR, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'),
    path.join(ROOT_DIR, 'node_modules/node-pty/prebuilds/darwin-x64/spawn-helper'),
  ].filter((p) => fs.existsSync(p));
  if (helpers.length === 0) {
    warn('node-pty spawn-helper', 'prebuild not found (will use python3 PTY fallback)');
  } else {
    for (const h of helpers) {
      const mode = fs.statSync(h).mode & 0o111;
      if (mode) ok('node-pty spawn-helper', `${path.relative(ROOT_DIR, h)} (+x)`);
      else fail('node-pty spawn-helper', `missing +x on ${h} (run npm install or chmod +x)`);
    }
  }

  // 3. Config & Web Push
  let port = 5656;
  if (fs.existsSync(CONFIG_PATH)) {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    port = cfg.port || 5656;
    ok('Config', `${CONFIG_PATH} (port ${port})`);
    const sub = cfg.vapidSubject || '';
    if (!sub || sub.includes('localhost') || sub.includes('.localdomain')) {
      fail('VAPID subject', `Apple APNs rejects "${sub}"`);
    } else {
      ok('VAPID subject', sub);
    }
    const subCount = Array.isArray(cfg.subscriptions) ? cfg.subscriptions.length : 0;
    if (subCount === 0) warn('Web Push subscriptions', '0 devices subscribed');
    else if (subCount > 2) warn('Web Push subscriptions', `${subCount} devices (consider resetting stale subscriptions in Settings)`);
    else ok('Web Push subscriptions', `${subCount} device(s)`);
  } else {
    fail('Config', `${CONFIG_PATH} not found`);
  }

  // 4. agy hooks.json
  const hooksPath = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
  if (fs.existsSync(hooksPath)) {
    try {
      const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
      const kiteHook = hooks['kite-mobile-bridge'];
      if (!kiteHook || !kiteHook.enabled) {
        fail('agy Hooks', 'kite-mobile-bridge missing or disabled (run npm run install-hooks)');
      } else {
        const preCmd = kiteHook.SessionStart?.[0]?.command || '';
        const matcher = kiteHook.PreToolUse?.[0]?.matcher || '';
        if (preCmd.includes('/Cellar/')) {
          warn('agy Hooks Node path', `pinned to Homebrew Cellar (${preCmd}); run npm run install-hooks`);
        } else {
          ok('agy Hooks', `installed in ${hooksPath}`);
        }
        if (matcher.includes('ask_question')) {
          ok('agy Hook ask_question', 'enabled');
        } else {
          warn('agy Hook ask_question', 'missing from PreToolUse matcher (run npm run install-hooks)');
        }
      }
    } catch (err) {
      fail('agy Hooks', `invalid JSON: ${err.message}`);
    }
  } else {
    warn('agy Hooks', `${hooksPath} does not exist (run npm run install-hooks)`);
  }

  // 5. LaunchAgent
  const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.kite.server.plist');
  if (fs.existsSync(plistPath)) {
    try {
      const uid = process.getuid();
      const out = execFileSync('/bin/launchctl', ['print', `gui/${uid}/com.kite.server`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const pidMatch = out.match(/pid = (\d+)/);
      if (pidMatch) ok('LaunchAgent (com.kite.server)', `running (PID ${pidMatch[1]})`);
      else warn('LaunchAgent (com.kite.server)', 'installed but not currently running');
    } catch {
      warn('LaunchAgent (com.kite.server)', 'plist exists but not loaded (run npm run install-service)');
    }
  } else {
    warn('LaunchAgent', 'not installed (run npm run install-service for auto-start)');
  }

  // 6. Local health check
  const localHealth = await checkHttp(`http://127.0.0.1:${port}/api/health`);
  if (localHealth.ok) ok('Local server', `http://127.0.0.1:${port}/api/health -> 200 OK`);
  else fail('Local server', `unreachable on 127.0.0.1:${port} (${localHealth.error || localHealth.status})`);

  // 7. Tailscale HTTPS & Identity
  const ts = getTailscaleInfo(true);
  if (ts.httpsUrl) {
    ok('Tailscale node', `${ts.httpsUrl} (login: ${ts.loginName || 'unknown'})`);
    const tsHealth = await checkHttp(`${ts.httpsUrl}/api/health`);
    if (tsHealth.ok) ok('Tailscale Serve HTTPS', `${ts.httpsUrl}/api/health -> 200 OK`);
    else warn('Tailscale Serve HTTPS', `failed (${tsHealth.error || tsHealth.status}); run "tailscale serve --bg ${port}"`);
  } else {
    warn('Tailscale', 'not connected or DNSName unavailable');
  }

  console.log(`\nSummary: ${failures} failed, ${warnings} warning(s).\n`);
  if (failures > 0) process.exit(1);
}

main();
