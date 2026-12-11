import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { WebSocketServer } from 'ws';
import qrcode from 'qrcode-terminal';

import { loadConfig, saveConfig, UPLOADS_DIR } from './config.mjs';
import { initPush, addSubscription, removeSubscription, sendPushNotification } from './push.mjs';
import {
  attachTmuxPty,
  capturePaneAsync,
  cleanupOrphanedViewerSessionsAsync,
  exitCopyModeAsync,
  extractLiveTurnStreamAsync,
  extractWindowTurnsAsync,
  fetchAgyModelsAsync,
  fetchAgyUsageAsync,
  getGitStatusAndDiffAsync,
  getPaneScrollInfoAsync,
  getTailscaleHttpsUrl,
  getTailscaleLogin,
  hasTmuxWindow,
  scrollTmuxWindowAsync,
  scrollTmuxWindowToLineAsync,
  sendLiteralText,
  sendSpecialKey,
} from './tmux.mjs';
import { KiteStore } from './store.mjs';
import { AcpManager } from './acp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(ROOT_DIR, 'web', 'dist');

const config = loadConfig();
initPush(config, getTailscaleHttpsUrl());
const store = new KiteStore(config);
const acpManager = new AcpManager();

// Per-session /ws/reader/:id subscribers for instant zero-polling ACP streaming
const readerSubscribers = new Map(); // sessionId -> Set<WebSocket>

function addReaderSubscriber(sessionId, ws) {
  let set = readerSubscribers.get(sessionId);
  if (!set) {
    set = new Set();
    readerSubscribers.set(sessionId, set);
  }
  set.add(ws);
}

function removeReaderSubscriber(sessionId, ws) {
  const set = readerSubscribers.get(sessionId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) readerSubscribers.delete(sessionId);
}

function pushReaderFrame(sessionId, frameObj) {
  const set = readerSubscribers.get(sessionId);
  if (!set || set.size === 0) return;
  const payload = JSON.stringify(frameObj);
  for (const ws of set) {
    if (ws.readyState === 1) {
      ws.send(payload);
    }
  }
}

const app = express();
app.use(express.json({ limit: '4mb' }));

// File upload handler (Moshi-style '+' upload)
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safe}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

// Track connected event WebSocket clients
const eventClients = new Set();

function broadcastEvent(type, payload) {
  const msg = JSON.stringify({ type, payload, ts: Date.now() });
  for (const ws of eventClients) {
    if (ws.readyState === 1) {
      ws.send(msg);
    }
  }
}

function getPublicSettings() {
  return {
    approvalMode: config.approvalMode,
    pushEnabled: config.subscriptions.length > 0,
    subscriptionCount: config.subscriptions.length,
  };
}

store.on('update', () => {
  broadcastEvent('state', {
    sessions: store.listSessions(),
    pendingApprovals: store.listPendingApprovals(),
    settings: getPublicSettings(),
  });
});

// Cached Antigravity model quota state (60s TTL, non-blocking refresh)
const USAGE_CACHE_TTL_MS = 60 * 1000;
let usageCache = null;
let usageInFlight = null;

async function getAgyUsage(forceRefresh = false) {
  if (!forceRefresh && usageCache && Date.now() - usageCache.fetchedAt < USAGE_CACHE_TTL_MS) {
    return usageCache;
  }
  if (!usageInFlight) {
    usageInFlight = fetchAgyUsageAsync()
      .then((data) => {
        usageCache = data;
        return data;
      })
      .finally(() => {
        usageInFlight = null;
      });
  }
  return usageInFlight;
}

// Warm up quota & models cache in the background on startup (non-fatal if offline)
getAgyUsage(true).catch(() => {});

const MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
let modelsCache = null;
let modelsInFlight = null;

async function getAgyModels(forceRefresh = false) {
  if (!forceRefresh && modelsCache && Date.now() - modelsCache.fetchedAt < MODELS_CACHE_TTL_MS) {
    return modelsCache;
  }
  if (!modelsInFlight) {
    modelsInFlight = fetchAgyModelsAsync()
      .then((data) => {
        modelsCache = data;
        return data;
      })
      .finally(() => {
        modelsInFlight = null;
      });
  }
  return modelsInFlight;
}
getAgyModels(true).catch(() => {});

// Sync tmux windows periodically and prune orphaned viewer sessions (async, non-blocking)
setInterval(() => store.syncWithTmuxAsync().catch(() => {}), 5000);
setInterval(() => cleanupOrphanedViewerSessionsAsync().catch(() => {}), 60000);

// Prune uploaded temp files older than 7 days so ~/.kite/uploads never grows unbounded
async function cleanupOldUploads(maxAgeMs = 7 * 24 * 60 * 60 * 1000) {
  try {
    const entries = await fs.promises.readdir(UPLOADS_DIR, { withFileTypes: true });
    const cutoff = Date.now() - maxAgeMs;
    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.isFile()) return;
        const full = path.join(UPLOADS_DIR, entry.name);
        try {
          const st = await fs.promises.stat(full);
          if (st.mtimeMs < cutoff) {
            await fs.promises.unlink(full);
          }
        } catch {
          // ignore
        }
      })
    );
  } catch {
    // ignore
  }
}
cleanupOldUploads().catch(() => {});
setInterval(() => cleanupOldUploads().catch(() => {}), 12 * 60 * 60 * 1000);

// Helper: check localhost for hook calls & Tailscale Serve proxy
function isLocalhost(req) {
  const ip = req.socket?.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

// Helper: trust requests proxied by local Tailscale Serve belonging to this Mac's own Tailscale account
function isTrustedTailscaleUser(req) {
  if (!isLocalhost(req)) return false;
  const headerLogin = req.headers['tailscale-user-login'];
  if (typeof headerLogin !== 'string' || !headerLogin.trim()) return false;
  const expectedLogin = getTailscaleLogin();
  if (!expectedLogin) return false;
  return headerLogin.trim().toLowerCase() === expectedLogin.trim().toLowerCase();
}

// Helper: extract auth token
function getTokenFromReq(req) {
  const headerToken = req.headers['x-kite-token'];
  if (typeof headerToken === 'string' && headerToken) return headerToken;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);
  if (req.query?.token && typeof req.query.token === 'string') return req.query.token;
  return '';
}

function isRequestAuthenticated(req) {
  if (getTokenFromReq(req) === config.authToken) return true;
  if (isTrustedTailscaleUser(req)) return true;
  return false;
}

function requireAuth(req, res, next) {
  if (!isRequestAuthenticated(req)) {
    return res.status(401).json({ error: 'Unauthorized: invalid Kite access token' });
  }
  next();
}

