#!/usr/bin/env node
/**
 * Installs or removes the macOS LaunchAgent (`com.kite.server`) so Kite
 * starts automatically on login and restarts automatically if it exits.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const LABEL = 'com.kite.server';
const LAUNCH_AGENTS_DIR = path.join(os.homedir(), 'Library', 'LaunchAgents');
const PLIST_PATH = path.join(LAUNCH_AGENTS_DIR, `${LABEL}.plist`);
const KITE_DIR = path.join(os.homedir(), '.kite');
const LOG_PATH = path.join(KITE_DIR, 'kite.log');
const UID = typeof process.getuid === 'function' ? process.getuid() : '';
const DOMAIN = `gui/${UID}`;

function resolveStableNodeBin() {
  for (const c of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    if (fs.existsSync(c)) return c;
  }
  return process.execPath;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function runLaunchctl(args) {
  try {
    execFileSync('/bin/launchctl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch {
    return false;
  }
}

const isUninstall = process.argv.includes('--uninstall');

if (isUninstall) {
  runLaunchctl(['bootout', DOMAIN, PLIST_PATH]);
  runLaunchctl(['unload', '-w', PLIST_PATH]);
  if (fs.existsSync(PLIST_PATH)) {
    fs.unlinkSync(PLIST_PATH);
    console.log(`Removed LaunchAgent: ${PLIST_PATH}`);
  } else {
    console.log(`LaunchAgent not installed (${PLIST_PATH})`);
  }
  process.exit(0);
}

fs.mkdirSync(LAUNCH_AGENTS_DIR, { recursive: true });
fs.mkdirSync(KITE_DIR, { recursive: true, mode: 0o700 });

const nodeBin = resolveStableNodeBin();
const entryScript = path.join(ROOT_DIR, 'server', 'index.mjs');
const envPath = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
].join(':');

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(entryScript)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(ROOT_DIR)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(envPath)}</string>
    <key>KITE_NO_QR</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(LOG_PATH)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(LOG_PATH)}</string>
</dict>
</plist>
`;

fs.writeFileSync(PLIST_PATH, plist, 'utf8');

// Stop any previously loaded instance or manually started server before bootstrapping
runLaunchctl(['bootout', DOMAIN, PLIST_PATH]);
try {
  execFileSync('pkill', ['-f', entryScript], { stdio: 'ignore' });
} catch {
  // none running
}

const booted = runLaunchctl(['bootstrap', DOMAIN, PLIST_PATH]);
if (!booted) {
  runLaunchctl(['load', '-w', PLIST_PATH]);
}
runLaunchctl(['kickstart', '-k', `${DOMAIN}/${LABEL}`]);

console.log(`Installed & started LaunchAgent: ${PLIST_PATH}`);
console.log(`  Node binary : ${nodeBin}`);
console.log(`  Log file    : ${LOG_PATH}`);
