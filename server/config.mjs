import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import webpush from 'web-push';

export const KITE_DIR = path.join(os.homedir(), '.kite');
export const CONFIG_PATH = path.join(KITE_DIR, 'config.json');
export const STATE_PATH = path.join(KITE_DIR, 'state.json');
export const UPLOADS_DIR = path.join(KITE_DIR, 'uploads');

function ensureDirs() {
  fs.mkdirSync(KITE_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o700 });
}

export function loadConfig() {
  ensureDirs();
  let cfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch {
      cfg = {};
    }
  }

  let changed = false;
  if (!cfg.authToken) {
    cfg.authToken = crypto.randomBytes(24).toString('hex');
    changed = true;
  }
  if (!cfg.vapidKeys || !cfg.vapidKeys.publicKey || !cfg.vapidKeys.privateKey) {
    cfg.vapidKeys = webpush.generateVAPIDKeys();
    changed = true;
  }
  if (!cfg.port) {
    cfg.port = Number(process.env.KITE_PORT || 5656);
    changed = true;
  }
  if (!cfg.approvalMode) {
    // 'smart' (permission-based default) | 'always' | 'off'
    cfg.approvalMode = 'smart';
    changed = true;
  }
  if (!Array.isArray(cfg.subscriptions)) {
    cfg.subscriptions = [];
    changed = true;
  }
  if (!cfg.vapidSubject) {
    cfg.vapidSubject = 'mailto:kite@kite.app';
    changed = true;
  }

  if (changed) {
    saveConfig(cfg);
  }
  return cfg;
}

export function saveConfig(cfg) {
  ensureDirs();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}