// Tool gating logic for agy PreToolUse hook
const MUTATING_TOOLS = new Set([
  'run_command',
  'write_file',
  'edit_file',
  'delete_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const RISKY_CMD_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f|--recursive|--force)/i,
  /\bgit\s+(push|reset\s+--hard|clean\s+-f|branch\s+-D)/i,
  /\bsudo\b/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\bcurl\b.*\|\s*(sh|bash|zsh)\b/i,
  /\b(shutdown|reboot|killall|pkill|mkfs|dd)\b/i,
  /\bdrop\s+(table|database)\b/i,
];

function summarizeToolCall(toolCall) {
  const name = toolCall?.name || 'unknown_tool';
  const args = toolCall?.args || {};
  if (name === 'run_command') {
    const cmd = args.CommandLine || args.command || '';
    const prefix = args.BypassSandbox ? '[Sandbox Bypass] ' : '';
    return `${prefix}${cmd.slice(0, 120) || 'run_command'}`;
  }
  if (args.Path || args.TargetFile || args.path) {
    const p = args.Path || args.TargetFile || args.path;
    return `${name}: ${path.basename(String(p))}`;
  }
  return name;
}

function buildPermissionRule(toolCall) {
  const name = toolCall?.name || 'tool';
  const args = toolCall?.args || {};
  if (name === 'run_command') {
    const cmd = String(args.CommandLine || args.command || '').trim();
    // Derive a clean command prefix matching agy's command(...) permissionOverrides convention
    const firstSegment = cmd.split(/&&|\|\||;|\|/)[0].trim();
    const tokens = firstSegment.split(/\s+/).filter(Boolean);
    const twoWordTools = new Set(['git', 'npm', 'pnpm', 'yarn', 'npx', 'docker', 'kubectl', 'cargo', 'brew', 'python3', 'node', 'tailscale']);
    const prefix =
      tokens.length >= 2 && twoWordTools.has(tokens[0]) && !tokens[1].startsWith('-')
        ? `${tokens[0]} ${tokens[1]}`
        : tokens[0] || 'run_command';
    return {
      ruleKey: `command(${prefix})`,
      ruleLabel: `command(${prefix})`,
      permissionOverride: `command(${prefix})`,
    };
  }
  return {
    ruleKey: `tool(${name})`,
    ruleLabel: name,
    permissionOverride: null,
  };
}

function shouldGateTool(toolCall, session) {
  const name = toolCall?.name || '';
  const args = toolCall?.args || {};

  if (config.approvalMode === 'off') return false;
  if (session?.skipPermissions) return false;

  const { ruleKey } = buildPermissionRule(toolCall);
  if (Array.isArray(session?.allowedRules)) {
    if (session.allowedRules.includes('*') || session.allowedRules.includes(ruleKey)) {
      return false;
    }
  }

  const isMutating = MUTATING_TOOLS.has(name) || name.startsWith('browser_');
  if (!isMutating) return false;

  if (config.approvalMode === 'always') {
    return true;
  }

  // Default permission-based mode ('smart'): gate sandbox bypasses & risky shell commands
  if (name === 'run_command') {
    if (args.BypassSandbox) return true;
    const cmd = String(args.CommandLine || args.command || '');
    return RISKY_CMD_PATTERNS.some((re) => re.test(cmd));
  }

  return false;
}

// ---------- Public health check & auth status ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, name: 'kite', version: '0.1.0' });
});

app.get('/api/auth/status', (req, res) => {
  const viaToken = getTokenFromReq(req) === config.authToken;
  const viaTailscale = isTrustedTailscaleUser(req);
  const tsUser =
    viaTailscale && typeof req.headers['tailscale-user-login'] === 'string'
      ? req.headers['tailscale-user-login']
      : null;
  res.json({
    authenticated: viaToken || viaTailscale,
    via: viaTailscale ? 'tailscale' : viaToken ? 'token' : 'none',
    tailscaleUser: tsUser,
  });
});

