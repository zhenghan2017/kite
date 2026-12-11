#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = path.join(__dirname, 'kite-hook.mjs');
const GEMINI_CONFIG_DIR = path.join(os.homedir(), '.gemini', 'config');
const HOOKS_JSON_PATH = path.join(GEMINI_CONFIG_DIR, 'hooks.json');
const HOOK_KEY = 'kite-mobile-bridge';

function resolveStableNodeBin() {
  const stableCandidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'];
  for (const candidate of stableCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

const NODE_BIN = resolveStableNodeBin();

const isUninstall = process.argv.includes('--uninstall');

fs.mkdirSync(GEMINI_CONFIG_DIR, { recursive: true });
fs.chmodSync(HOOK_SCRIPT, 0o755);

let existing = {};
if (fs.existsSync(HOOKS_JSON_PATH)) {
  try {
    existing = JSON.parse(fs.readFileSync(HOOKS_JSON_PATH, 'utf8'));
    // Backup once before modifying
    const backupPath = `${HOOKS_JSON_PATH}.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(HOOKS_JSON_PATH, backupPath);
    }
  } catch (err) {
    console.error(`Failed to parse existing ${HOOKS_JSON_PATH}:`, err.message);
    process.exit(1);
  }
}

if (isUninstall) {
  delete existing[HOOK_KEY];
  fs.writeFileSync(HOOKS_JSON_PATH, JSON.stringify(existing, null, 2) + '\n');
  console.log(`Removed "${HOOK_KEY}" from ${HOOKS_JSON_PATH}`);
  process.exit(0);
}

const cmd = `"${NODE_BIN}" "${HOOK_SCRIPT}"`;

existing[HOOK_KEY] = {
  enabled: true,
  SessionStart: [{ type: 'command', command: cmd, timeout: 10 }],
  PreInvocation: [{ type: 'command', command: cmd, timeout: 10 }],
  PreToolUse: [
    {
      matcher: 'run_command|write_file|edit_file|delete_file|replace_file_content|multi_replace_file_content|browser_.*|ask_question',
      hooks: [{ type: 'command', command: cmd, timeout: 280 }],
    },
  ],
  PostToolUse: [
    {
      matcher: 'run_command|write_file|edit_file|delete_file',
      hooks: [{ type: 'command', command: cmd, timeout: 10 }],
    },
  ],
  Stop: [{ type: 'command', command: cmd, timeout: 10 }],
};

fs.writeFileSync(HOOKS_JSON_PATH, JSON.stringify(existing, null, 2) + '\n');
console.log(`Installed Kite Antigravity hooks into ${HOOKS_JSON_PATH}`);
