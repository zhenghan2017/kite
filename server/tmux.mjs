import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const execFileAsync = promisify(execFile);

const EXTRA_PATHS = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

export const DEFAULT_TMUX_SESSION = process.env.KITE_TMUX_SESSION || 'agy';
export const VIEWER_SESSION_PREFIX = 'kite-view-';

export function buildEnv(extra = {}) {
  const existing = (process.env.PATH || '').split(':').filter(Boolean);
  const merged = [...new Set([...EXTRA_PATHS, ...existing])].join(':');
  return {
    ...process.env,
    PATH: merged,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: process.env.LANG || 'en_US.UTF-8',
    ...extra,
  };
}

function findBin(name) {
  for (const dir of EXTRA_PATHS) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
}

export const TMUX_BIN = findBin('tmux');
export const TAILSCALE_BIN = findBin('tailscale');
export const AGY_BIN = findBin('agy');

function runTmux(args, opts = {}) {
  return execFileSync(TMUX_BIN, args, {
    encoding: 'utf8',
    env: buildEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
}

async function runTmuxAsync(args, opts = {}) {
  const { stdout } = await execFileAsync(TMUX_BIN, args, {
    encoding: 'utf8',
    env: buildEnv(),
    maxBuffer: 8 * 1024 * 1024,
    timeout: 8000,
    ...opts,
  });
  return stdout;
}

export function windowIdToSessionId(windowId) {
  return `win-${String(windowId).replace(/^@/, '')}`;
}

export function sanitizeWindowName(name, fallback = 'agy') {
  const cleaned = String(name || '')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return cleaned || fallback;
}

const LIST_WINDOWS_FORMAT =
  '#{session_name}\t#{session_id}\t#{window_id}\t#{window_index}\t#{window_name}\t#{window_active}\t#{window_activity}\t#{session_created}\t#{pane_id}\t#{pane_current_path}\t#{pane_current_command}\t#{session_attached}\t#{session_grouped}';

function parseListWindowsOutput(out) {
  const byWindowId = new Map();
  for (const line of out.trim().split('\n')) {
    if (!line) continue;
    const [
      sessionName,
      sessionId,
      windowId,
      windowIndex,
      windowName,
      windowActive,
      windowActivity,
      sessionCreated,
      paneId,
      cwd,
      currentCommand,
      attached,
      grouped,
    ] = line.split('\t');

    if (!windowId || !sessionName) continue;
    if (sessionName.startsWith(VIEWER_SESSION_PREFIX)) continue;

    const entry = {
      sessionName,
      sessionId: sessionId || '',
      windowId,
      windowIndex: Number(windowIndex || 0),
      windowName: windowName || '',
      windowActive: windowActive === '1',
      activityAt: Number(windowActivity || 0) * 1000,
      createdAt: Number(sessionCreated || 0) * 1000,
      paneId: paneId || '',
      cwd: cwd || os.homedir(),
      currentCommand: currentCommand || '',
      attached: Number(attached || 0) > 0,
      grouped: grouped === '1',
    };

    const existing = byWindowId.get(windowId);
    if (!existing) {
      byWindowId.set(windowId, entry);
    } else if (
      entry.sessionName === DEFAULT_TMUX_SESSION &&
      existing.sessionName !== DEFAULT_TMUX_SESSION
    ) {
      byWindowId.set(windowId, entry);
    } else if (!entry.grouped && existing.grouped) {
      byWindowId.set(windowId, entry);
    }
  }

  return Array.from(byWindowId.values());
}

/**
 * Lists all windows across all tmux sessions on this machine,
 * excluding Kite's own temporary grouped viewer sessions (kite-view-*).
 * Deduplicates shared windows by window_id, preferring the primary / DEFAULT_TMUX_SESSION.
 */
export function listAllTmuxWindows() {
  try {
    const out = runTmux(['list-windows', '-a', '-F', LIST_WINDOWS_FORMAT]);
    return parseListWindowsOutput(out);
  } catch {
    return [];
  }
}

export async function listAllTmuxWindowsAsync() {
  try {
    const out = await runTmuxAsync(['list-windows', '-a', '-F', LIST_WINDOWS_FORMAT]);
    return parseListWindowsOutput(out);
  } catch {
    return [];
  }
}

export function hasTmuxSession(sessionName) {
  try {
    runTmux(['has-session', '-t', `=${sessionName}`]);
    return true;
  } catch {
    return false;
  }
}

export function hasTmuxWindow(windowId) {
  if (!windowId) return false;
  try {
    const out = runTmux(['display-message', '-p', '-t', windowId, '#{window_id}']);
    return out.trim() === windowId;
  } catch {
    return false;
  }
}

export function resolveWindowLocation(windowId) {
  if (!windowId) return null;
  const all = listAllTmuxWindows();
  return all.find((w) => w.windowId === windowId) || null;
}

export function getWindowIdForPane(paneId) {
  if (!paneId) return null;
  try {
    const out = runTmux(['display-message', '-p', '-t', paneId, '#{window_id}']);
    return out.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Creates a new window inside the unified `agy` tmux session (creating `agy` if absent).
 * Uses `-d` when adding to an existing session so Mac's active window is never stolen.
 */
export function createTmuxWindow({
  title,
  cwd,
  command,
  serverUrl,
  sessionName = DEFAULT_TMUX_SESSION,
}) {
  const safeCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const folderName = path.basename(safeCwd) || 'agy';
  const windowName = sanitizeWindowName(title, folderName);
  const shell = process.env.SHELL || '/bin/zsh';

  let out;
  const sessionExists = hasTmuxSession(sessionName);
  if (!sessionExists) {
    out = runTmux([
      'new-session',
      '-d',
      '-s',
      sessionName,
      '-n',
      windowName,
      '-c',
      safeCwd,
      '-x',
      '100',
      '-y',
      '36',
      '-P',
      '-F',
      '#{window_id}\t#{window_index}\t#{pane_id}',
      shell,
      '-l',
    ]);

    const sessionOptions = [
      ['set-option', '-t', `=${sessionName}`, 'mouse', 'on'],
      ['set-option', '-t', `=${sessionName}`, 'history-limit', '50000'],
      ['set-option', '-t', `=${sessionName}`, 'default-terminal', 'xterm-256color'],
    ];
    for (const args of sessionOptions) {
      try {
        runTmux(args);
      } catch {
        // non-fatal option
      }
    }
  } else {
    out = runTmux([
      'new-window',
      '-d',
      '-t',
      `=${sessionName}:`,
      '-n',
      windowName,
      '-c',
      safeCwd,
      '-P',
      '-F',
      '#{window_id}\t#{window_index}\t#{pane_id}',
      shell,
      '-l',
    ]);
  }

  const [windowId, windowIndexRaw, paneId] = out.trim().split('\t');
  const windowIndex = Number(windowIndexRaw || 0);
  const kiteSessionId = windowIdToSessionId(windowId);

  const windowOptions = [
    ['set-window-option', '-t', windowId, 'automatic-rename', 'off'],
    ['set-window-option', '-t', windowId, 'allow-rename', 'off'],
  ];
  for (const args of windowOptions) {
    try {
      runTmux(args);
    } catch {
      // non-fatal option
    }
  }

  // Export env vars into the active shell and optionally start the agent command
  const target = paneId || windowId;
  const exportCmd = `export KITE_SESSION_ID="${kiteSessionId}" KITE_SERVER_URL="${serverUrl}"; clear`;
  sendLiteralText(target, exportCmd, true);

  if (command && command.trim() && command.trim() !== 'shell') {
    setTimeout(() => {
      try {
        sendLiteralText(target, command.trim(), true);
      } catch {
        // window may already be closed
      }
    }, 350);
  }

  return {
    id: kiteSessionId,
    sessionName,
    windowId,
    windowIndex,
    windowName,
    paneId: paneId || '',
    cwd: safeCwd,
  };
}

export function renameTmuxWindow(windowId, title) {
  if (!windowId) return;
  const safeName = sanitizeWindowName(title);
  try {
    runTmux(['set-window-option', '-t', windowId, 'automatic-rename', 'off']);
  } catch {
    // non-fatal
  }
  try {
    runTmux(['rename-window', '-t', windowId, safeName]);
  } catch {
    // window may be gone
  }
}

export function killTmuxWindow(windowId) {
  if (!windowId) return;
  try {
    runTmux(['kill-window', '-t', windowId]);
  } catch {
    // already gone
  }
}

export function cleanupOrphanedViewerSessions() {
  try {
    const out = runTmux(['list-sessions', '-F', '#{session_name}\t#{session_attached}']);
    for (const line of out.trim().split('\n')) {
      if (!line) continue;
      const [name, attached] = line.split('\t');
      if (name && name.startsWith(VIEWER_SESSION_PREFIX) && Number(attached || 0) === 0) {
        try {
          runTmux(['kill-session', '-t', `=${name}`]);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // no tmux server running
  }
}

export async function cleanupOrphanedViewerSessionsAsync() {
  try {
    const out = await runTmuxAsync(['list-sessions', '-F', '#{session_name}\t#{session_attached}']);
    for (const line of out.trim().split('\n')) {
      if (!line) continue;
      const [name, attached] = line.split('\t');
      if (name && name.startsWith(VIEWER_SESSION_PREFIX) && Number(attached || 0) === 0) {
        try {
          await runTmuxAsync(['kill-session', '-t', `=${name}`]);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // no tmux server running
  }
}

export function capturePane(windowTarget, lines = 400) {
  try {
    return runTmux(['capture-pane', '-e', '-p', '-J', '-S', `-${lines}`, '-t', windowTarget]);
  } catch {
    return '';
  }
}

export async function capturePaneAsync(windowTarget, lines = 400) {
  try {
    return await runTmuxAsync(['capture-pane', '-e', '-p', '-J', '-S', `-${lines}`, '-t', windowTarget]);
  } catch {
    return '';
  }
}

/**
 * Extracts the live streaming assistant response and tool-step lines from the active turn
 * on a tmux pane (plain text, zero ANSI spinner noise). Used to power real-time streaming
 * in Reader mode without transmitting full PTY redraws over mobile networks.
 */
export async function extractLiveTurnStreamAsync(windowTarget, expectedPrompt = '') {
  let raw = '';
  try {
    raw = await runTmuxAsync(['capture-pane', '-p', '-J', '-S', '-140', '-t', windowTarget]);
  } catch {
    return { liveText: '', liveStep: '' };
  }

  const lines = raw.split('\n');
  const ruleRe = /^[\s─━═]{12,}$/;
  const promptRe = /^\s*[>❯›]\s*(.*)$/;
  const spinnerRe = /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s+(.+)$/;
  const footerRe =
    /^\s*(?:esc to cancel|ctrl\+|shift\+tab|\? for shortcuts|└\s*Tip:|(?:auto|plan|accept-edits|bypass)\s*·|Gemini\s+\d|Claude\s+)/i;
  const toolLineRe = /^(?:○|●|✓|✗|▸|↳)\s+(.+)$/;

  // 1. Strip bottom live input box & status chrome from the tail
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end -= 1;

  // Locate the live bottom input box (bounded by two horizontal rules near the tail, even on narrow screens)
  let bottomRules = [];
  for (let i = end; i >= Math.max(0, end - 14); i--) {
    if (ruleRe.test(lines[i].trim())) {
      bottomRules.push(i);
      if (bottomRules.length === 2) break;
    }
  }
  if (bottomRules.length === 2 && bottomRules[0] - bottomRules[1] <= 8) {
    end = bottomRules[1] - 1;
  } else {
    let strippedRules = 0;
    for (let pass = 0; pass < 12 && end >= 0; pass++) {
      const cur = lines[end].trim();
      if (!cur) {
        end -= 1;
        continue;
      }
      if (footerRe.test(cur)) {
        end -= 1;
        continue;
      }
      if (ruleRe.test(cur) && strippedRules < 2) {
        strippedRules += 1;
        end -= 1;
        continue;
      }
      if (strippedRules === 1 && promptRe.test(lines[end])) {
        end -= 1;
        continue;
      }
      break;
    }
  }

  // Strip trailing spinner / tip lines right above the input box
  let liveStep = '';
  while (end >= 0) {
    const cur = lines[end].trim();
    if (!cur) {
      end -= 1;
      continue;
    }
    const sm = cur.match(spinnerRe);
    if (sm) {
      if (!liveStep) liveStep = sm[1].trim();
      end -= 1;
      continue;
    }
    if (footerRe.test(cur)) {
      end -= 1;
      continue;
    }
    break;
  }

  if (end < 0) return { liveText: '', liveStep };

  // 2. Locate the start of the active (last) user turn above `end`
  const normalizedExpected = (expectedPrompt || '').replace(/\s+/g, '').trim();
  const needle = normalizedExpected.slice(0, 8);
  let turnStart = -1;
  let matchedExpected = false;

  for (let i = end; i >= 0; i--) {
    const m = lines[i].match(promptRe);
    if (!m) continue;
    const text = m[1].replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const prev = i > 0 ? lines[i - 1].trim() : '';
    const isHeader = i === 0 || prev === '' || ruleRe.test(prev);
    if (!isHeader) continue;

    // Collect full contiguous prompt block (including wrapped lines indented with `  `)
    const promptBlockParts = [text];
    let blockEnd = i;
    for (let j = i + 1; j <= end; j++) {
      const t = lines[j].trim();
      if (!t || toolLineRe.test(t) || ruleRe.test(t) || spinnerRe.test(t)) break;
      promptBlockParts.push(t);
      blockEnd = j;
    }
    const fullBlockCompact = promptBlockParts.join('').replace(/\s+/g, '');

    if (needle) {
      if (
        fullBlockCompact.includes(needle) ||
        normalizedExpected.includes(fullBlockCompact.slice(0, 8))
      ) {
        turnStart = blockEnd + 1;
        matchedExpected = true;
        break;
      }
    } else {
      turnStart = blockEnd + 1;
      matchedExpected = true;
      break;
    }
  }

  // If we expected a brand-new user prompt that hasn't echoed onto tmux yet, do NOT fall back to an older turn!
  if ((needle && !matchedExpected) || turnStart < 0 || turnStart > end) {
    return { liveText: '', liveStep };
  }

  // Skip leading blank lines right after the user prompt block
  let cursor = turnStart;
  while (cursor <= end && !lines[cursor].trim()) {
    cursor += 1;
  }

  // 3. Separate tool-call / checklist / wrapped tool-header lines from actual streaming assistant prose
  const checklistSubLineRe = /^\s*(?:[⎿└├│]|(?:[✓✗●○▸↳]\s+))/;
  const proseLines = [];
  let inToolBlock = false;
  for (let i = cursor; i <= end; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      inToolBlock = false;
      if (proseLines.length > 0) proseLines.push('');
      continue;
    }
    if (ruleRe.test(trimmed)) {
      inToolBlock = false;
      continue;
    }

    // Column-0 tool/thought indicators (e.g., `○ Thought for ...`, `▸ Thought for ...`, `● Running (...)`)
    const tm = rawLine.match(toolLineRe);
    if (tm) {
      inToolBlock = true;
      liveStep = tm[1].replace(/\s*\(ctrl\+o to expand\)\s*$/i, '').trim();
      continue;
    }
    if (spinnerRe.test(trimmed)) {
      inToolBlock = true;
      const sm = trimmed.match(spinnerRe);
      if (sm) liveStep = sm[1].trim();
      continue;
    }
    // Skip `agy` checklist / tool output sub-lines (`⎿  ✓ ...`, `   ● ...`, `   ○ ...`)
    if (checklistSubLineRe.test(rawLine)) {
      inToolBlock = true;
      continue;
    }
    // Skip wrapped continuation lines of a tool header (e.g. `to expand)` on narrow mobile widths)
    // until a blank line separates the tool block from the assistant prose paragraph
    if (inToolBlock) {
      continue;
    }

    // Strip agy's 2-space prose margin while preserving deeper indentation (e.g. code blocks)
    const unindented = rawLine.startsWith('  ') ? rawLine.slice(2) : rawLine;
    // Convert terminal bullet `• ` to Markdown `- ` so MarkdownView renders crisp lists
    const mdLine = unindented.replace(/^(\s*)•\s+/, '$1- ');
    proseLines.push(mdLine);
  }

  let liveText = proseLines.join('\n').trim();
  // Final safety guard: never echo a fragment of the user's own query as assistant prose
  if (liveText && normalizedExpected) {
    const compactLive = liveText.replace(/\s+/g, '');
    if (compactLive.length > 0 && normalizedExpected.includes(compactLive)) {
      liveText = '';
    }
  }
  return { liveText, liveStep };
}

export function capturePlainTail(windowTarget, lines = 30) {
  try {
    return runTmux(['capture-pane', '-p', '-J', '-S', `-${lines}`, '-t', windowTarget]);
  } catch {
    return '';
  }
}

export function sendLiteralText(windowTarget, text, pressEnter = true) {
  exitCopyMode(windowTarget);
  if (text) {
    const normalized = text.replace(/\r\n/g, '\n');
    // Multiline or long input uses tmux bracketed paste so TUI inputs (like agy)
    // treat newlines as part of a single message instead of splitting into multiple submits.
    if (normalized.includes('\n') || normalized.length > 240) {
      const bufName = `kite-${crypto.randomBytes(4).toString('hex')}`;
      try {
        execFileSync(TMUX_BIN, ['load-buffer', '-b', bufName, '-'], {
          input: normalized,
          encoding: 'utf8',
          env: buildEnv(),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        runTmux(['paste-buffer', '-p', '-d', '-b', bufName, '-t', windowTarget]);
      } catch {
        // Fallback to literal send-keys if buffer paste fails
        runTmux(['send-keys', '-t', windowTarget, '-l', '--', normalized]);
      }
    } else {
      runTmux(['send-keys', '-t', windowTarget, '-l', '--', normalized]);
    }
  }
  if (pressEnter) {
    runTmux(['send-keys', '-t', windowTarget, 'Enter']);
  }
}

export function sendSpecialKey(windowTarget, key) {
  if (key !== 'PPage' && key !== 'NPage') {
    exitCopyMode(windowTarget);
  }
  const allowed = new Set([
    'Enter',
    'Escape',
    'Tab',
    'BTab',
    'BSpace',
    'Up',
    'Down',
    'Left',
    'Right',
    'Home',
    'End',
    'PPage',
    'NPage',
    'C-c',
    'C-d',
    'C-z',
    'C-l',
    'C-a',
    'C-e',
    'C-u',
    'C-r',
    'C-w',
    'Space',
  ]);
  if (allowed.has(key)) {
    runTmux(['send-keys', '-t', windowTarget, key]);
  } else {
    runTmux(['send-keys', '-t', windowTarget, '-l', '--', key]);
  }
}

function parseScrollInfoLine(out) {
  const [inMode, scrollPos, historySize, paneHeight, windowActivity] = out.trim().split('\t');
  return {
    inCopyMode: inMode === '1',
    scrollPosition: Number(scrollPos || 0),
    historySize: Number(historySize || 0),
    paneHeight: Number(paneHeight || 24),
    windowActivity: Number(windowActivity || 0),
  };
}

const SCROLL_INFO_FORMAT =
  '#{pane_in_mode}\t#{scroll_position}\t#{history_size}\t#{pane_height}\t#{window_activity}';

export function getPaneScrollInfo(windowTarget) {
  try {
    const out = runTmux(['display-message', '-p', '-t', windowTarget, SCROLL_INFO_FORMAT]);
    return parseScrollInfoLine(out);
  } catch {
    return { inCopyMode: false, scrollPosition: 0, historySize: 0, paneHeight: 24, windowActivity: 0 };
  }
}

const paneScrollCache = new Map();

function rememberScrollInfo(windowTarget, info) {
  if (paneScrollCache.size > 64 && !paneScrollCache.has(windowTarget)) {
    const oldest = paneScrollCache.keys().next().value;
    if (oldest) paneScrollCache.delete(oldest);
  }
  paneScrollCache.set(windowTarget, { ...info, updatedAt: Date.now() });
  return info;
}

export async function getPaneScrollInfoAsync(windowTarget) {
  try {
    const out = await runTmuxAsync(['display-message', '-p', '-t', windowTarget, SCROLL_INFO_FORMAT]);
    return rememberScrollInfo(windowTarget, parseScrollInfoLine(out));
  } catch {
    return { inCopyMode: false, scrollPosition: 0, historySize: 0, paneHeight: 24, windowActivity: 0 };
  }
}

export function exitCopyMode(windowTarget) {
  try {
    const info = getPaneScrollInfo(windowTarget);
    if (info.inCopyMode) {
      runTmux(['send-keys', '-t', windowTarget, '-X', 'cancel']);
    }
  } catch {
    // ignore
  }
}

export async function exitCopyModeAsync(windowTarget) {
  try {
    const out = await runTmuxAsync([
      'if-shell',
      '-t',
      windowTarget,
      '-F',
      '#{pane_in_mode}',
      `send-keys -t ${windowTarget} -X cancel`,
      '',
      ';',
      'display-message',
      '-p',
      '-t',
      windowTarget,
      SCROLL_INFO_FORMAT,
    ]);
    return rememberScrollInfo(windowTarget, parseScrollInfoLine(out));
  } catch {
    try {
      const info = await getPaneScrollInfoAsync(windowTarget);
      if (info.inCopyMode) {
        await runTmuxAsync(['send-keys', '-t', windowTarget, '-X', 'cancel']);
        return await getPaneScrollInfoAsync(windowTarget);
      }
      return info;
    } catch {
      return { inCopyMode: false, scrollPosition: 0, historySize: 0, paneHeight: 24, windowActivity: 0 };
    }
  }
}

/**
 * Scrolls a tmux window up (deltaLines < 0 -> older history) or down (deltaLines > 0 -> newer).
 * Uses tmux copy-mode -e so scrolling back to bottom automatically returns to live terminal.
 */
export function scrollTmuxWindow(windowTarget, deltaLines) {
  const delta = Math.trunc(Number(deltaLines || 0));
  if (!delta) return getPaneScrollInfo(windowTarget);

  const info = getPaneScrollInfo(windowTarget);
  if (delta < 0) {
    if (info.historySize <= 0) return info;
    if (!info.inCopyMode) {
      try {
        runTmux(['copy-mode', '-e', '-t', windowTarget]);
      } catch {
        return info;
      }
    }
    const steps = Math.min(Math.abs(delta), Math.max(1, info.historySize));
    try {
      runTmux(['send-keys', '-t', windowTarget, '-X', '-N', String(steps), 'scroll-up']);
    } catch {
      // ignore
    }
  } else if (info.inCopyMode) {
    if (delta >= info.scrollPosition) {
      exitCopyMode(windowTarget);
    } else {
      try {
        runTmux(['send-keys', '-t', windowTarget, '-X', '-N', String(delta), 'scroll-down']);
      } catch {
        // ignore
      }
    }
  }

  return getPaneScrollInfo(windowTarget);
}

/**
 * Fast single-invocation tmux scroll: chains copy-mode + scroll + state query in ONE
 * `tmux` subprocess using `;` separators (cutting 3~4 sequential spawns down to 1).
 */
export async function scrollTmuxWindowAsync(windowTarget, deltaLines) {
  const delta = Math.trunc(Number(deltaLines || 0));
  if (!delta) return getPaneScrollInfoAsync(windowTarget);

  const cached = paneScrollCache.get(windowTarget);
  const freshCache = cached && Date.now() - cached.updatedAt < 4000 ? cached : null;

  if (delta < 0) {
    if (freshCache && freshCache.historySize <= 0) {
      return getPaneScrollInfoAsync(windowTarget);
    }
    const steps = Math.max(1, Math.min(Math.abs(delta), freshCache?.historySize || 5000));
    const args = [];
    if (!freshCache || !freshCache.inCopyMode) {
      args.push('copy-mode', '-e', '-t', windowTarget, ';');
    }
    args.push(
      'send-keys',
      '-t',
      windowTarget,
      '-X',
      '-N',
      String(steps),
      'scroll-up',
      ';',
      'display-message',
      '-p',
      '-t',
      windowTarget,
      SCROLL_INFO_FORMAT
    );
    try {
      const out = await runTmuxAsync(args);
      return rememberScrollInfo(windowTarget, parseScrollInfoLine(out));
    } catch {
      // Fallback: enter copy-mode explicitly and retry once
      try {
        const out = await runTmuxAsync([
          'copy-mode',
          '-e',
          '-t',
          windowTarget,
          ';',
          'send-keys',
          '-t',
          windowTarget,
          '-X',
          '-N',
          String(steps),
          'scroll-up',
          ';',
          'display-message',
          '-p',
          '-t',
          windowTarget,
          SCROLL_INFO_FORMAT,
        ]);
        return rememberScrollInfo(windowTarget, parseScrollInfoLine(out));
      } catch {
        return getPaneScrollInfoAsync(windowTarget);
      }
    }
  }

  // delta > 0 (scrolling down toward live bottom)
  if (freshCache && !freshCache.inCopyMode) {
    return freshCache;
  }

  if (freshCache && delta >= freshCache.scrollPosition) {
    return exitCopyModeAsync(windowTarget);
  }

  try {
    const out = await runTmuxAsync([
      'send-keys',
      '-t',
      windowTarget,
      '-X',
      '-N',
      String(delta),
      'scroll-down',
      ';',
      'display-message',
      '-p',
      '-t',
      windowTarget,
      SCROLL_INFO_FORMAT,
    ]);
    return rememberScrollInfo(windowTarget, parseScrollInfoLine(out));
  } catch {
    return getPaneScrollInfoAsync(windowTarget);
  }
}

/**
 * Scrolls tmux copy-mode directly to place `lineIndex` (0 = oldest line in full history)
 * near the top of the viewport.
 */
export function scrollTmuxWindowToLine(windowTarget, lineIndex) {
  const info = getPaneScrollInfo(windowTarget);
  const targetIdx = Math.max(0, Math.trunc(Number(lineIndex || 0)));
  // scrollPosition = historySize shows line 0 at top; scrollPosition = 0 shows live bottom
  const targetScrollPos = Math.max(0, Math.min(info.historySize, info.historySize - targetIdx + 1));

  if (targetScrollPos <= 0) {
    exitCopyMode(windowTarget);
    return getPaneScrollInfo(windowTarget);
  }

  try {
    if (!info.inCopyMode) {
      runTmux(['copy-mode', '-e', '-t', windowTarget]);
    }
    runTmux(['send-keys', '-t', windowTarget, '-X', 'history-bottom']);
    runTmux(['send-keys', '-t', windowTarget, '-X', '-N', String(targetScrollPos), 'scroll-up']);
  } catch {
    // ignore
  }
  return getPaneScrollInfo(windowTarget);
}

export async function scrollTmuxWindowToLineAsync(windowTarget, lineIndex) {
  const info = await getPaneScrollInfoAsync(windowTarget);
  const targetIdx = Math.max(0, Math.trunc(Number(lineIndex || 0)));
  const targetScrollPos = Math.max(0, Math.min(info.historySize, info.historySize - targetIdx + 1));

  if (targetScrollPos <= 0) {
    await exitCopyModeAsync(windowTarget);
    return getPaneScrollInfoAsync(windowTarget);
  }

  try {
    if (!info.inCopyMode) {
      await runTmuxAsync(['copy-mode', '-e', '-t', windowTarget]);
    }
    await runTmuxAsync(['send-keys', '-t', windowTarget, '-X', 'history-bottom']);
    await runTmuxAsync(['send-keys', '-t', windowTarget, '-X', '-N', String(targetScrollPos), 'scroll-up']);
  } catch {
    // ignore
  }
  return getPaneScrollInfoAsync(windowTarget);
}

function parseCapturedTurns(raw, scrollInfo, startOffset, totalLines) {
  const lines = raw.split('\n');
  const baseLineOffset = Math.max(0, scrollInfo.historySize - startOffset);
  // Ignore the live input box at the very bottom (~5 rows)
  const scanLimit = Math.max(0, lines.length - 5);
  const ruleRe = /^[\s─━═\-_]{10,}$/;
  const agentPromptRe = /^\s*[>❯›]\s+(.+)$/;
  const shellPromptRe = /^[^\s].{0,48}[$%❯]\s+(\S.+)$/;

  const turns = [];
  const pushTurn = (rowIdx, promptText) => {
    const cleanedPrompt = promptText.replace(/\s+/g, ' ').trim();
    if (!cleanedPrompt || cleanedPrompt === '? for shortcuts') return;
    // Skip duplicate back-to-back captures within 2 rows
    const absLine = baseLineOffset + rowIdx;
    if (turns.length > 0 && absLine - turns[turns.length - 1].lineIndex <= 2) return;

    // Extract first meaningful response line below the prompt
    let preview = '';
    for (let j = rowIdx + 1; j < Math.min(lines.length, rowIdx + 12); j++) {
      const candidate = lines[j].trim();
      if (!candidate || ruleRe.test(candidate) || agentPromptRe.test(lines[j])) continue;
      preview = candidate.slice(0, 64);
      break;
    }

    turns.push({
      id: `turn-${turns.length + 1}`,
      index: turns.length + 1,
      lineIndex: absLine,
      ratio: Math.min(1, Math.max(0, absLine / Math.max(1, totalLines - 1))),
      prompt: cleanedPrompt.slice(0, 48),
      preview,
    });
  };

  // Pass 1: Look for agy / claude / codex prompt turns (`> ...`, `❯ ...`, `› ...`)
  for (let i = 0; i < scanLimit; i++) {
    const m = lines[i].match(agentPromptRe);
    if (!m) continue;
    const prev1 = i > 0 ? lines[i - 1].trim() : '';
    const prev2 = i > 1 ? lines[i - 2].trim() : '';
    const looksLikeTurnHeader =
      i === 0 || prev1 === '' || ruleRe.test(prev1) || ruleRe.test(prev2);
    if (looksLikeTurnHeader) {
      pushTurn(i, m[1]);
    }
  }

  // Pass 2: Fallback for plain shell sessions if no agent prompts matched
  if (turns.length === 0) {
    for (let i = 0; i < scanLimit; i++) {
      const m = lines[i].match(shellPromptRe);
      if (m) pushTurn(i, m[1]);
    }
  }

  return turns;
}

const windowTurnsCache = new Map();

/**
 * Parses conversation turns / answers from the tmux scrollback buffer so the mobile UI
 * can render a Moshi-style right-side jump rail.
 * Note: omits `-J` intentionally so every line matches tmux's exact visual row index.
 */
export function extractWindowTurns(windowTarget, maxHistory = 2500) {
  const scrollInfo = getPaneScrollInfo(windowTarget);
  const startOffset = Math.min(scrollInfo.historySize, maxHistory);
  const totalLines = scrollInfo.historySize + scrollInfo.paneHeight;

  if (scrollInfo.historySize <= 0) {
    return { turns: [], scrollInfo, totalLines };
  }

  let raw = '';
  try {
    raw = runTmux(['capture-pane', '-p', '-S', `-${startOffset}`, '-t', windowTarget]);
  } catch {
    return { turns: [], scrollInfo, totalLines };
  }

  const turns = parseCapturedTurns(raw, scrollInfo, startOffset, totalLines);
  return { turns, scrollInfo, totalLines };
}

export async function extractWindowTurnsAsync(windowTarget, maxHistory = 2500) {
  const scrollInfo = await getPaneScrollInfoAsync(windowTarget);
  const totalLines = scrollInfo.historySize + scrollInfo.paneHeight;

  if (scrollInfo.historySize <= 0) {
    windowTurnsCache.delete(windowTarget);
    return { turns: [], scrollInfo, totalLines };
  }

  const cacheKey = `${scrollInfo.historySize}:${scrollInfo.paneHeight}:${scrollInfo.windowActivity}`;
  const cached = windowTurnsCache.get(windowTarget);
  if (cached && cached.key === cacheKey) {
    return { turns: cached.turns, scrollInfo, totalLines };
  }

  const startOffset = Math.min(scrollInfo.historySize, maxHistory);
  let raw = '';
  try {
    raw = await runTmuxAsync(['capture-pane', '-p', '-S', `-${startOffset}`, '-t', windowTarget]);
  } catch {
    return { turns: [], scrollInfo, totalLines };
  }

  const turns = parseCapturedTurns(raw, scrollInfo, startOffset, totalLines);
  if (windowTurnsCache.size > 32) {
    const oldestKey = windowTurnsCache.keys().next().value;
    if (oldestKey) windowTurnsCache.delete(oldestKey);
  }
  windowTurnsCache.set(windowTarget, { key: cacheKey, turns });
  return { turns, scrollInfo, totalLines };
}

let cachedNodePty = undefined;
async function getNodePty() {
  if (cachedNodePty !== undefined) return cachedNodePty;
  try {
    // Ensure macOS prebuilt spawn-helper has execute bit (fixes node-pty@1.0.0 posix_spawnp error)
    const helperDirs = [
      path.join(process.cwd(), 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'),
      path.join(process.cwd(), 'node_modules/node-pty/prebuilds/darwin-x64/spawn-helper'),
    ];
    for (const helper of helperDirs) {
      try {
        if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
      } catch {
        // ignore
      }
    }
    const mod = await import('node-pty');
    cachedNodePty = mod.default || mod;
  } catch (err) {
    console.warn('[pty] node-pty unavailable, falling back to python3 pty bridge:', err.message);
    cachedNodePty = null;
  }
  return cachedNodePty;
}

/**
 * Spawns an interactive PTY attached to a dedicated grouped viewer session
 * targeting the requested windowId, so mobile clients never steal focus or
 * switch windows on Mac's tmux session.
 */
export async function attachTmuxPty(windowId, cols = 90, rows = 32) {
  const loc = resolveWindowLocation(windowId);
  if (!loc) {
    throw new Error(`tmux window ${windowId} not found`);
  }

  const viewerName = `${VIEWER_SESSION_PREFIX}${crypto.randomBytes(4).toString('hex')}`;
  let viewerCleaned = false;
  const destroyViewer = () => {
    if (viewerCleaned) return;
    viewerCleaned = true;
    try {
      runTmux(['kill-session', '-t', `=${viewerName}`]);
    } catch {
      // already destroyed
    }
  };

  try {
    // 1. Create a detached grouped session sharing windows with loc.sessionName
    runTmux(['new-session', '-d', '-t', `=${loc.sessionName}`, '-s', viewerName]);

    // 2. Configure viewer-only options (does not alter Mac's session status bar)
    const viewerOpts = [
      ['set-option', '-t', `=${viewerName}`, 'status', 'off'],
      ['set-option', '-t', `=${viewerName}`, 'window-size', 'latest'],
      ['set-option', '-t', `=${viewerName}`, 'mouse', 'on'],
      ['select-window', '-t', `=${viewerName}:${loc.windowIndex}`],
      ['set-hook', '-t', `=${viewerName}`, 'client-attached', 'set-option destroy-unattached on'],
    ];
    for (const args of viewerOpts) {
      try {
        runTmux(args);
      } catch {
        // non-fatal
      }
    }
  } catch (err) {
    destroyViewer();
    throw err;
  }

  const pty = await getNodePty();
  const env = buildEnv();

  if (pty && typeof pty.spawn === 'function') {
    try {
      const proc = pty.spawn(TMUX_BIN, ['attach-session', '-t', `=${viewerName}`], {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: os.homedir(),
        env,
      });
      return {
        onData: (cb) => proc.onData(cb),
        onExit: (cb) =>
          proc.onExit((info) => {
            destroyViewer();
            cb(info);
          }),
        write: (data) => proc.write(data),
        resize: (c, r) => {
          try {
            proc.resize(Math.max(20, c), Math.max(8, r));
          } catch {
            // ignore resize errors on closing pty
          }
        },
        kill: () => {
          try {
            proc.kill();
          } catch {
            // ignore
          }
          destroyViewer();
        },
      };
    } catch (err) {
      console.warn('[pty] node-pty spawn failed, falling back to python3 pty bridge:', err.message);
      cachedNodePty = null;
    }
  }

  // Fallback: python3 PTY bridge
  const pyScript = `
import os, pty, select, sys, struct, fcntl, termios, signal

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])

def set_size(r, c):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))

set_size(int(os.environ.get("KITE_ROWS", "32")), int(os.environ.get("KITE_COLS", "90")))

try:
    while True:
        rlist, _, _ = select.select([fd, 0], [], [], 1.0)
        if fd in rlist:
            try:
                data = os.read(fd, 4096)
                if not data:
                    break
                os.write(1, data)
            except OSError:
                break
        if 0 in rlist:
            data = os.read(0, 4096)
            if not data:
                break
            os.write(fd, data)
finally:
    try:
        os.kill(pid, signal.SIGHUP)
    except Exception:
        pass
`;

  const child = spawn(
    'python3',
    ['-u', '-c', pyScript, TMUX_BIN, 'attach-session', '-t', `=${viewerName}`],
    {
      env: { ...env, KITE_COLS: String(cols), KITE_ROWS: String(rows) },
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );

  return {
    onData: (cb) => {
      child.stdout.on('data', (buf) => cb(buf.toString('utf8')));
      child.stderr.on('data', (buf) => cb(buf.toString('utf8')));
    },
    onExit: (cb) => {
      child.on('exit', (code) => {
        destroyViewer();
        cb({ exitCode: code ?? 0 });
      });
    },
    write: (data) => {
      if (!child.stdin.destroyed) child.stdin.write(data);
    },
    resize: (c, r) => {
      try {
        runTmux([
          'resize-window',
          '-t',
          windowId,
          '-x',
          String(Math.max(20, c)),
          '-y',
          String(Math.max(8, r)),
        ]);
      } catch {
        // ignore
      }
    },
    kill: () => {
      try {
        child.kill('SIGHUP');
      } catch {
        // ignore
      }
      destroyViewer();
    },
  };
}

let cachedTailscaleInfo = null;
let cachedTailscaleAt = 0;

export function getTailscaleInfo(force = false) {
  if (!force && cachedTailscaleInfo && Date.now() - cachedTailscaleAt < 60000) {
    return cachedTailscaleInfo;
  }
  try {
    const out = execFileSync(TAILSCALE_BIN, ['status', '--json'], {
      encoding: 'utf8',
      env: buildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(out);
    const dnsName = parsed?.Self?.DNSName;
    const httpsUrl = dnsName ? `https://${dnsName.replace(/\.$/, '')}` : null;
    const selfUid = parsed?.Self?.UserID != null ? String(parsed.Self.UserID) : '';
    const loginName = (selfUid && parsed?.User?.[selfUid]?.LoginName) || null;
    cachedTailscaleInfo = { httpsUrl, loginName };
    cachedTailscaleAt = Date.now();
    return cachedTailscaleInfo;
  } catch {
    return { httpsUrl: null, loginName: null };
  }
}

export function getTailscaleHttpsUrl() {
  return getTailscaleInfo().httpsUrl;
}

export function getTailscaleLogin() {
  return getTailscaleInfo().loginName;
}

/**
 * Fetches available models from `agy models` asynchronously and groups them into
 * Model Families + Reasoning Effort levels (Low / Medium / High / XHigh, etc.).
 */
export function fetchAgyModelsAsync(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_BIN, ['models'], {
      env: buildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error('获取模型列表超时'));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        return reject(new Error(stderr.trim() || `agy models exited with ${code}`));
      }

      // Strip carriage returns & ANSI sequences from spinner output
      const clean = stdout
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
        .replace(/\r/g, '\n');

      const rawModels = [];
      for (const line of clean.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.includes('Fetching available models')) continue;
        const m = trimmed.match(/^([a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
        if (!m) continue;
        const id = m[1].trim();
        const label = m[2].trim();
        const effortMatch = label.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
        const family = effortMatch ? effortMatch[1].trim() : label;
        const effort = effortMatch ? effortMatch[2].trim() : 'Default';
        rawModels.push({ id, label, family, effort });
      }

      const effortOrder = ['Low', 'Medium', 'High', 'XHigh', 'Max', 'Argon', 'Carbon', 'Neon', 'Default'];
      const familyMap = new Map();
      for (const item of rawModels) {
        if (!familyMap.has(item.family)) {
          familyMap.set(item.family, {
            family: item.family,
            options: [],
          });
        }
        familyMap.get(item.family).options.push({
          id: item.id,
          label: item.label,
          effort: item.effort,
        });
      }

      const families = Array.from(familyMap.values()).map((f) => ({
        ...f,
        options: f.options.sort((a, b) => {
          const ia = effortOrder.findIndex((e) => e.toLowerCase() === a.effort.toLowerCase());
          const ib = effortOrder.findIndex((e) => e.toLowerCase() === b.effort.toLowerCase());
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        }),
      }));

      // Read default configured model from ~/.gemini/antigravity-cli/settings.json if available
      let defaultModelLabel = null;
      try {
        const settingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
        if (fs.existsSync(settingsPath)) {
          const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
          if (typeof s.model === 'string') defaultModelLabel = s.model;
        }
      } catch {
        // ignore
      }

      resolve({
        models: rawModels,
        families,
        defaultModelLabel,
        fetchedAt: Date.now(),
      });
    });
  });
}

/**
 * Inspects git status & unified diff for a session working directory asynchronously.
 */
export async function getGitStatusAndDiffAsync(cwd) {
  const targetDir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const runGit = async (args) => {
    const { stdout } = await execFileAsync('git', args, {
      cwd: targetDir,
      encoding: 'utf8',
      env: buildEnv(),
      maxBuffer: 4 * 1024 * 1024,
      timeout: 5000,
    });
    return stdout;
  };

  let repoRoot = '';
  try {
    repoRoot = (await runGit(['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return { isRepo: false, branch: '', repoRoot: '', files: [], totalAdditions: 0, totalDeletions: 0 };
  }

  let branch = '';
  try {
    branch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  } catch {
    branch = 'HEAD';
  }

  let statusOut = '';
  try {
    statusOut = await runGit(['status', '--porcelain=v1', '-uall']);
  } catch {
    statusOut = '';
  }

  const fileEntries = [];
  for (const line of statusOut.split('\n')) {
    if (!line || line.length < 4) continue;
    const xy = line.slice(0, 2);
    let relPath = line.slice(3).trim();
    if (relPath.includes(' -> ')) {
      relPath = relPath.split(' -> ').pop().trim();
    }
    relPath = relPath.replace(/^"|"$/g, '');
    if (!relPath) continue;

    let status = 'M';
    if (xy === '??') status = '?';
    else if (xy.includes('A')) status = 'A';
    else if (xy.includes('D')) status = 'D';
    else if (xy.includes('R')) status = 'R';
    fileEntries.push({ path: relPath, status, staged: xy[0] !== ' ' && xy[0] !== '?' });
  }

  const MAX_DIFF_CHARS = 120000;
  const parseDiffByFile = (diffText) => {
    const map = new Map();
    if (!diffText) return map;
    const chunks = diffText.split(/^diff --git /m);
    for (const chunk of chunks) {
      if (!chunk.trim()) continue;
      const firstNl = chunk.indexOf('\n');
      const header = firstNl >= 0 ? chunk.slice(0, firstNl) : chunk;
      const m = header.match(/^a\/(.+?)\s+b\/(.+)$/);
      const filePath = m ? m[2] : '';
      if (!filePath) continue;
      const body = `diff --git ${chunk}`;
      const prev = map.get(filePath);
      map.set(filePath, prev ? `${prev}\n${body}` : body);
    }
    return map;
  };

  let unstagedDiff = '';
  let stagedDiff = '';
  try {
    unstagedDiff = await runGit(['diff', '--no-color']);
  } catch {
    unstagedDiff = '';
  }
  try {
    stagedDiff = await runGit(['diff', '--cached', '--no-color']);
  } catch {
    stagedDiff = '';
  }

  const diffMap = parseDiffByFile(stagedDiff);
  for (const [k, v] of parseDiffByFile(unstagedDiff).entries()) {
    diffMap.set(k, diffMap.has(k) ? `${diffMap.get(k)}\n${v}` : v);
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  const files = [];

  for (const item of fileEntries.slice(0, 60)) {
    let diff = diffMap.get(item.path) || '';
    if (!diff && item.status === '?') {
      const abs = path.join(repoRoot, item.path);
      try {
        const st = await fs.promises.stat(abs);
        if (st.isFile() && st.size <= 64 * 1024) {
          const content = await fs.promises.readFile(abs, 'utf8');
          if (!content.includes('\u0000')) {
            const lines = content.split('\n').slice(0, 200);
            diff = [
              `--- /dev/null`,
              `+++ b/${item.path}`,
              `@@ -0,0 +1,${lines.length} @@`,
              ...lines.map((l) => `+${l}`),
            ].join('\n');
          }
        }
      } catch {
        // ignore unreadable untracked file
      }
    }

    let additions = 0;
    let deletions = 0;
    for (const l of diff.split('\n')) {
      if (l.startsWith('+++') || l.startsWith('---')) continue;
      if (l.startsWith('+')) additions += 1;
      else if (l.startsWith('-')) deletions += 1;
    }
    totalAdditions += additions;
    totalDeletions += deletions;

    const truncated = diff.length > MAX_DIFF_CHARS;
    files.push({
      path: item.path,
      status: item.status,
      staged: item.staged,
      additions,
      deletions,
      truncated,
      diff: truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff,
    });
  }

  const home = os.homedir();
  const displayRoot = repoRoot.startsWith(home + '/') ? `~/${repoRoot.slice(home.length + 1)}` : repoRoot;

  return {
    isRepo: true,
    branch,
    repoRoot: displayRoot,
    files,
    totalAdditions,
    totalDeletions,
  };
}

/**
 * Queries Antigravity CLI account quota asynchronously (`agy usage --json`).
 */
export function fetchAgyUsageAsync(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_BIN, ['usage', '--json'], {
      env: buildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error('查询额度超时'));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        return reject(new Error(stderr.trim() || `agy usage exited with ${code}`));
      }
      try {
        // Extract JSON object cleanly in case spinner/log prefix ever leaks
        const trimmed = stdout.trim();
        const jsonStart = trimmed.indexOf('{');
        const parsed = JSON.parse(jsonStart >= 0 ? trimmed.slice(jsonStart) : trimmed);
        const data = parsed?.command?.data || {};
        const groups = Array.isArray(data.groups)
          ? data.groups.map((g) => ({
              name: g.name || '',
              description: g.description || '',
              buckets: Array.isArray(g.buckets)
                ? g.buckets.map((b) => ({
                    id: b.id || '',
                    name: b.name || '',
                    window: b.window || '',
                    description: b.description || '',
                    remainingFraction:
                      typeof b.remaining_fraction === 'number' ? b.remaining_fraction : 1,
                    remainingPercent: Math.round(
                      (typeof b.remaining_fraction === 'number' ? b.remaining_fraction : 1) * 100
                    ),
                    resetTime: b.reset_time || null,
                  }))
                : [],
            }))
          : [];
        resolve({
          description: data.description || '',
          groups,
          fetchedAt: Date.now(),
        });
      } catch (err) {
        reject(new Error(`解析额度数据失败: ${err.message}`));
      }
    });
  });
}