// ---------- Antigravity (agy) Lifecycle Hook Endpoint (localhost only) ----------
app.post('/api/hooks/event', async (req, res) => {
  if (!isLocalhost(req)) {
    return res.status(403).json({ error: 'Hooks are localhost-only' });
  }

  const payload = req.body || {};
  const eventName = payload.hookEventName || '';
  let session = store.findSessionByHookPayload(payload);
  if (!session) {
    await store.syncWithTmuxAsync();
    session = store.findSessionByHookPayload(payload);
  }

  if (session && (payload.conversationId || payload.transcriptPath)) {
    const hasExisting = Boolean(session.conversationId);
    const isMain = store.isMainConversationTranscript(payload.transcriptPath, payload.conversationId);
    const shouldBind =
      !hasExisting ||
      payload.conversationId === session.conversationId ||
      (eventName === 'SessionStart' && isMain) ||
      (eventName !== 'SessionStart' && isMain && Boolean(payload.lastUserInput));
    if (shouldBind) {
      const metaPatch = {};
      if (payload.conversationId && payload.conversationId !== session.conversationId) {
        metaPatch.conversationId = payload.conversationId;
      }
      if (payload.transcriptPath && payload.transcriptPath !== session.transcriptPath) {
        metaPatch.transcriptPath = payload.transcriptPath;
      }
      if (Object.keys(metaPatch).length > 0) {
        store.updateSession(session.id, metaPatch);
      }
    }
  }

  // 1. SessionStart
  if (eventName === 'SessionStart') {
    if (session) {
      const isMain = store.isMainConversationTranscript(payload.transcriptPath, payload.conversationId);
      if (!session.conversationId || (isMain && payload.conversationId === session.conversationId)) {
        store.updateSession(session.id, {
          status: 'idle',
          lastSummary: 'Antigravity ready',
        });
      }
    }
    return res.json({});
  }

  // 2. PreInvocation (agent started thinking / working)
  if (eventName === 'PreInvocation') {
    if (session) {
      const patch = { status: 'running' };
      if (payload.lastUserInput) {
        patch.lastSummary = String(payload.lastUserInput).slice(0, 120);
      }
      store.updateSession(session.id, patch);
    }
    return res.json({});
  }

  // 3. PreToolUse (approval gate + ask_question notification!)
  if (eventName === 'PreToolUse') {
    const toolCall = payload.toolCall || {};

    // Interactive user question (`ask_question`): push lock-screen alert immediately,
    // then allow immediately so agy renders the prompt in terminal without blocking.
    if (toolCall.name === 'ask_question') {
      if (session) {
        const questions = Array.isArray(toolCall.args?.questions) ? toolCall.args.questions : [];
        const firstQ = questions[0]?.question ? String(questions[0].question).slice(0, 100) : '需要你做出选择';
        store.updateSession(session.id, {
          status: 'idle',
          lastSummary: `等待选择: ${firstQ}`,
        });
        await sendPushNotification(config, {
          title: `Kite · 等待回答 (${session.title || 'agy'})`,
          body: firstQ,
          tag: `question-${session.id}`,
          url: `/?session=${session.id}`,
          sessionId: session.id,
          type: 'approval',
        });
      }
      return res.json({ decision: 'allow' });
    }
    if (!shouldGateTool(toolCall, session)) {
      if (session) {
        store.updateSession(session.id, {
          status: 'running',
          lastSummary: summarizeToolCall(toolCall),
        });
      }
      return res.json({ decision: 'allow' });
    }

    // If not bound to any Kite/tmux session (e.g. standalone Mac IDE/CLI outside tmux),
    // hand back directly to its own terminal instead of mixing into Kite mobile approvals.
    if (!session) {
      return res.json({ decision: 'ask' });
    }

    const summary = summarizeToolCall(toolCall);
    const { ruleKey, ruleLabel, permissionOverride } = buildPermissionRule(toolCall);
    const { approval, promise } = store.createPendingApproval({
      sessionId: session?.id || null,
      conversationId: payload.conversationId || null,
      toolName: toolCall.name || 'tool',
      args: toolCall.args || {},
      summary,
      ruleKey,
      ruleLabel,
      permissionOverride,
      timeoutMs: 260000,
    });

    // Fire iOS Web Push immediately
    await sendPushNotification(config, {
      title: `Kite · 等待审批 (${session?.title || path.basename(payload.cwd || 'agy')})`,
      body: summary,
      tag: `approval-${approval.id}`,
      url: session ? `/?session=${session.id}&approval=${approval.id}` : `/?approval=${approval.id}`,
      sessionId: session?.id || null,
      approvalId: approval.id,
      type: 'approval',
    });

    // Long-poll until user taps Allow / Deny on mobile (or timeout)
    const result = await promise;
    const hookOut = { decision: result.decision || 'ask' };
    if (result.reason) hookOut.reason = result.reason;
    if (Array.isArray(result.permissionOverrides) && result.permissionOverrides.length > 0) {
      hookOut.permissionOverrides = result.permissionOverrides;
    }
    return res.json(hookOut);
  }

  // 4. PostToolUse
  if (eventName === 'PostToolUse') {
    if (session && session.status !== 'waiting_approval') {
      store.updateSession(session.id, {
        status: 'running',
        lastSummary: payload.error
          ? `工具报错: ${String(payload.error).slice(0, 80)}`
          : `完成: ${summarizeToolCall(payload.toolCall)}`,
      });
    }
    return res.json({});
  }

  // 5. Stop (turn completed -> auto-dispatch next queued message or push notification!)
  if (eventName === 'Stop') {
    const reason = payload.terminationReason || 'NO_TOOL_CALL';
    const isError = reason === 'ERROR' || Boolean(payload.error);
    const hasQueued =
      Boolean(session) &&
      Array.isArray(session.queuedMessages) &&
      session.queuedMessages.length > 0;

    // Auto-dispatch next queued message if turn succeeded cleanly
    if (!isError && hasQueued && hasTmuxWindow(session.tmuxWindowId)) {
      const nextMsg = store.shiftQueuedMessage(session.id);
      if (nextMsg) {
        store.updateSession(session.id, {
          status: 'running',
          pendingApproval: null,
          lastSummary: nextMsg.text.slice(0, 120),
        });
        const targetWindow = session.tmuxWindowId;
        const targetSessionId = session.id;
        setTimeout(() => {
          try {
            if (hasTmuxWindow(targetWindow)) {
              sendLiteralText(targetWindow, nextMsg.text, true);
            }
          } catch (err) {
            console.error('[queue] Failed to auto-dispatch queued message:', err?.message || err);
            store.updateSession(targetSessionId, { status: 'idle' });
          }
        }, 550);
        return res.json({});
      }
    }

    const statusText = isError
      ? `执行出错${hasQueued ? '（队列已暂停）' : ''}: ${payload.error || reason}`
      : payload.lastUserInput
        ? `已完成: ${String(payload.lastUserInput).slice(0, 80)}`
        : '本轮任务已完成';

    if (session) {
      store.updateSession(session.id, {
        status: 'idle',
        pendingApproval: null,
        lastSummary: statusText,
      });
    }

    // Notify phone when a Kite-managed session finishes (and queue is drained or errored)
    if (session) {
      await sendPushNotification(config, {
        title: isError
          ? `Kite · 任务出错 (${session?.title || 'agy'})`
          : `Kite · 任务完成 (${session?.title || 'agy'})`,
        body: statusText,
        tag: `stop-${session?.id || payload.conversationId || 'agy'}-${Date.now()}`,
        url: session ? `/?session=${session.id}` : '/',
        sessionId: session?.id || null,
        type: isError ? 'error' : 'done',
      });
    }

    return res.json({});
  }

  return res.json({});
});

// ---------- ACP Native Streaming Engine Event Wiring ----------
function selectAcpPermissionOption(options = [], decision = 'allow', scope = 'once') {
  const list = Array.isArray(options) ? options : [];
  if (decision === 'allow') {
    if (scope === 'rule' || scope === 'session') {
      const always = list.find((o) => String(o.kind || '').includes('allow_always'));
      if (always?.optionId) return { outcome: 'selected', optionId: always.optionId };
    }
    const once =
      list.find((o) => String(o.kind || '').includes('allow_once')) ||
      list.find((o) => String(o.kind || '').includes('allow')) ||
      list.find((o) => String(o.optionId || '').toLowerCase().includes('allow'));
    if (once?.optionId) return { outcome: 'selected', optionId: once.optionId };
    if (list[0]?.optionId) return { outcome: 'selected', optionId: list[0].optionId };
    return { outcome: 'cancelled' };
  }
  const reject =
    list.find((o) => String(o.kind || '').includes('reject_once')) ||
    list.find((o) => String(o.kind || '').includes('reject')) ||
    list.find((o) => String(o.optionId || '').toLowerCase().includes('deny'));
  if (reject?.optionId) return { outcome: 'selected', optionId: reject.optionId };
  return { outcome: 'cancelled' };
}

acpManager.on('stream', (snap) => {
  pushReaderFrame(snap.kiteSessionId, {
    type: 'live_delta',
    liveText: snap.liveText,
    liveThought: snap.liveThought,
    liveStep: snap.liveStep,
    toolCalls: snap.toolCalls,
    steps: snap.steps || [],
    timeline: snap.timeline || [],
    usage: snap.usage,
    ts: snap.ts,
  });
});

acpManager.on('meta_update', (evt) => {
  const session = store.getSession(evt.kiteSessionId);
  if (!session) return;
  const patch = {};
  if (typeof evt.model === 'string' && evt.model && evt.model !== session.model) patch.model = evt.model;
  if (typeof evt.mode === 'string' && evt.mode && evt.mode !== session.mode) patch.mode = evt.mode;
  if (typeof evt.usageUsed === 'number') patch.usageUsed = evt.usageUsed;
  if (typeof evt.usageSize === 'number') patch.usageSize = evt.usageSize;
  if (typeof evt.title === 'string' && evt.title.trim()) patch.autoTitle = evt.title.trim();
  if (Object.keys(patch).length > 0) {
    store.updateSession(session.id, patch);
  }
});

acpManager.on('permission_request', async ({ kiteSessionId, acpSessionId, toolCall, options, respond }) => {
  const session = store.getSession(kiteSessionId);
  const normalizedTool = {
    name: toolCall?.name || toolCall?.kind || 'tool',
    args: toolCall?.args || toolCall?.rawInput || {},
  };

  if (!shouldGateTool(normalizedTool, session)) {
    respond(selectAcpPermissionOption(options, 'allow', 'once'));
    return;
  }

  const summary = summarizeToolCall(normalizedTool);
  const rule = buildPermissionRule(normalizedTool);

  const { approval, promise } = store.createPendingApproval({
    sessionId: session?.id || null,
    toolName: normalizedTool.name,
    args: normalizedTool.args,
    summary,
    ruleKey: rule.ruleKey,
    ruleLabel: rule.ruleLabel,
    permissionOverride: rule.permissionOverride,
    conversationId: acpSessionId || session?.conversationId || null,
    timeoutMs: 270000,
  });

  await sendPushNotification(config, {
    title: `Kite · 需要审批 (${session?.title || 'Antigravity'})`,
    body: summary,
    tag: `approval-${approval.id}`,
    url: session ? `/?session=${session.id}&approval=${approval.id}` : `/?approval=${approval.id}`,
    sessionId: session?.id || null,
    approvalId: approval.id,
    type: 'approval',
  });

  const resolution = await promise;
  if (resolution.decision === 'allow') {
    if (session && resolution.scope === 'session') {
      store.addAllowedRule(session.id, '*');
    } else if (session && resolution.scope === 'rule' && rule.ruleKey) {
      store.addAllowedRule(session.id, rule.ruleKey);
    }
    respond(selectAcpPermissionOption(options, 'allow', resolution.scope || 'once'));
  } else {
    respond(selectAcpPermissionOption(options, 'deny', 'once'));
  }
});

acpManager.on('question_request', async ({ kiteSessionId, question }) => {
  const session = store.getSession(kiteSessionId);
  if (!session || !question) return;
  const firstQ = question.questions?.[0]?.question
    ? String(question.questions[0].question).slice(0, 100)
    : '需要你做出选择';
  store.updateSession(session.id, {
    status: 'idle',
    pendingApproval: null,
    pendingQuestion: question,
    lastSummary: `等待回答: ${firstQ}`,
  });
  await sendPushNotification(config, {
    title: `Kite · 等待回答 (${session.title || 'agy'})`,
    body: firstQ,
    tag: `question-${session.id}-${Date.now()}`,
    url: `/?session=${session.id}`,
    sessionId: session.id,
    type: 'approval',
  });
});

acpManager.on('question_cleared', ({ kiteSessionId }) => {
  const session = store.getSession(kiteSessionId);
  if (!session || !session.pendingQuestion) return;
  store.updateSession(session.id, { pendingQuestion: null });
});

acpManager.on('turn_done', async (evt) => {
  const session = store.getSession(evt.kiteSessionId);
  if (!session) return;

  pushReaderFrame(session.id, {
    type: 'turn_done',
    stopReason: evt.stopReason,
    error: evt.error,
    ts: Date.now(),
  });

  const isError = Boolean(evt.error) || evt.stopReason === 'error';
  const wasCancelled = Boolean(evt.manualCancel) || evt.stopReason === 'cancelled';
  const activeQuestion = evt.pendingQuestion || session.pendingQuestion || null;

  // If the turn paused cleanly because ask_question is awaiting user selection,
  // keep pendingQuestion active, hold queued messages, and skip duplicate "task done" push.
  if (!isError && !wasCancelled && activeQuestion) {
    const firstQ = activeQuestion.questions?.[0]?.question
      ? String(activeQuestion.questions[0].question).slice(0, 100)
      : '需要你做出选择';
    store.updateSession(session.id, {
      status: 'idle',
      pendingApproval: null,
      pendingQuestion: activeQuestion,
      lastSummary: `等待回答: ${firstQ}`,
    });
    return;
  }

  const hasQueued = Array.isArray(session.queuedMessages) && session.queuedMessages.length > 0;

  // Auto-dispatch next queued message when turn completed cleanly without manual cancel/error
  if (!isError && !wasCancelled && hasQueued) {
    const nextMsg = store.shiftQueuedMessage(session.id);
    if (nextMsg) {
      store.updateSession(session.id, {
        status: 'running',
        pendingApproval: null,
        lastSummary: nextMsg.text.slice(0, 120),
      });
      setTimeout(() => {
        const latest = store.getSession(session.id);
        if (!latest) return;
        acpManager.sendPrompt(latest, nextMsg.text).catch((err) => {
          console.error('[acp-queue] Failed to dispatch queued message:', err?.message || err);
          store.updateSession(session.id, {
            status: 'idle',
            lastSummary: `队列发送失败: ${err?.message || err}`,
          });
        });
      }, 120);
      return;
    }
  }

  const statusText = isError
    ? `执行出错${hasQueued ? '（队列已暂停）' : ''}: ${evt.error || evt.stopReason}`
    : wasCancelled
      ? `已中断${hasQueued ? '（队列已暂停）' : ''}`
      : evt.promptText
        ? `已完成: ${String(evt.promptText).slice(0, 80)}`
        : '本轮任务已完成';

  store.updateSession(session.id, {
    status: 'idle',
    pendingApproval: null,
    lastSummary: statusText,
  });

  if (!wasCancelled) {
    await sendPushNotification(config, {
      title: isError
        ? `Kite · 任务出错 (${session.title || 'agy'})`
        : `Kite · 任务完成 (${session.title || 'agy'})`,
      body: statusText,
      tag: `stop-${session.id}-${Date.now()}`,
      url: `/?session=${session.id}`,
      sessionId: session.id,
      type: isError ? 'error' : 'done',
    });
  }
});

acpManager.on('worker_exit', ({ kiteSessionId, wasActive }) => {
  const session = store.getSession(kiteSessionId);
  if (!session) return;
  if (wasActive || session.status === 'running') {
    store.updateSession(session.id, {
      status: 'idle',
      pendingApproval: null,
      lastSummary: 'ACP 会话进程已退出，发送消息将自动恢复',
    });
    pushReaderFrame(session.id, { type: 'turn_done', stopReason: 'exited', ts: Date.now() });
  }
});

// ---------- Authenticated Mobile/Web API ----------
app.get('/api/bootstrap', requireAuth, async (_req, res) => {
  await store.syncWithTmuxAsync();
  // Trigger background refresh if cache is stale or empty
  if (!usageCache || Date.now() - usageCache.fetchedAt >= USAGE_CACHE_TTL_MS) {
    getAgyUsage(false).catch(() => {});
  }
  res.json({
    sessions: store.listSessions(),
    pendingApprovals: store.listPendingApprovals(),
    projects: store.listProjectDirectories(),
    homeDir: os.homedir(),
    vapidPublicKey: config.vapidKeys.publicKey,
    tailscaleUrl: getTailscaleHttpsUrl(),
    settings: getPublicSettings(),
    usage: usageCache,
    models: modelsCache,
  });
});

app.get('/api/models', requireAuth, async (req, res) => {
  const force = req.query?.refresh === '1' || req.query?.refresh === 'true';
  try {
    const models = await getAgyModels(force);
    res.json({ ok: true, models });
  } catch (err) {
    res.status(502).json({ error: err.message || '无法获取模型列表' });
  }
});

app.post('/api/sessions/:id/model', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
  if (!modelId || !/^[a-zA-Z0-9._-]{2,80}$/.test(modelId)) {
    return res.status(400).json({ error: 'Invalid model ID' });
  }
  try {
    if (session.backend === 'acp') {
      await acpManager.setModel(session, modelId);
      store.updateSession(session.id, { model: modelId });
      return res.json({ ok: true, model: modelId, session: store.getSession(session.id) });
    }
    if (!hasTmuxWindow(session.tmuxWindowId)) {
      return res.status(404).json({ error: 'Window not running' });
    }
    sendLiteralText(session.tmuxWindowId, `/model ${modelId}`, true);
    store.updateSession(session.id, { model: modelId });
    res.json({ ok: true, model: modelId, session: store.getSession(session.id) });
  } catch (err) {
    res.status(500).json({ error: err.message || '切换模型失败' });
  }
});

app.post('/api/sessions/:id/mode', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }
  if (session.backend !== 'acp') {
    return res.status(400).json({ error: '仅原生流式（ACP）会话支持在线切换执行模式' });
  }
  const modeId = typeof req.body?.modeId === 'string' ? req.body.modeId.trim() : '';
  if (!['default', 'accept-edits', 'auto', 'plan'].includes(modeId)) {
    return res.status(400).json({ error: 'Invalid mode ID' });
  }
  try {
    await acpManager.setMode(session, modeId);
    store.updateSession(session.id, { mode: modeId });
    res.json({ ok: true, mode: modeId, session: store.getSession(session.id) });
  } catch (err) {
    res.status(500).json({ error: err.message || '切换执行模式失败' });
  }
});

app.get('/api/usage', requireAuth, async (req, res) => {
  const force = req.query?.refresh === '1' || req.query?.refresh === 'true';
  try {
    const usage = await getAgyUsage(force);
    res.json({ ok: true, usage });
  } catch (err) {
    res.status(502).json({ error: err.message || '无法获取模型额度' });
  }
});

app.get('/api/conversations', requireAuth, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 40)));
  try {
    const conversations = await store.listSavedConversationsAsync(limit);
    res.json({ ok: true, conversations });
  } catch (err) {
    res.status(500).json({ error: err.message || '读取历史对话失败' });
  }
});

app.get('/api/sessions', requireAuth, async (_req, res) => {
  await store.syncWithTmuxAsync();
  res.json({ sessions: store.listSessions() });
});

app.post('/api/sessions', requireAuth, async (req, res) => {
  const {
    title,
    cwd,
    agentType = 'agy',
    customCommand,
    skipPermissions,
    resumeConversationId,
    backend,
  } = req.body || {};

  const useAcp = agentType === 'agy' && backend !== 'tmux';

  try {
    if (useAcp) {
      const resumeId =
        typeof resumeConversationId === 'string' &&
        /^[a-zA-Z0-9_-]{8,128}$/.test(resumeConversationId.trim())
          ? resumeConversationId.trim()
          : null;

      // Reuse existing ACP session if user resumes a conversation that's already open in Kite
      if (resumeId) {
        const existing = store.findAcpSessionByConversationId(resumeId);
        if (existing) {
          await acpManager.ensureWorker(existing).catch(() => {});
          return res.status(200).json({ session: store.getSession(existing.id) || existing });
        }
      }

      const resolvedCwd = cwd ? cwd.replace(/^~(?=$|\/)/, os.homedir()) : os.homedir();
      const finalCwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir();
      const kiteSessionId = `acp_${crypto.randomBytes(5).toString('hex')}`;

      const opened = await acpManager.openSession({
        kiteSessionId,
        cwd: finalCwd,
        skipPermissions: Boolean(skipPermissions),
        resumeConversationId: resumeId,
      });

      const session = store.createAcpSession({
        id: kiteSessionId,
        title,
        cwd: finalCwd,
        skipPermissions: Boolean(skipPermissions),
        acpSessionId: opened.acpSessionId,
        model: opened.meta?.model || null,
        mode: opened.meta?.mode || 'default',
        resumeConversationId: resumeId,
      });
      return res.status(201).json({ session });
    }

    const session = store.createSession({
      title,
      cwd,
      agentType,
      customCommand,
      skipPermissions: Boolean(skipPermissions),
      resumeConversationId: resumeConversationId || null,
    });
    res.status(201).json({ session });
  } catch (err) {
    res.status(500).json({ error: err.message || '创建会话失败' });
  }
});

// One-tap handoff: open an ACP conversation inside a live tmux terminal (`agy --resume <id>`)
app.post('/api/sessions/:id/handoff-terminal', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (session.backend !== 'acp') {
    return res.json({ session });
  }
  const convId = session.conversationId || session.acpSessionId;
  if (!convId) {
    return res.status(400).json({ error: '该会话尚未生成对话 ID，暂无法在终端恢复' });
  }
  try {
    // Gracefully release ACP worker before terminal attaches to the same conversation
    await acpManager.closeSession(session.id);
    const tmuxSession = store.createSession({
      title: session.title,
      cwd: session.cwd,
      agentType: 'agy',
      skipPermissions: Boolean(session.skipPermissions),
      resumeConversationId: convId,
    });
    res.status(201).json({ session: tmuxSession });
  } catch (err) {
    res.status(500).json({ error: err.message || '切入终端失败' });
  }
});

async function buildSessionTurnsAsync(session) {
  if (session.backend === 'acp') {
    const transcriptTurns = await store.readTranscriptTurnsAsync(session);
    const liveState = acpManager.getLiveState(session.id);
    return {
      turns: transcriptTurns,
      scrollInfo: { inCopyMode: false, scrollPosition: 0, historySize: 0, paneHeight: 24 },
      totalLines: 0,
      source: 'acp',
      liveState,
    };
  }

  const [tmuxData, transcriptTurns] = await Promise.all([
    extractWindowTurnsAsync(session.tmuxWindowId),
    store.readTranscriptTurnsAsync(session),
  ]);

  if (transcriptTurns.length > 0) {
    // Cross-match tmux scrollback lineIndex when still present in tmux history
    const merged = transcriptTurns.map((t) => {
      const needle = t.prompt.slice(0, 18);
      const match = needle
        ? tmuxData.turns.find(
            (tt) => tt.prompt.includes(needle) || needle.includes(tt.prompt.slice(0, 14))
          )
        : null;
      return {
        ...t,
        lineIndex: match ? match.lineIndex : null,
      };
    });
    return {
      turns: merged,
      scrollInfo: tmuxData.scrollInfo,
      totalLines: tmuxData.totalLines,
      source: 'transcript',
    };
  }

  return {
    ...tmuxData,
    source: 'tmux',
  };
}

app.get('/api/sessions/:id/turns', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }
  if (session.backend !== 'acp' && !hasTmuxWindow(session.tmuxWindowId)) {
    return res.status(404).json({ error: 'Window not running' });
  }
  const data = await buildSessionTurnsAsync(session);
  res.json(data);
});

app.get('/api/sessions/:id/git', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  try {
    const git = await getGitStatusAndDiffAsync(session.cwd);
    res.json({ ok: true, ...git });
  } catch (err) {
    res.status(500).json({ error: err.message || '读取 Git 改动失败' });
  }
});

// Session-scoped artifact allowlist cache (sessionId -> Map<artifactId, artifactMeta>)
const artifactAllowlists = new Map();

async function getSessionArtifactListAsync(session) {
  const list = await store.discoverSessionArtifactsAsync(session);
  const map = new Map(list.map((a) => [a.id, a]));
  artifactAllowlists.set(session.id, map);
  return list;
}

async function getAllowlistedArtifactAsync(session, artifactId) {
  let map = artifactAllowlists.get(session.id);
  if (!map || !map.has(artifactId)) {
    await getSessionArtifactListAsync(session);
    map = artifactAllowlists.get(session.id);
  }
  return map?.get(artifactId) || null;
}

app.get('/api/sessions/:id/artifacts', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const rawList = await getSessionArtifactListAsync(session);
  const list = rawList.map(({ path: _absPath, ...pub }) => pub);
  res.json({ ok: true, artifacts: list });
});

app.get('/api/sessions/:id/artifacts/:artifactId/raw', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const item = await getAllowlistedArtifactAsync(session, req.params.artifactId);
  if (!item || !fs.existsSync(item.path)) {
    return res.status(404).json({ error: 'Artifact not found' });
  }
  if (req.query?.download === '1') {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(item.name)}`
    );
  } else {
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(item.name)}`
    );
  }
  res.setHeader('Cache-Control', 'private, max-age=30');
  res.sendFile(item.path);
});

app.get('/api/sessions/:id/artifacts/:artifactId/text', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const item = await getAllowlistedArtifactAsync(session, req.params.artifactId);
  if (!item || !fs.existsSync(item.path)) {
    return res.status(404).json({ error: 'Artifact not found' });
  }
  const MAX_BYTES = 512 * 1024;
  try {
    const stat = await fs.promises.stat(item.path);
    const truncated = stat.size > MAX_BYTES;
    const handle = await fs.promises.open(item.path, 'r');
    const buf = Buffer.alloc(Math.min(stat.size, MAX_BYTES));
    try {
      await handle.read(buf, 0, buf.length, 0);
    } finally {
      await handle.close();
    }
    res.json({
      ok: true,
      id: item.id,
      name: item.name,
      kind: item.kind,
      ext: item.ext,
      size: stat.size,
      truncated,
      content: buf.toString('utf8'),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/sessions/:id', requireAuth, (req, res) => {
  const updated = store.updateSession(req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Session not found' });
  res.json({ session: updated });
});

app.delete('/api/sessions/:id', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (session.backend === 'acp') {
    await acpManager.closeSession(session.id);
  }
  const ok = store.deleteSession(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Session not found' });
  res.json({ ok: true });
});

const LOCAL_TUI_SLASH_RE =
  /^\/(resume|model|new|clear|help|rename|config|settings|usage|artifacts|diff)\b/i;

app.post('/api/sessions/:id/input', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }
  const { text, key, pressEnter = true } = req.body || {};

  if (session.backend === 'acp') {
    try {
      if (key) {
        if (key === 'C-c' || key === 'Escape') {
          acpManager.cancelTurn(session.id);
          store.updateSession(session.id, {
            status: 'idle',
            pendingQuestion: null,
            lastSummary: '已中断',
          });
        }
        return res.json({ ok: true });
      }
      if (typeof text === 'string' && text.trim()) {
        const cleaned = text.trim();
        store.updateSession(session.id, {
          status: 'running',
          pendingQuestion: null,
          lastSummary: cleaned.slice(0, 120),
        });
        await acpManager.sendPrompt(session, cleaned);
        return res.json({ ok: true });
      }
      return res.json({ ok: true });
    } catch (err) {
      store.updateSession(session.id, { status: 'idle', lastSummary: `发送失败: ${err.message}` });
      return res.status(500).json({ error: err.message || '发送失败' });
    }
  }

  if (!hasTmuxWindow(session.tmuxWindowId)) {
    return res.status(404).json({ error: 'Window not running' });
  }
  try {
    if (key) {
      sendSpecialKey(session.tmuxWindowId, key);
      if (key === 'C-c') {
        store.updateSession(session.id, { status: 'idle', lastSummary: '已中断' });
      } else if (
        key === 'Escape' &&
        session.status === 'running' &&
        LOCAL_TUI_SLASH_RE.test(session.lastSummary || '')
      ) {
        store.updateSession(session.id, { status: 'idle', lastSummary: 'Antigravity ready' });
      }
    } else if (typeof text === 'string') {
      sendLiteralText(session.tmuxWindowId, text, Boolean(pressEnter));
      const trimmed = text.trim();
      if (trimmed && !LOCAL_TUI_SLASH_RE.test(trimmed)) {
        store.updateSession(session.id, {
          status: 'running',
          lastSummary: trimmed.slice(0, 120),
        });
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Per-session Follow-up Message Queue ----------
app.post('/api/sessions/:id/queue', requireAuth, (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session || (session.backend !== 'acp' && !hasTmuxWindow(session.tmuxWindowId))) {
    return res.status(404).json({ error: 'Window not running' });
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Empty queue message' });
  const item = store.enqueueMessage(session.id, text);
  if (!item) return res.status(400).json({ error: 'Failed to enqueue message' });
  res.status(201).json({ ok: true, item, queue: session.queuedMessages || [] });
});

app.delete('/api/sessions/:id/queue/:msgId', requireAuth, (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const removed = store.removeQueuedMessage(session.id, req.params.msgId);
  if (!removed) return res.status(404).json({ error: 'Queued message not found' });
  res.json({ ok: true, removed, queue: session.queuedMessages || [] });
});

app.post('/api/sessions/:id/queue/:msgId/send-now', requireAuth, async (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session || (session.backend !== 'acp' && !hasTmuxWindow(session.tmuxWindowId))) {
    return res.status(404).json({ error: 'Window not running' });
  }
  const item = store.removeQueuedMessage(session.id, req.params.msgId);
  if (!item) return res.status(404).json({ error: 'Queued message not found' });
  try {
    if (session.backend === 'acp') {
      if (session.status === 'running') {
        acpManager.cancelTurn(session.id);
        await new Promise((r) => setTimeout(r, 160));
      }
      store.updateSession(session.id, {
        status: 'running',
        pendingQuestion: null,
        lastSummary: item.text.slice(0, 120),
      });
      await acpManager.sendPrompt(session, item.text);
      return res.json({ ok: true, sent: item, queue: session.queuedMessages || [] });
    }
    sendLiteralText(session.tmuxWindowId, item.text, true);
    if (!LOCAL_TUI_SLASH_RE.test(item.text)) {
      store.updateSession(session.id, {
        status: 'running',
        pendingQuestion: null,
        lastSummary: item.text.slice(0, 120),
      });
    }
    res.json({ ok: true, sent: item, queue: session.queuedMessages || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/sessions/:id/queue', requireAuth, (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  store.clearQueuedMessages(session.id);
  res.json({ ok: true, queue: [] });
});

app.post('/api/sessions/:id/upload', requireAuth, upload.single('file'), (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({
    ok: true,
    path: req.file.path,
    filename: req.file.originalname,
    size: req.file.size,
  });
});

app.post('/api/approvals/:approvalId/resolve', requireAuth, (req, res) => {
  const { decision = 'allow', scope = 'once', reason = '' } = req.body || {};
  const validDecision = new Set(['allow', 'deny', 'ask']);
  const validScope = new Set(['once', 'rule', 'session']);
  const finalDecision = validDecision.has(decision) ? decision : 'ask';
  const finalScope = validScope.has(scope) ? scope : 'once';
  const result = store.resolveApproval(req.params.approvalId, {
    decision: finalDecision,
    scope: finalScope,
    reason,
  });
  if (!result) {
    return res.status(404).json({ error: 'Approval already resolved or expired' });
  }
  res.json({ ok: true, result });
});

// Trigger a test approval card + push so user can verify mobile flow anytime
app.post('/api/approvals/simulate', requireAuth, async (req, res) => {
  const { sessionId } = req.body || {};
  const target = sessionId ? store.getSession(sessionId) : store.listSessions()[0];
  const { approval } = store.createPendingApproval({
    sessionId: target?.id || null,
    toolName: 'run_command',
    args: { CommandLine: 'npm test && git status', BypassSandbox: true },
    summary: '[模拟测试] npm test && git status',
    ruleKey: 'command(npm test)',
    ruleLabel: 'command(npm test)',
    permissionOverride: 'command(npm test)',
    timeoutMs: 120000,
  });

  const pushResult = await sendPushNotification(config, {
    title: `Kite · 测试审批 (${target?.title || '演示'})`,
    body: 'run_command: npm test && git status',
    tag: `approval-${approval.id}`,
    url: target ? `/?session=${target.id}&approval=${approval.id}` : '/',
    sessionId: target?.id || null,
    approvalId: approval.id,
    type: 'approval',
  });

  res.json({ ok: true, approval, pushResult });
});

app.patch('/api/settings', requireAuth, (req, res) => {
  const { approvalMode } = req.body || {};
  if (['smart', 'always', 'off'].includes(approvalMode)) config.approvalMode = approvalMode;
  saveConfig(config);
  store.emit('update');
  res.json({
    ok: true,
    settings: getPublicSettings(),
  });
});

app.post('/api/push/subscribe', requireAuth, (req, res) => {
  const ok = addSubscription(config, req.body?.subscription);
  if (!ok) return res.status(400).json({ error: 'Invalid subscription object' });
  store.emit('update');
  res.json({ ok: true, subscriptionCount: config.subscriptions.length });
});

app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  if (req.body?.endpoint) removeSubscription(config, req.body.endpoint);
  store.emit('update');
  res.json({ ok: true, subscriptionCount: config.subscriptions.length });
});

app.post('/api/push/reset', requireAuth, (_req, res) => {
  config.subscriptions = [];
  saveConfig(config);
  store.emit('update');
  res.json({ ok: true, subscriptionCount: 0 });
});

app.post('/api/push/test', requireAuth, async (_req, res) => {
  const result = await sendPushNotification(config, {
    title: 'Kite · 推送连接成功',
    body: '你的 iPhone 已准备好接收 Antigravity 审批和任务完成通知。',
    tag: 'kite-test',
    url: '/',
    type: 'info',
  });
  res.json({ ok: true, ...result });
});

// ---------- Serve built PWA frontend ----------
if (fs.existsSync(WEB_DIST_DIR)) {
  app.use(
    express.static(WEB_DIST_DIR, {
      setHeaders(res, filePath) {
        const base = path.basename(filePath);
        if (base === 'index.html' || base === 'sw.js' || base === 'manifest.webmanifest') {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) return next();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.send('Kite server is running. Run "npm run build" to compile the PWA frontend.');
  });
}

// ---------- HTTP + WebSocket Server ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const token = url.searchParams.get('token') || '';
  const authed = token === config.authToken || isTrustedTailscaleUser(req);
  if (!authed) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  if (url.pathname === '/ws/events') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      eventClients.add(ws);
      ws.send(
        JSON.stringify({
          type: 'state',
          payload: {
            sessions: store.listSessions(),
            pendingApprovals: store.listPendingApprovals(),
            settings: getPublicSettings(),
          },
          ts: Date.now(),
        })
      );
      ws.on('close', () => eventClients.delete(ws));
    });
    return;
  }

  const readerMatch = url.pathname.match(/^\/ws\/reader\/([a-zA-Z0-9_-]+)$/);
  if (readerMatch) {
    const sessionId = readerMatch[1];
    let session = store.getSession(sessionId);
    if (!session) {
      store.syncWithTmux();
      session = store.getSession(sessionId);
    }
    if (!session || (session.backend !== 'acp' && !hasTmuxWindow(session.tmuxWindowId))) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      // ACP native sessions: zero-polling, instant event-driven stdout streaming!
      if (session.backend === 'acp') {
        addReaderSubscriber(sessionId, ws);
        const snap = acpManager.getLiveState(sessionId);
        if (
          snap &&
          (snap.turnActive ||
            snap.liveText ||
            snap.liveThought ||
            snap.toolCalls.length > 0 ||
            (snap.steps && snap.steps.length > 0) ||
            (snap.timeline && snap.timeline.length > 0))
        ) {
          ws.send(
            JSON.stringify({
              type: 'live_delta',
              liveText: snap.liveText,
              liveThought: snap.liveThought,
              liveStep: snap.liveStep,
              toolCalls: snap.toolCalls,
              steps: snap.steps || [],
              timeline: snap.timeline || [],
              usage: snap.usage,
              ts: snap.ts,
            })
          );
        }
        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString('utf8'));
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            }
          } catch {
            // ignore
          }
        });
        ws.on('close', () => {
          removeReaderSubscriber(sessionId, ws);
        });
        return;
      }

      // Legacy tmux sessions: 220ms capture-pane delta fallback
      let lastLiveText = '';
      let lastLiveStep = '';
      let inFlight = false;
      let expectedPrompt = url.searchParams.get('prompt') || '';

      const pollOnce = async () => {
        if (inFlight || ws.readyState !== 1) return;
        const liveSession = store.getSession(sessionId) || session;
        if (!liveSession || !hasTmuxWindow(liveSession.tmuxWindowId)) return;
        inFlight = true;
        try {
          const { liveText, liveStep } = await extractLiveTurnStreamAsync(
            liveSession.tmuxWindowId,
            expectedPrompt
          );
          if (ws.readyState !== 1) return;
          if (liveText !== lastLiveText || liveStep !== lastLiveStep) {
            lastLiveText = liveText;
            lastLiveStep = liveStep;
            ws.send(
              JSON.stringify({
                type: 'live_delta',
                liveText,
                liveStep,
                ts: Date.now(),
              })
            );
          }
        } catch {
          // ignore transient tmux errors
        } finally {
          inFlight = false;
        }
      };

      pollOnce();
      const timer = setInterval(pollOnce, 220);

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8'));
          if (msg.type === 'set_prompt' && typeof msg.prompt === 'string') {
            expectedPrompt = msg.prompt;
            lastLiveText = '';
            lastLiveStep = '';
            pollOnce();
          }
        } catch {
          // ignore
        }
      });

      ws.on('close', () => {
        clearInterval(timer);
      });
    });
    return;
  }

  const termMatch = url.pathname.match(/^\/ws\/terminal\/([a-zA-Z0-9_-]+)$/);
  if (termMatch) {
    const sessionId = termMatch[1];
    let session = store.getSession(sessionId);
    if (!session) {
      store.syncWithTmux();
      session = store.getSession(sessionId);
    }
    if (!session || !hasTmuxWindow(session.tmuxWindowId)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const cols = Number(url.searchParams.get('cols') || 90);
    const rows = Number(url.searchParams.get('rows') || 32);

    wss.handleUpgrade(req, socket, head, async (ws) => {
      let ptyProc = null;
      let pendingScrollDelta = 0;
      let scrollInFlight = false;
      let scrollQueue = Promise.resolve();
      let turnsInFlight = false;
      let lastTurnsSig = '';

      const flushCoalescedScroll = async () => {
        if (scrollInFlight || pendingScrollDelta === 0 || ws.readyState !== 1) return;
        scrollInFlight = true;
        try {
          while (pendingScrollDelta !== 0 && ws.readyState === 1) {
            const batch = pendingScrollDelta;
            pendingScrollDelta = 0;
            const scrollInfo = await scrollTmuxWindowAsync(session.tmuxWindowId, batch);
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'scroll_state', ...scrollInfo }));
            }
          }
        } catch {
          // ignore transient tmux errors
        } finally {
          scrollInFlight = false;
        }
      };
      try {
        // 1. Send instant colored scrollback snapshot for Mosh-like instant resume
        const snapshot = await capturePaneAsync(session.tmuxWindowId, 300);
        if (snapshot && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'snapshot', data: snapshot }));
        }

        // 2. Attach live PTY via isolated grouped viewer session (avoids stealing Mac screen)
        ptyProc = await attachTmuxPty(session.tmuxWindowId, cols, rows);
        ptyProc.onData((chunk) => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'output', data: chunk }));
          }
        });
        ptyProc.onExit(() => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'exit' }));
            ws.close();
          }
        });

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString('utf8'));
            if (msg.type === 'input' && typeof msg.data === 'string') {
              ptyProc.write(msg.data);
              if (msg.data === '\x03') {
                store.updateSession(sessionId, { status: 'idle', lastSummary: '已中断' });
              } else if (msg.data === '\x1b') {
                const live = store.getSession(sessionId);
                if (live && live.status === 'running' && LOCAL_TUI_SLASH_RE.test(live.lastSummary || '')) {
                  store.updateSession(sessionId, { status: 'idle', lastSummary: 'Antigravity ready' });
                }
              }
            } else if (msg.type === 'resize' && msg.cols && msg.rows) {
              ptyProc.resize(Number(msg.cols), Number(msg.rows));
            } else if (msg.type === 'scroll' && typeof msg.delta === 'number') {
              pendingScrollDelta += Math.trunc(msg.delta);
              flushCoalescedScroll();
            } else if (msg.type === 'scroll_to' && typeof msg.lineIndex === 'number') {
              pendingScrollDelta = 0;
              const lineIndex = msg.lineIndex;
              scrollQueue = scrollQueue
                .then(async () => {
                  if (ws.readyState !== 1) return;
                  const scrollInfo = await scrollTmuxWindowToLineAsync(session.tmuxWindowId, lineIndex);
                  if (ws.readyState === 1) {
                    ws.send(JSON.stringify({ type: 'scroll_state', ...scrollInfo }));
                  }
                })
                .catch(() => {});
            } else if (msg.type === 'scroll_bottom') {
              pendingScrollDelta = 0;
              scrollQueue = scrollQueue
                .then(async () => {
                  if (ws.readyState !== 1) return;
                  const scrollInfo = await exitCopyModeAsync(session.tmuxWindowId);
                  if (ws.readyState === 1) {
                    ws.send(JSON.stringify({ type: 'scroll_state', ...scrollInfo }));
                  }
                })
                .catch(() => {});
            } else if (msg.type === 'get_turns') {
              if (turnsInFlight) return;
              turnsInFlight = true;
              const forceSend = Boolean(msg.force);
              const liveSession = store.getSession(sessionId) || session;
              buildSessionTurnsAsync(liveSession)
                .then((data) => {
                  if (ws.readyState !== 1) return;
                  const lastTurn = data.turns[data.turns.length - 1];
                  const sig = [
                    data.source,
                    data.turns.length,
                    lastTurn?.id || '',
                    lastTurn?.answer?.length || 0,
                    lastTurn?.thought?.length || 0,
                    lastTurn?.timeline?.length || 0,
                    lastTurn?.lineIndex ?? 'n',
                    data.scrollInfo?.inCopyMode ? 1 : 0,
                    data.scrollInfo?.scrollPosition || 0,
                    data.scrollInfo?.historySize || 0,
                  ].join(':');
                  if (!forceSend && sig === lastTurnsSig) return;
                  lastTurnsSig = sig;
                  ws.send(JSON.stringify({ type: 'turns', ...data }));
                })
                .catch(() => {})
                .finally(() => {
                  turnsInFlight = false;
                });
            } else if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            }
          } catch {
            // ignore malformed ws frame
          }
        });

        ws.on('close', () => {
          if (ptyProc) ptyProc.kill();
        });
      } catch (err) {
        console.error('[ws/terminal] error:', err);
        if (ptyProc) ptyProc.kill();
        ws.close();
      }
    });
    return;
  }

  socket.destroy();
});

// Listen on loopback by default (Tailscale Serve proxies securely to 127.0.0.1)
const HOST = process.env.KITE_HOST || '127.0.0.1';
const PORT = Number(process.env.KITE_PORT || config.port || 5656);

server.listen(PORT, HOST, () => {
  const localUrl = `http://${HOST}:${PORT}/?token=${config.authToken}`;
  const tsBase = getTailscaleHttpsUrl();
  const tsUrl = tsBase ? `${tsBase}/?token=${config.authToken}` : null;

  console.log('\n╔══════════════════════════════════════════════════════╗');
  console.log('║  🪁 Kite Mobile Agent Deck is flying!                ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log(`  Local URL     : ${localUrl}`);
  if (tsUrl) {
    console.log(`  Tailscale URL : ${tsUrl}`);
    console.log(`  Expose cmd    : tailscale serve --bg ${PORT}`);
  } else {
    console.log(`  Tailscale     : Run "tailscale serve --bg ${PORT}" for iPhone HTTPS + Push`);
  }
  console.log(`  Config file   : ~/.kite/config.json`);
  console.log(`  Approval mode : ${config.approvalMode}\n`);

  const qrTarget = tsUrl || localUrl;
  if (process.env.KITE_NO_QR !== '1') {
    console.log(`  Scan on iPhone (${tsUrl ? 'Tailscale HTTPS' : 'Local'}):`);
    qrcode.generate(qrTarget, { small: true });
  }
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[kite] Received ${signal}, closing ACP workers...`);
  try {
    await acpManager.closeAll();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500);
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
