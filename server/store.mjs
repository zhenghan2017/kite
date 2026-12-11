import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);
import { STATE_PATH } from './config.mjs';
import {
  DEFAULT_TMUX_SESSION,
  cleanupOrphanedViewerSessions,
  createTmuxWindow,
  getWindowIdForPane,
  hasTmuxWindow,
  killTmuxWindow,
  listAllTmuxWindows,
  listAllTmuxWindowsAsync,
  renameTmuxWindow,
  capturePlainTail,
  windowIdToSessionId,
} from './tmux.mjs';

function inferAgentType(command = '') {
  const c = String(command).toLowerCase();
  if (c.includes('agy') || c.includes('antigravity')) return 'agy';
  if (c.includes('claude')) return 'claude';
  if (c.includes('codex')) return 'codex';
  if (!c || ['zsh', 'bash', 'fish', 'sh', '-zsh', '-bash'].includes(c)) return 'shell';
  return 'custom';
}

export class KiteStore extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.sessions = new Map();
    this.pendingApprovals = new Map(); // approvalId -> { data, resolve, timer }
    this._syncInFlight = null;
    this.mainTranscriptCache = new Map();
    this.transcriptTurnsCache = new Map();
    this.transcriptPathsCache = new Map();
    this.artifactsCache = new Map();
    this.convMetaCache = new Map();
    this.loadState();
    cleanupOrphanedViewerSessions();
    this.syncWithTmux();
  }

  _setCacheBounded(map, key, value, maxSize = 48) {
    if (map.size >= maxSize && !map.has(key)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }

  _syncSessionPendingApproval(session) {
    if (!session) return;
    const queued = [];
    for (const entry of this.pendingApprovals.values()) {
      if (entry.data.sessionId === session.id) {
        queued.push(entry.data);
      }
    }
    session.pendingApproval = queued[0] || null;
    session.pendingApprovalCount = queued.length;
    if (queued.length > 0) {
      session.status = 'waiting_approval';
    }
  }

  _resolveAllForSession(sessionId, resolution) {
    const matchingIds = [];
    for (const [aid, entry] of this.pendingApprovals.entries()) {
      if (entry.data.sessionId === sessionId) {
        matchingIds.push(aid);
      }
    }
    for (const aid of matchingIds) {
      this.resolveApproval(aid, resolution);
    }
  }

  loadState() {
    if (!fs.existsSync(STATE_PATH)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      for (const s of raw.sessions || []) {
        const isAcp = s.backend === 'acp';
        if (!isAcp && !s.tmuxWindowId) continue;
        const staleLocalSlash =
          s.status === 'running' && /^\/(resume|model|new|clear|help|rename|config|settings)\b/i.test(s.lastSummary || '');
        this.sessions.set(s.id, {
          ...s,
          backend: isAcp ? 'acp' : 'tmux',
          acpSessionId: s.acpSessionId || (isAcp ? s.conversationId || null : null),
          mode: s.mode || 'default',
          usageUsed: Number(s.usageUsed || 0),
          usageSize: Number(s.usageSize || 0),
          status: isAcp ? 'idle' : staleLocalSlash ? 'idle' : s.status,
          skipPermissions: Boolean(s.skipPermissions),
          allowedRules: Array.isArray(s.allowedRules) ? s.allowedRules : [],
          queuedMessages: Array.isArray(s.queuedMessages) ? s.queuedMessages : [],
          pendingApproval: null,
        });
      }
    } catch {
      // ignore corrupted state
    }
  }

  saveState() {
    const serializable = Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      backend: s.backend || 'tmux',
      acpSessionId: s.acpSessionId || null,
      tmuxName: s.tmuxWindowId || '',
      tmuxSession: s.tmuxSession || (s.backend === 'acp' ? 'acp' : ''),
      tmuxWindowId: s.tmuxWindowId || '',
      tmuxWindowIndex: s.tmuxWindowIndex ?? 0,
      tmuxWindowName: s.tmuxWindowName || s.title,
      tmuxPaneId: s.tmuxPaneId || '',
      title: s.title,
      userRenamed: Boolean(s.userRenamed),
      cwd: s.cwd,
      agentType: s.agentType,
      command: s.command,
      currentCommand: s.currentCommand || '',
      skipPermissions: Boolean(s.skipPermissions),
      allowedRules: Array.isArray(s.allowedRules) ? s.allowedRules : [],
      queuedMessages: Array.isArray(s.queuedMessages) ? s.queuedMessages : [],
      model: s.model || null,
      mode: s.mode || 'default',
      usageUsed: Number(s.usageUsed || 0),
      usageSize: Number(s.usageSize || 0),
      status: s.status === 'waiting_approval' ? 'idle' : s.status,
      conversationId: s.conversationId || null,
      transcriptPath: s.transcriptPath || null,
      lastSummary: s.lastSummary || '',
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
    }));
    fs.writeFileSync(STATE_PATH, JSON.stringify({ sessions: serializable }, null, 2), { mode: 0o600 });
  }

  syncWithTmux() {
    const liveList = listAllTmuxWindows();
    this._applyLiveTmuxWindows(liveList);
  }

  async syncWithTmuxAsync() {
    if (this._syncInFlight) return this._syncInFlight;
    this._syncInFlight = listAllTmuxWindowsAsync()
      .then((liveList) => {
        this._applyLiveTmuxWindows(liveList);
      })
      .finally(() => {
        this._syncInFlight = null;
      });
    return this._syncInFlight;
  }

  _applyLiveTmuxWindows(liveList) {
    const liveMap = new Map(liveList.map((w) => [w.windowId, w]));
    let changed = false;

    // Remove closed tmux windows or update live metadata (never prune ACP-native sessions!)
    for (const [id, session] of this.sessions.entries()) {
      if (session.backend === 'acp') continue;
      const live = liveMap.get(session.tmuxWindowId);
      if (!live) {
        this._resolveAllForSession(id, {
          decision: 'ask',
          reason: 'tmux window closed.',
        });
        this.sessions.delete(id);
        this.artifactsCache.delete(id);
        changed = true;
      } else {
        if (live.sessionName !== session.tmuxSession) {
          session.tmuxSession = live.sessionName;
          changed = true;
        }
        if (live.windowIndex !== session.tmuxWindowIndex) {
          session.tmuxWindowIndex = live.windowIndex;
          changed = true;
        }
        if (live.paneId && live.paneId !== session.tmuxPaneId) {
          session.tmuxPaneId = live.paneId;
          changed = true;
        }
        if (live.windowName && live.windowName !== session.tmuxWindowName) {
          session.tmuxWindowName = live.windowName;
          session.title = live.windowName;
          changed = true;
        }
        if (live.currentCommand !== session.currentCommand) {
          session.currentCommand = live.currentCommand;
          changed = true;
        }
        if (live.activityAt > (session.lastActivityAt || 0)) {
          session.lastActivityAt = live.activityAt;
        }
        if (live.cwd && live.cwd !== session.cwd) {
          session.cwd = live.cwd;
          changed = true;
        }
        if (session.status === 'exited') {
          session.status = 'idle';
          changed = true;
        }
      }
    }

    // Adopt ALL live tmux windows across every session on this machine
    for (const live of liveList) {
      const id = windowIdToSessionId(live.windowId);
      if (!this.sessions.has(id)) {
        const agentType = inferAgentType(live.currentCommand);
        this.sessions.set(id, {
          id,
          backend: 'tmux',
          acpSessionId: null,
          tmuxName: live.windowId,
          tmuxSession: live.sessionName,
          tmuxWindowId: live.windowId,
          tmuxWindowIndex: live.windowIndex,
          tmuxWindowName: live.windowName,
          tmuxPaneId: live.paneId,
          title: live.windowName || path.basename(live.cwd) || live.windowId,
          cwd: live.cwd,
          agentType,
          command: live.currentCommand || 'shell',
          currentCommand: live.currentCommand || '',
          skipPermissions: false,
          allowedRules: [],
          queuedMessages: [],
          status: 'idle',
          conversationId: null,
          lastSummary: '',
          createdAt: live.createdAt || Date.now(),
          lastActivityAt: live.activityAt || Date.now(),
          pendingApproval: null,
        });
        changed = true;
      }
    }

    if (changed) {
      this.saveState();
      this.emit('update');
    }
  }

  listSessions() {
    const list = Array.from(this.sessions.values()).filter((s) => s.status !== 'exited');
    // Sort: waiting_approval first, then running, then ACP native & default tmux agy windows, then others
    const weight = { waiting_approval: 3, running: 2, idle: 1, exited: 0 };
    return list.sort((a, b) => {
      const dw = (weight[b.status] || 0) - (weight[a.status] || 0);
      if (dw !== 0) return dw;
      const aAcp = a.backend === 'acp';
      const bAcp = b.backend === 'acp';
      if (aAcp && !bAcp) return -1;
      if (bAcp && !aAcp) return 1;
      if (aAcp && bAcp) return (b.lastActivityAt || 0) - (a.lastActivityAt || 0);
      if (a.tmuxSession === DEFAULT_TMUX_SESSION && b.tmuxSession !== DEFAULT_TMUX_SESSION) return -1;
      if (b.tmuxSession === DEFAULT_TMUX_SESSION && a.tmuxSession !== DEFAULT_TMUX_SESSION) return 1;
      if (a.tmuxSession !== b.tmuxSession) return a.tmuxSession.localeCompare(b.tmuxSession);
      return (a.tmuxWindowIndex ?? 0) - (b.tmuxWindowIndex ?? 0);
    });
  }

  getSession(id) {
    return this.sessions.get(id) || null;
  }

  findSessionByHookPayload(payload) {
    if (payload.kiteSessionId && this.sessions.has(payload.kiteSessionId)) {
      return this.sessions.get(payload.kiteSessionId);
    }
    if (payload.tmuxPane) {
      const winId = getWindowIdForPane(payload.tmuxPane);
      if (winId) {
        const candidateId = windowIdToSessionId(winId);
        if (this.sessions.has(candidateId)) {
          return this.sessions.get(candidateId);
        }
      }
      for (const s of this.sessions.values()) {
        if (s.tmuxPaneId === payload.tmuxPane && s.status !== 'exited') {
          return s;
        }
      }
    }
    if (payload.conversationId) {
      for (const s of this.sessions.values()) {
        if (s.conversationId === payload.conversationId && s.status !== 'exited') {
          return s;
        }
      }
    }
    return null;
  }

  createSession({
    title,
    cwd,
    agentType = 'agy',
    customCommand = '',
    skipPermissions = false,
    resumeConversationId = null,
  }) {
    const resolvedCwd = cwd ? cwd.replace(/^~(?=$|\/)/, os.homedir()) : os.homedir();
    const finalCwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir();
    const skip = Boolean(skipPermissions);
    const resumeId =
      typeof resumeConversationId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(resumeConversationId.trim())
        ? resumeConversationId.trim()
        : null;

    let command = skip ? 'agy --dangerously-skip-permissions' : 'agy';
    if (agentType === 'agy' && resumeId) {
      command = skip
        ? `agy --resume ${resumeId} --dangerously-skip-permissions`
        : `agy --resume ${resumeId}`;
    } else if (agentType === 'shell') {
      command = 'shell';
    } else if (agentType === 'claude') {
      command = skip ? 'claude --dangerously-skip-permissions' : 'claude';
    } else if (agentType === 'codex') {
      command = 'codex';
    } else if (agentType === 'custom' && customCommand.trim()) {
      command = customCommand.trim();
    }

    const serverUrl = `http://127.0.0.1:${this.config.port}`;
    const created = createTmuxWindow({
      title,
      cwd: finalCwd,
      command,
      serverUrl,
      sessionName: DEFAULT_TMUX_SESSION,
    });

    const session = {
      id: created.id,
      backend: 'tmux',
      acpSessionId: null,
      tmuxName: created.windowId,
      tmuxSession: created.sessionName,
      tmuxWindowId: created.windowId,
      tmuxWindowIndex: created.windowIndex,
      tmuxWindowName: created.windowName,
      tmuxPaneId: created.paneId,
      title: created.windowName,
      cwd: created.cwd,
      agentType,
      command,
      currentCommand: command === 'shell' ? 'zsh' : command.split(/\s+/)[0],
      skipPermissions: skip && (agentType === 'agy' || agentType === 'claude'),
      allowedRules: [],
      queuedMessages: [],
      status: agentType === 'shell' ? 'idle' : 'running',
      conversationId: resumeId,
      lastSummary:
        agentType === 'agy'
          ? resumeId
            ? '正在恢复历史对话...'
            : skip
              ? 'Antigravity 已启动（跳过权限问询）'
              : 'Antigravity 已启动'
          : `${command} 已启动`,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      pendingApproval: null,
      pendingApprovalCount: 0,
    };

    this.sessions.set(session.id, session);
    this.saveState();
    this.emit('update');
    return session;
  }

  findAcpSessionByConversationId(conversationId) {
    if (!conversationId) return null;
    for (const s of this.sessions.values()) {
      if (s.backend === 'acp' && (s.conversationId === conversationId || s.acpSessionId === conversationId)) {
        return s;
      }
    }
    return null;
  }

  createAcpSession({
    id = null,
    title,
    cwd,
    skipPermissions = false,
    acpSessionId,
    model = null,
    mode = 'default',
    resumeConversationId = null,
  }) {
    const resolvedCwd = cwd ? cwd.replace(/^~(?=$|\/)/, os.homedir()) : os.homedir();
    const finalCwd = fs.existsSync(resolvedCwd) ? resolvedCwd : os.homedir();
    const cleanTitle = (title || '').trim();
    const fallbackTitle = path.basename(finalCwd) || 'Antigravity';
    const sessionId = id || `acp_${crypto.randomBytes(5).toString('hex')}`;

    const session = {
      id: sessionId,
      backend: 'acp',
      acpSessionId: acpSessionId || resumeConversationId || null,
      tmuxName: '',
      tmuxSession: 'acp',
      tmuxWindowId: '',
      tmuxWindowIndex: 0,
      tmuxWindowName: cleanTitle || fallbackTitle,
      tmuxPaneId: '',
      title: cleanTitle || fallbackTitle,
      userRenamed: Boolean(cleanTitle),
      cwd: finalCwd,
      agentType: 'agy',
      command: skipPermissions ? 'agy acp --dangerously-skip-permissions' : 'agy acp',
      currentCommand: 'agy acp',
      skipPermissions: Boolean(skipPermissions),
      allowedRules: [],
      queuedMessages: [],
      model: model || null,
      mode: mode || 'default',
      usageUsed: 0,
      usageSize: 0,
      status: 'idle',
      conversationId: acpSessionId || resumeConversationId || null,
      lastSummary: resumeConversationId
        ? '已恢复历史对话（原生流式）'
        : skipPermissions
          ? 'Antigravity 原生流式（免审批）'
          : 'Antigravity 原生流式就绪',
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      pendingApproval: null,
      pendingApprovalCount: 0,
    };

    this.sessions.set(session.id, session);
    this.saveState();
    this.emit('update');
    return session;
  }

  updateSession(id, patch) {
    const s = this.sessions.get(id);
    if (!s) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) {
      const nextTitle = patch.title.trim();
      s.title = nextTitle;
      s.tmuxWindowName = nextTitle;
      if (patch.userRenamed !== false) {
        s.userRenamed = true;
      }
      if (s.backend !== 'acp' && s.tmuxWindowId && hasTmuxWindow(s.tmuxWindowId)) {
        renameTmuxWindow(s.tmuxWindowId, nextTitle);
      }
    } else if (typeof patch.autoTitle === 'string' && patch.autoTitle.trim() && !s.userRenamed) {
      s.title = patch.autoTitle.trim();
      s.tmuxWindowName = s.title;
    }
    if (typeof patch.status === 'string') s.status = patch.status;
    if (typeof patch.lastSummary === 'string') s.lastSummary = patch.lastSummary;
    if (typeof patch.model === 'string') s.model = patch.model;
    if (typeof patch.mode === 'string') s.mode = patch.mode;
    if (typeof patch.usageUsed === 'number') s.usageUsed = patch.usageUsed;
    if (typeof patch.usageSize === 'number') s.usageSize = patch.usageSize;
    if (typeof patch.acpSessionId === 'string') s.acpSessionId = patch.acpSessionId;
    if (typeof patch.skipPermissions === 'boolean') s.skipPermissions = patch.skipPermissions;
    if (typeof patch.conversationId === 'string') {
      if (s.conversationId && s.conversationId !== patch.conversationId) {
        // Switching to a new conversation in the same window clears stale per-conversation allow rules & artifact cache
        s.allowedRules = [];
        this.artifactsCache.delete(s.id);
      }
      s.conversationId = patch.conversationId;
    }
    if (typeof patch.transcriptPath === 'string') s.transcriptPath = patch.transcriptPath;
    if (Array.isArray(patch.allowedRules)) s.allowedRules = patch.allowedRules;
    if (patch.pendingApproval !== undefined) s.pendingApproval = patch.pendingApproval;
    s.lastActivityAt = Date.now();
    this.saveState();
    this.emit('update');
    return s;
  }

  deleteSession(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    this._resolveAllForSession(id, {
      decision: 'deny',
      reason: 'Session window closed from Kite.',
    });
    if (s.backend !== 'acp' && s.tmuxWindowId && hasTmuxWindow(s.tmuxWindowId)) {
      killTmuxWindow(s.tmuxWindowId);
    }
    this.sessions.delete(id);
    this.artifactsCache.delete(id);
    this.saveState();
    this.emit('update');
    return true;
  }

  enqueueMessage(sessionId, text) {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    const cleaned = String(text || '').trim();
    if (!cleaned) return null;
    if (!Array.isArray(s.queuedMessages)) s.queuedMessages = [];
    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      text: cleaned,
      createdAt: Date.now(),
    };
    s.queuedMessages.push(item);
    this.saveState();
    this.emit('update');
    return item;
  }

  removeQueuedMessage(sessionId, messageId) {
    const s = this.sessions.get(sessionId);
    if (!s || !Array.isArray(s.queuedMessages)) return null;
    const idx = s.queuedMessages.findIndex((m) => m.id === messageId);
    if (idx < 0) return null;
    const [removed] = s.queuedMessages.splice(idx, 1);
    this.saveState();
    this.emit('update');
    return removed;
  }

  shiftQueuedMessage(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || !Array.isArray(s.queuedMessages) || s.queuedMessages.length === 0) return null;
    const item = s.queuedMessages.shift();
    this.saveState();
    this.emit('update');
    return item;
  }

  clearQueuedMessages(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.queuedMessages = [];
    this.saveState();
    this.emit('update');
    return true;
  }

  createPendingApproval({
    sessionId,
    toolName,
    args,
    summary,
    ruleKey = null,
    ruleLabel = null,
    permissionOverride = null,
    conversationId,
    timeoutMs = 270000,
  }) {
    const approvalId = crypto.randomBytes(6).toString('hex');
    const session = sessionId ? this.sessions.get(sessionId) : null;
    const approval = {
      id: approvalId,
      sessionId: session ? session.id : null,
      sessionTitle: session ? session.title : null,
      conversationId: conversationId || null,
      toolName,
      args: args || {},
      summary: summary || toolName,
      ruleKey: ruleKey || `tool(${toolName})`,
      ruleLabel: ruleLabel || toolName,
      permissionOverride: permissionOverride || null,
      createdAt: Date.now(),
      expiresAt: Date.now() + timeoutMs,
    };

    let resolveFn;
    const promise = new Promise((resolve) => {
      resolveFn = resolve;
    });

    const timer = setTimeout(() => {
      this.resolveApproval(approvalId, {
        decision: 'ask',
        reason: 'Mobile approval timed out; falling back to terminal.',
      });
    }, timeoutMs);

    this.pendingApprovals.set(approvalId, {
      data: approval,
      resolve: resolveFn,
      timer,
    });

    if (session) {
      this._syncSessionPendingApproval(session);
      session.lastSummary = `等待审批: ${approval.summary}`;
      session.lastActivityAt = Date.now();
    }

    this.emit('approval_created', approval);
    this.emit('update');
    return { approval, promise };
  }

  listPendingApprovals() {
    return Array.from(this.pendingApprovals.values()).map((entry) => entry.data);
  }

  resolveApproval(approvalId, { decision = 'allow', scope = 'once', reason = '' }) {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return null;

    clearTimeout(entry.timer);
    this.pendingApprovals.delete(approvalId);

    const { data, resolve } = entry;
    const session = data.sessionId ? this.sessions.get(data.sessionId) : null;
    const permissionOverrides = [];

    if (decision === 'allow' && session) {
      if (!Array.isArray(session.allowedRules)) session.allowedRules = [];
      if (scope === 'rule' && data.ruleKey) {
        if (!session.allowedRules.includes(data.ruleKey)) {
          session.allowedRules.push(data.ruleKey);
        }
        if (data.permissionOverride) {
          permissionOverrides.push(data.permissionOverride);
        }
      } else if (scope === 'session') {
        if (!session.allowedRules.includes('*')) {
          session.allowedRules.push('*');
        }
        if (data.permissionOverride) {
          permissionOverrides.push(data.permissionOverride);
        }
      }
    }

    if (session) {
      this._syncSessionPendingApproval(session);
      if (!session.pendingApproval) {
        session.status = decision === 'deny' ? 'idle' : 'running';
      }
      session.lastSummary =
        decision === 'allow'
          ? scope === 'rule'
            ? `本对话始终允许: ${data.ruleLabel}`
            : scope === 'session'
              ? `本对话全部自动允许`
              : `已允许一次: ${data.summary}`
          : decision === 'deny'
            ? `已拒绝: ${data.summary}`
            : `已转回终端: ${data.summary}`;
      session.lastActivityAt = Date.now();
      this.saveState();
    }

    resolve({ decision, scope, reason, permissionOverrides });
    this.emit('approval_resolved', {
      approvalId,
      decision,
      scope,
      reason,
      sessionId: data.sessionId,
    });
    this.emit('update');
    return { approvalId, decision, scope, reason, permissionOverrides };
  }

  listProjectDirectories() {
    const roots = [path.join(os.homedir(), 'project'), path.join(os.homedir(), 'projects')];
    const dirs = [];
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            dirs.push({
              name: entry.name,
              path: path.join(root, entry.name),
            });
          }
        }
      } catch {
        // ignore
      }
    }
    return dirs.sort((a, b) => a.name.localeCompare(b.name));
  }

  getSnippet(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.tmuxWindowId) return '';
    const raw = capturePlainTail(s.tmuxWindowId, 12);
    const lines = raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.slice(-2).join(' · ').slice(0, 140);
  }

  /**
   * Checks whether a transcript belongs to a top-level user conversation (contains USER_INPUT)
   * rather than an internal subagent (e.g., image-generator / research subagent).
   * Reads only the first 16 KB and caches by (mtimeMs, size) to avoid blocking the event loop.
   */
  isMainConversationTranscript(transcriptPath, conversationId) {
    const candidates = [];
    if (transcriptPath) candidates.push(transcriptPath);
    if (conversationId) {
      candidates.push(
        path.join(
          os.homedir(),
          '.gemini',
          'antigravity-cli',
          'brain',
          conversationId,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        )
      );
    }
    const filePath = candidates.find((p) => p && fs.existsSync(p));
    if (!filePath) return true; // Brand-new session before first turn written
    try {
      const stat = fs.statSync(filePath);
      if (stat.size === 0) return true;
      const cached = this.mainTranscriptCache.get(filePath);
      if (cached && (cached.isMain || (cached.mtimeMs === stat.mtimeMs && cached.size === stat.size))) {
        return cached.isMain;
      }
      const readLen = Math.min(stat.size, 16384);
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(readLen);
      try {
        fs.readSync(fd, buf, 0, readLen, 0);
      } finally {
        fs.closeSync(fd);
      }
      const head = buf.toString('utf8');
      const isMain = head.includes('"USER_INPUT"') || head.includes('"USER_EXPLICIT"');
      this._setCacheBounded(
        this.mainTranscriptCache,
        filePath,
        { mtimeMs: stat.mtimeMs, size: stat.size, isMain },
        120
      );
      return isMain;
    } catch {
      return true;
    }
  }

  _extractPathsFromTranscriptText(raw, brainDir) {
    const out = [];
    const unwrapStr = (val) => {
      if (typeof val !== 'string') return '';
      let s = val.trim();
      if (s.startsWith('"') && s.endsWith('"')) {
        try {
          s = JSON.parse(s);
        } catch {
          s = s.slice(1, -1);
        }
      }
      return s;
    };

    const absPathRe = /(?:file:\/\/)?(\/[^\s"'`<>()\[\]{}|\\]+?\.[a-zA-Z0-9]{1,8})/g;
    const relMediaPathRe =
      /(?:~\/|[A-Za-z0-9._-]+\/)[A-Za-z0-9._\-\/]+\.(?:png|jpg|jpeg|webp|gif|svg|pdf|md|mp4|mov|mp3|wav|html|json|txt|csv|py|ts|tsx|js|mjs)\b/gi;

    for (const line of raw.split('\n')) {
      if (!line) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }

      if (Array.isArray(entry.tool_calls)) {
        for (const tc of entry.tool_calls) {
          const name = String(tc?.name || '');
          const args = tc?.args || tc?.arguments || {};
          if (/write_file|edit_file|replace_file_content|multi_replace_file_content/i.test(name)) {
            const targetPath = unwrapStr(args.Path || args.TargetFile || args.path || '');
            if (targetPath) {
              const cat =
                brainDir && targetPath.startsWith(path.join(brainDir, 'scratch'))
                  ? 'scratch'
                  : brainDir && targetPath.startsWith(brainDir)
                    ? 'artifact'
                    : 'file';
              out.push({ path: targetPath, category: cat, labelHint: name });
            }
          }
        }
      }

      if (typeof entry.content === 'string' && entry.content) {
        const isUser = entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT';
        const isModel = entry.type === 'PLANNER_RESPONSE' && entry.source === 'MODEL';
        if (isUser || isModel) {
          let m;
          absPathRe.lastIndex = 0;
          while ((m = absPathRe.exec(entry.content)) !== null) {
            const p = m[1];
            const isUpload = p.includes('/.kite/uploads/');
            const cat = isUpload
              ? 'upload'
              : brainDir && p.startsWith(path.join(brainDir, 'scratch'))
                ? 'scratch'
                : brainDir && p.startsWith(brainDir)
                  ? 'artifact'
                  : 'file';
            out.push({ path: p, category: cat, labelHint: '' });
          }
          if (isModel) {
            relMediaPathRe.lastIndex = 0;
            while ((m = relMediaPathRe.exec(entry.content)) !== null) {
              out.push({ path: m[0], category: 'file', labelHint: '' });
            }
          }
        }
      }
    }
    return out;
  }

  /**
   * Async, mtime+size-cached version of session artifact discovery.
   */
  async discoverSessionArtifactsAsync(session) {
    if (!session) return [];

    const brainDir = session.conversationId
      ? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', session.conversationId)
      : session.transcriptPath
        ? path.resolve(path.dirname(session.transcriptPath), '..', '..')
        : null;

    const transcriptCandidates = [];
    if (session.transcriptPath) {
      transcriptCandidates.push(
        session.transcriptPath.replace(/transcript\.jsonl$/, 'transcript_full.jsonl')
      );
      transcriptCandidates.push(session.transcriptPath);
    }
    if (brainDir) {
      transcriptCandidates.push(path.join(brainDir, '.system_generated', 'logs', 'transcript_full.jsonl'));
      transcriptCandidates.push(path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl'));
    }

    const safeStat = async (p) => {
      if (!p) return null;
      try {
        return await fs.promises.stat(p);
      } catch {
        return null;
      }
    };

    let transcriptFile = null;
    let transcriptStat = null;
    for (const candidate of transcriptCandidates) {
      const st = await safeStat(candidate);
      if (st && st.isFile()) {
        transcriptFile = candidate;
        transcriptStat = st;
        break;
      }
    }

    const brainStat = await safeStat(brainDir);
    const scratchDir = brainDir ? path.join(brainDir, 'scratch') : null;
    const scratchStat = await safeStat(scratchDir);

    const fingerprint = [
      session.conversationId || '',
      brainStat ? brainStat.mtimeMs : 0,
      scratchStat ? scratchStat.mtimeMs : 0,
      transcriptFile || '',
      transcriptStat ? `${transcriptStat.mtimeMs}:${transcriptStat.size}` : '0:0',
    ].join('|');

    const cachedArtifacts = this.artifactsCache.get(session.id);
    if (cachedArtifacts && cachedArtifacts.fingerprint === fingerprint) {
      return await this._annotateGitCommittedAsync(cachedArtifacts.artifacts);
    }

    const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif', '.bmp', '.heic']);
    const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v']);
    const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac']);
    const PDF_EXTS = new Set(['.pdf']);
    const MD_EXTS = new Set(['.md', '.mdx', '.markdown']);
    const TEXT_EXTS = new Set([
      '.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.xml', '.csv', '.tsv', '.env',
      '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java',
      '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.php', '.sh', '.zsh',
      '.bash', '.sql', '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte',
      '.dockerfile', '.gitignore', '.conf', '.ini', '.log',
    ]);

    const classify = (filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      if (IMAGE_EXTS.has(ext)) return 'image';
      if (VIDEO_EXTS.has(ext)) return 'video';
      if (AUDIO_EXTS.has(ext)) return 'audio';
      if (PDF_EXTS.has(ext)) return 'pdf';
      if (MD_EXTS.has(ext)) return 'markdown';
      if (TEXT_EXTS.has(ext)) return 'text';
      return 'other';
    };

    const byRealPath = new Map();
    const categoryRank = { artifact: 4, file: 3, upload: 2, scratch: 1 };

    const registerFileAsync = async (candidatePath, category, labelHint = '') => {
      if (!candidatePath || typeof candidatePath !== 'string') return;
      let cleaned = candidatePath.trim().replace(/^file:\/\//, '');
      cleaned = cleaned.replace(/^["'`(<]+/, '').replace(/["'`)>,.;:!?]+$/, '');
      if (!cleaned) return;
      if (cleaned.startsWith('~/')) {
        cleaned = path.join(os.homedir(), cleaned.slice(2));
      } else if (!path.isAbsolute(cleaned)) {
        cleaned = path.resolve(session.cwd || os.homedir(), cleaned);
      }
      if (cleaned.includes('/.system_generated/') || cleaned.includes('/.git/')) return;

      let real;
      let stat;
      try {
        real = await fs.promises.realpath(cleaned);
        stat = await fs.promises.stat(real);
      } catch {
        return;
      }
      if (!stat.isFile()) return;
      const base = path.basename(real);
      if (base.startsWith('.')) return;

      const existing = byRealPath.get(real);
      if (existing) {
        if ((categoryRank[category] || 0) > (categoryRank[existing.category] || 0)) {
          existing.category = category;
        }
        return;
      }

      const id = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
      const kind = classify(real);
      const home = os.homedir();
      const displayPath = real.startsWith(home + '/') ? `~/${real.slice(home.length + 1)}` : real;

      byRealPath.set(real, {
        id,
        name: base,
        path: real,
        displayPath,
        ext: path.extname(real).toLowerCase(),
        kind,
        category,
        labelHint,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    };

    const pendingRegistrations = [];

    if (brainDir && brainStat?.isDirectory()) {
      try {
        const entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const full = path.join(brainDir, entry.name);
          if (entry.isFile()) {
            pendingRegistrations.push({ path: full, category: 'artifact', labelHint: '' });
          } else if (entry.isDirectory() && entry.name === 'scratch') {
            try {
              const subs = await fs.promises.readdir(full, { withFileTypes: true });
              for (const sub of subs) {
                if (sub.isFile() && !sub.name.startsWith('.')) {
                  pendingRegistrations.push({ path: path.join(full, sub.name), category: 'scratch', labelHint: '' });
                }
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    }

    if (transcriptFile && transcriptStat) {
      let extracted = null;
      const cachedPaths = this.transcriptPathsCache.get(transcriptFile);
      if (
        cachedPaths &&
        cachedPaths.mtimeMs === transcriptStat.mtimeMs &&
        cachedPaths.size === transcriptStat.size
      ) {
        extracted = cachedPaths.entries;
      } else {
        try {
          const raw = await fs.promises.readFile(transcriptFile, 'utf8');
          extracted = this._extractPathsFromTranscriptText(raw, brainDir);
          this._setCacheBounded(
            this.transcriptPathsCache,
            transcriptFile,
            { mtimeMs: transcriptStat.mtimeMs, size: transcriptStat.size, entries: extracted },
            32
          );
        } catch {
          extracted = [];
        }
      }
      for (const item of extracted) {
        pendingRegistrations.push(item);
      }
    }

    // Deduplicate raw path candidates before hitting fs.realpath/stat
    const seenRaw = new Set();
    const deduped = [];
    for (const item of pendingRegistrations) {
      const k = `${item.path}|${item.category}`;
      if (seenRaw.has(k)) continue;
      seenRaw.add(k);
      deduped.push(item);
    }

    await Promise.all(
      deduped.map((item) => registerFileAsync(item.path, item.category, item.labelHint))
    );

    const artifacts = Array.from(byRealPath.values()).sort((a, b) => {
      const dr = (categoryRank[b.category] || 0) - (categoryRank[a.category] || 0);
      if (dr !== 0) return dr;
      return b.mtimeMs - a.mtimeMs;
    });

    this._setCacheBounded(this.artifactsCache, session.id, { fingerprint, artifacts }, 32);
    return await this._annotateGitCommittedAsync(artifacts);
  }

  _findGitRepoRoot(filePath, dirCache) {
    let dir = path.dirname(filePath);
    const visited = [];
    while (dir && dir !== path.dirname(dir)) {
      if (dirCache.has(dir)) {
        const found = dirCache.get(dir);
        for (const v of visited) dirCache.set(v, found);
        return found;
      }
      visited.push(dir);
      if (fs.existsSync(path.join(dir, '.git'))) {
        let rootReal = dir;
        try {
          rootReal = fs.realpathSync(dir);
        } catch {
          // keep dir
        }
        for (const v of visited) dirCache.set(v, rootReal);
        return rootReal;
      }
      dir = path.dirname(dir);
    }
    for (const v of visited) dirCache.set(v, null);
    return null;
  }

  async _getGitDirtyPathsAsync(repoRoot) {
    const dirty = new Set();
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', repoRoot, 'status', '--porcelain=v1', '-uall', '-z'],
        {
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
          timeout: 3000,
        }
      );
      const entries = stdout.split('\0');
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry || entry.length < 4) continue;
        const xy = entry.slice(0, 2);
        const relPath = entry.slice(3);
        if (relPath) {
          const abs = path.join(repoRoot, relPath);
          dirty.add(abs);
          try {
            dirty.add(fs.realpathSync(abs));
          } catch {
            // deleted or unreadable file
          }
        }
        // Renames/copies in -z output have an extra NUL-terminated source path next
        if (xy.includes('R') || xy.includes('C')) {
          i += 1;
        }
      }
    } catch {
      return null;
    }
    return dirty;
  }

  async _annotateGitCommittedAsync(artifacts) {
    if (!Array.isArray(artifacts) || artifacts.length === 0) return artifacts;
    const dirCache = new Map();
    const repoToFiles = new Map();

    for (const item of artifacts) {
      if (item.category !== 'file' || !item.path) continue;
      const root = this._findGitRepoRoot(item.path, dirCache);
      if (!root) continue;
      let list = repoToFiles.get(root);
      if (!list) {
        list = [];
        repoToFiles.set(root, list);
      }
      list.push(item);
    }

    if (repoToFiles.size === 0) {
      return artifacts.map((a) => (a.committed ? { ...a, committed: false } : a));
    }

    const repoDirtyMap = new Map();
    await Promise.all(
      Array.from(repoToFiles.keys()).map(async (root) => {
        const dirtySet = await this._getGitDirtyPathsAsync(root);
        repoDirtyMap.set(root, dirtySet);
      })
    );

    return artifacts.map((item) => {
      if (item.category !== 'file' || !item.path) {
        return item.committed ? { ...item, committed: false } : item;
      }
      const root = this._findGitRepoRoot(item.path, dirCache);
      if (!root) {
        return item.committed ? { ...item, committed: false } : item;
      }
      const dirtySet = repoDirtyMap.get(root);
      // If git status failed, fail-open (keep file visible)
      if (!dirtySet) {
        return item.committed ? { ...item, committed: false } : item;
      }
      const committed = !dirtySet.has(item.path);
      return item.committed === committed ? item : { ...item, committed };
    });
  }

  /**
   * Discovers multimodal artifacts & created/referenced files for a session:
   *  1. Primary deliverables in ~/.gemini/antigravity-cli/brain/<conversationId>/
   *  2. Files written/edited/mentioned in the conversation transcript
   *  3. Files uploaded via Kite in this conversation
   *  4. Scratch files in brain/<conversationId>/scratch/ (grouped separately)
   */
  discoverSessionArtifacts(session) {
    if (!session) return [];

    const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif', '.bmp', '.heic']);
    const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v']);
    const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac']);
    const PDF_EXTS = new Set(['.pdf']);
    const MD_EXTS = new Set(['.md', '.mdx', '.markdown']);
    const TEXT_EXTS = new Set([
      '.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.xml', '.csv', '.tsv', '.env',
      '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java',
      '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.php', '.sh', '.zsh',
      '.bash', '.sql', '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte',
      '.dockerfile', '.gitignore', '.conf', '.ini', '.log',
    ]);

    const classify = (filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      if (IMAGE_EXTS.has(ext)) return 'image';
      if (VIDEO_EXTS.has(ext)) return 'video';
      if (AUDIO_EXTS.has(ext)) return 'audio';
      if (PDF_EXTS.has(ext)) return 'pdf';
      if (MD_EXTS.has(ext)) return 'markdown';
      if (TEXT_EXTS.has(ext)) return 'text';
      return 'other';
    };

    const byRealPath = new Map();
    const categoryRank = { artifact: 4, file: 3, upload: 2, scratch: 1 };

    const registerFile = (candidatePath, category, labelHint = '') => {
      if (!candidatePath || typeof candidatePath !== 'string') return;
      let cleaned = candidatePath.trim().replace(/^file:\/\//, '');
      // Unwrap accidental surrounding quotes or markdown punctuation
      cleaned = cleaned.replace(/^["'`(<]+/, '').replace(/["'`)>,.;:!?]+$/, '');
      if (!cleaned) return;
      if (cleaned.startsWith('~/')) {
        cleaned = path.join(os.homedir(), cleaned.slice(2));
      } else if (!path.isAbsolute(cleaned)) {
        cleaned = path.resolve(session.cwd || os.homedir(), cleaned);
      }
      // Exclude internal agy logs & hidden metadata
      if (cleaned.includes('/.system_generated/') || cleaned.includes('/.git/')) return;

      let stat;
      let real;
      try {
        real = fs.realpathSync(cleaned);
        stat = fs.statSync(real);
      } catch {
        return;
      }
      if (!stat.isFile()) return;
      const base = path.basename(real);
      if (base.startsWith('.')) return;

      const existing = byRealPath.get(real);
      if (existing) {
        if ((categoryRank[category] || 0) > (categoryRank[existing.category] || 0)) {
          existing.category = category;
        }
        return;
      }

      const id = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
      const kind = classify(real);
      const home = os.homedir();
      const displayPath = real.startsWith(home + '/') ? `~/${real.slice(home.length + 1)}` : real;

      byRealPath.set(real, {
        id,
        name: base,
        path: real,
        displayPath,
        ext: path.extname(real).toLowerCase(),
        kind,
        category, // 'artifact' | 'file' | 'upload' | 'scratch'
        labelHint,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    };

    const brainDir = session.conversationId
      ? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', session.conversationId)
      : session.transcriptPath
        ? path.resolve(path.dirname(session.transcriptPath), '..', '..')
        : null;

    // 1. Scan top-level conversation artifact directory (primary deliverables)
    if (brainDir && fs.existsSync(brainDir)) {
      try {
        for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue;
          const full = path.join(brainDir, entry.name);
          if (entry.isFile()) {
            registerFile(full, 'artifact');
          } else if (entry.isDirectory() && entry.name === 'scratch') {
            try {
              for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
                if (sub.isFile() && !sub.name.startsWith('.')) {
                  registerFile(path.join(full, sub.name), 'scratch');
                }
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // 2. Scan transcript for written/edited files, mentioned output files, and user uploads
    const transcriptCandidates = [];
    if (session.transcriptPath) {
      transcriptCandidates.push(
        session.transcriptPath.replace(/transcript\.jsonl$/, 'transcript_full.jsonl')
      );
      transcriptCandidates.push(session.transcriptPath);
    }
    if (brainDir) {
      transcriptCandidates.push(path.join(brainDir, '.system_generated', 'logs', 'transcript_full.jsonl'));
      transcriptCandidates.push(path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl'));
    }
    const transcriptFile = transcriptCandidates.find((p) => p && fs.existsSync(p));

    const unwrapStr = (val) => {
      if (typeof val !== 'string') return '';
      let s = val.trim();
      if (s.startsWith('"') && s.endsWith('"')) {
        try {
          s = JSON.parse(s);
        } catch {
          s = s.slice(1, -1);
        }
      }
      return s;
    };

    const absPathRe = /(?:file:\/\/)?(\/[^\s"'`<>()\[\]{}|\\]+?\.[a-zA-Z0-9]{1,8})/g;
    const relMediaPathRe =
      /(?:~\/|[A-Za-z0-9._-]+\/)[A-Za-z0-9._\-\/]+\.(?:png|jpg|jpeg|webp|gif|svg|pdf|md|mp4|mov|mp3|wav|html|json|txt|csv|py|ts|tsx|js|mjs)\b/gi;

    if (transcriptFile) {
      try {
        const raw = fs.readFileSync(transcriptFile, 'utf8');
        for (const line of raw.split('\n')) {
          if (!line) continue;
          let entry;
          try {
            entry = JSON.parse(line);
          } catch {
            continue;
          }

          // Tool calls creating/editing files
          if (Array.isArray(entry.tool_calls)) {
            for (const tc of entry.tool_calls) {
              const name = String(tc?.name || '');
              const args = tc?.args || tc?.arguments || {};
              if (/write_file|edit_file|replace_file_content|multi_replace_file_content/i.test(name)) {
                const targetPath = unwrapStr(args.Path || args.TargetFile || args.path || '');
                if (targetPath) {
                  const cat =
                    brainDir && targetPath.startsWith(path.join(brainDir, 'scratch'))
                      ? 'scratch'
                      : brainDir && targetPath.startsWith(brainDir)
                        ? 'artifact'
                        : 'file';
                  registerFile(targetPath, cat, name);
                }
              }
            }
          }

          // Text content references (model outputs or user uploads)
          if (typeof entry.content === 'string' && entry.content) {
            const isUser = entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT';
            const isModel = entry.type === 'PLANNER_RESPONSE' && entry.source === 'MODEL';
            if (isUser || isModel) {
              let m;
              absPathRe.lastIndex = 0;
              while ((m = absPathRe.exec(entry.content)) !== null) {
                const p = m[1];
                const isUpload = p.includes('/.kite/uploads/');
                const cat = isUpload
                  ? 'upload'
                  : brainDir && p.startsWith(path.join(brainDir, 'scratch'))
                    ? 'scratch'
                    : brainDir && p.startsWith(brainDir)
                      ? 'artifact'
                      : 'file';
                registerFile(p, cat);
              }
              if (isModel) {
                relMediaPathRe.lastIndex = 0;
                while ((m = relMediaPathRe.exec(entry.content)) !== null) {
                  registerFile(m[0], 'file');
                }
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // Sort: primary artifacts first, then files, uploads, scratch; newest first within each group
    return Array.from(byRealPath.values()).sort((a, b) => {
      const dr = (categoryRank[b.category] || 0) - (categoryRank[a.category] || 0);
      if (dr !== 0) return dr;
      return b.mtimeMs - a.mtimeMs;
    });
  }

  _extractStepsFromToolCalls(toolCalls) {
    if (!Array.isArray(toolCalls)) return null;
    let latest = null;
    for (const tc of toolCalls) {
      if (!tc || typeof tc !== 'object') continue;
      const name = String(tc.name || '').toLowerCase();
      if (name !== 'update_steps' && name !== 'todowrite') continue;
      const args = tc.args || tc.rawInput || {};
      let rawSteps = args.steps ?? args.todos;
      if (typeof rawSteps === 'string') {
        try {
          rawSteps = JSON.parse(rawSteps);
        } catch {
          rawSteps = null;
        }
      }
      if (!Array.isArray(rawSteps)) continue;
      const parsed = [];
      for (const item of rawSteps) {
        if (!item || typeof item !== 'object') continue;
        const title = String(item.title ?? item.content ?? item.text ?? '').trim();
        if (!title) continue;
        const st = String(item.status || '').toLowerCase();
        const status =
          st === 'done' || st === 'completed' || st === 'complete'
            ? 'done'
            : st === 'in_progress' || st === 'running' || st === 'active'
              ? 'in_progress'
              : st === 'failed' || st === 'error'
                ? 'failed'
                : st === 'skipped' || st === 'cancelled' || st === 'canceled'
                  ? 'skipped'
                  : 'pending';
        parsed.push({ title, status });
      }
      if (parsed.length > 0) latest = parsed;
    }
    return latest;
  }

  _parseTranscriptTurns(raw) {
    const unwrapStr = (val) => {
      if (typeof val !== 'string') return '';
      let s = val.trim();
      if (s.startsWith('"') && s.endsWith('"')) {
        try {
          s = JSON.parse(s);
        } catch {
          s = s.slice(1, -1);
        }
      }
      return s;
    };

    const summarizeToolCall = (tc = {}) => {
      const name = String(tc?.name || 'tool');
      const args = tc?.args || tc?.arguments || {};
      if (name === 'run_command') {
        const cmd = unwrapStr(args.CommandLine || args.command || '');
        const summary = unwrapStr(args.toolSummary || '');
        return (cmd || summary || name).slice(0, 96);
      }
      const filePath = unwrapStr(args.Path || args.TargetFile || args.path || '');
      if (filePath) {
        return `${name}: ${filePath.split('/').slice(-2).join('/')}`;
      }
      const query = unwrapStr(args.query || args.Query || '');
      if (query) {
        return `${name}: ${query.slice(0, 72)}`;
      }
      if (name === 'invoke_subagent') {
        const role = unwrapStr(args.Role || args.TypeName || '');
        if (role) return `subagent: ${role.slice(0, 64)}`;
      }
      return name;
    };

    const lines = raw.split('\n').filter(Boolean);
    const turns = [];
    let current = null;

    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }

      // Match tool execution results (GENERIC entries) to pending tool calls in FIFO order
      if (entry.type === 'GENERIC' && entry.source === 'MODEL') {
        if (current && current.pendingToolRefs.length > 0) {
          const ref = current.pendingToolRefs.shift();
          if (ref) {
            ref.status = entry.status === 'ERROR' || entry.error ? 'failed' : 'completed';
          }
        }
        continue;
      }

      const text = typeof entry.content === 'string' ? entry.content.trim() : '';
      const thinking = typeof entry.thinking === 'string' ? entry.thinking.trim() : '';
      const rawToolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      const extractedSteps = this._extractStepsFromToolCalls(rawToolCalls);
      if (!text && !thinking && !extractedSteps && rawToolCalls.length === 0) continue;

      if (entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT') {
        if (!text) continue;
        const cleanUserText = text
          .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
          .replace(/<\/?USER_REQUEST>/g, '')
          .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
          .trim();
        if (!cleanUserText) continue;
        current = {
          id: `turn-${turns.length + 1}`,
          index: turns.length + 1,
          prompt: cleanUserText.replace(/\s+/g, ' ').slice(0, 56),
          fullPrompt: cleanUserText,
          preview: '',
          thoughtParts: [],
          answerParts: [],
          steps: [],
          timeline: [],
          pendingToolRefs: [],
          createdAt: entry.created_at || null,
          lineIndex: null,
        };
        turns.push(current);
      } else if (entry.type === 'PLANNER_RESPONSE' && entry.source === 'MODEL') {
        if (!current) {
          current = {
            id: `turn-${turns.length + 1}`,
            index: turns.length + 1,
            prompt: '对话回复',
            fullPrompt: '',
            preview: '',
            thoughtParts: [],
            answerParts: [],
            steps: [],
            timeline: [],
            pendingToolRefs: [],
            createdAt: entry.created_at || null,
            lineIndex: null,
          };
          turns.push(current);
        }
        if (thinking) {
          current.thoughtParts.push(thinking);
          current.timeline.push({
            id: `th-${current.timeline.length + 1}`,
            type: 'thought',
            text: thinking,
          });
        }
        for (const tc of rawToolCalls) {
          const toolName = String(tc?.name || 'tool');
          const lower = toolName.toLowerCase();
          if (lower === 'update_steps' || lower === 'todowrite' || lower === 'ask_question') {
            current.pendingToolRefs.push(null);
            continue;
          }
          const item = {
            id: `tc-${current.timeline.length + 1}`,
            type: 'tool',
            toolName,
            title: summarizeToolCall(tc),
            status: 'completed',
          };
          current.timeline.push(item);
          current.pendingToolRefs.push(item);
        }
        if (text) {
          current.answerParts.push(text);
        }
        if (extractedSteps) {
          current.steps = extractedSteps;
        }
      }
    }

    return turns.map((t, idx) => {
      const thought = t.thoughtParts.join('\n\n').trim();
      const answer = t.answerParts.join('\n\n').trim();
      const firstLine = answer
        .split('\n')
        .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
        .find(Boolean);
      return {
        id: t.id,
        index: idx + 1,
        lineIndex: null,
        ratio: turns.length <= 1 ? 1 : idx / (turns.length - 1),
        prompt: t.prompt,
        fullPrompt: t.fullPrompt,
        preview: (firstLine || '').slice(0, 72),
        thought,
        answer,
        steps: t.steps || [],
        timeline: t.timeline || [],
        createdAt: t.createdAt,
      };
    });
  }

  /**
   * Reads full user/assistant turns from Antigravity's transcript_full.jsonl (or transcript.jsonl)
   * asynchronously with (mtimeMs, size) caching so repeated polls never block the event loop.
   */
  async readTranscriptTurnsAsync(session) {
    if (!session) return [];
    const candidates = [];
    if (session.transcriptPath) {
      candidates.push(session.transcriptPath.replace(/transcript\.jsonl$/, 'transcript_full.jsonl'));
      candidates.push(session.transcriptPath);
    }
    if (session.conversationId) {
      const logDir = path.join(
        os.homedir(),
        '.gemini',
        'antigravity-cli',
        'brain',
        session.conversationId,
        '.system_generated',
        'logs'
      );
      candidates.push(path.join(logDir, 'transcript_full.jsonl'));
      candidates.push(path.join(logDir, 'transcript.jsonl'));
    }

    let filePath = null;
    let stat = null;
    for (const p of candidates) {
      if (!p) continue;
      try {
        const st = await fs.promises.stat(p);
        if (st.isFile()) {
          filePath = p;
          stat = st;
          break;
        }
      } catch {
        // try next
      }
    }
    if (!filePath || !stat) return [];

    const cached = this.transcriptTurnsCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.turns;
    }

    try {
      const raw = await fs.promises.readFile(filePath, 'utf8');
      const turns = this._parseTranscriptTurns(raw);
      // Also detect the latest model ID used in this conversation
      const modelMatches = raw.match(/"model"\s*:\s*"([^"]+)"/g);
      if (modelMatches && modelMatches.length > 0) {
        const lastMatch = modelMatches[modelMatches.length - 1].match(/"model"\s*:\s*"([^"]+)"/);
        if (lastMatch && lastMatch[1] && session.model !== lastMatch[1]) {
          session.model = lastMatch[1];
          this.saveState();
          this.emit('update');
        }
      }
      this._setCacheBounded(
        this.transcriptTurnsCache,
        filePath,
        { mtimeMs: stat.mtimeMs, size: stat.size, turns },
        32
      );
      return turns;
    } catch {
      return [];
    }
  }

  readTranscriptTurns(session) {
    if (!session) return [];
    const candidates = [];
    if (session.transcriptPath) {
      candidates.push(session.transcriptPath.replace(/transcript\.jsonl$/, 'transcript_full.jsonl'));
      candidates.push(session.transcriptPath);
    }
    if (session.conversationId) {
      const logDir = path.join(
        os.homedir(),
        '.gemini',
        'antigravity-cli',
        'brain',
        session.conversationId,
        '.system_generated',
        'logs'
      );
      candidates.push(path.join(logDir, 'transcript_full.jsonl'));
      candidates.push(path.join(logDir, 'transcript.jsonl'));
    }

    const filePath = candidates.find((p) => p && fs.existsSync(p));
    if (!filePath) return [];

    try {
      const stat = fs.statSync(filePath);
      const cached = this.transcriptTurnsCache.get(filePath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached.turns;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const turns = this._parseTranscriptTurns(raw);
      this._setCacheBounded(
        this.transcriptTurnsCache,
        filePath,
        { mtimeMs: stat.mtimeMs, size: stat.size, turns },
        32
      );
      return turns;
    } catch {
      return [];
    }
  }

  /**
   * Lists saved top-level Antigravity conversations on this Mac for native `/resume` browsing.
   * Cached per transcript (mtimeMs, size) to keep listing instant.
   */
  async listSavedConversationsAsync(limit = 40) {
    const brainRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
    let dirEntries;
    try {
      dirEntries = await fs.promises.readdir(brainRoot, { withFileTypes: true });
    } catch {
      return [];
    }

    const candidates = dirEntries.filter(
      (e) => e.isDirectory() && /^[a-f0-9-]{16,}$/i.test(e.name)
    );

    const results = [];
    await Promise.all(
      candidates.map(async (entry) => {
        const convId = entry.name;
        const convDir = path.join(brainRoot, convId);
        const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
        let stat;
        try {
          stat = await fs.promises.stat(transcriptPath);
        } catch {
          return;
        }
        if (!stat.isFile() || stat.size === 0) return;

        const cached = this.convMetaCache.get(convId);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          if (cached.meta) results.push(cached.meta);
          return;
        }

        try {
          const raw = await fs.promises.readFile(transcriptPath, 'utf8');
          const lines = raw.split('\n').filter(Boolean);
          let firstPrompt = '';
          let lastPrompt = '';
          let turnCount = 0;
          let createdAt = null;
          let isMain = false;

          for (const line of lines) {
            if (!line.includes('"USER_INPUT"') && !line.includes('"USER_EXPLICIT"')) continue;
            let obj;
            try {
              obj = JSON.parse(line);
            } catch {
              continue;
            }
            if (obj.type !== 'USER_INPUT' && obj.source !== 'USER_EXPLICIT') continue;
            isMain = true;
            if (!createdAt && obj.created_at) createdAt = obj.created_at;
            const rawText = typeof obj.content === 'string' ? obj.content : '';
            const cleaned = rawText
              .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
              .replace(/<\/?USER_REQUEST>/g, '')
              .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
              .replace(/\s+/g, ' ')
              .trim();
            if (!cleaned) continue;
            turnCount += 1;
            if (!firstPrompt) firstPrompt = cleaned;
            lastPrompt = cleaned;
          }

          if (!isMain || !firstPrompt) {
            this._setCacheBounded(
              this.convMetaCache,
              convId,
              { mtimeMs: stat.mtimeMs, size: stat.size, meta: null },
              200
            );
            return;
          }

          let artifactCount = 0;
          try {
            const topFiles = await fs.promises.readdir(convDir, { withFileTypes: true });
            artifactCount = topFiles.filter(
              (f) => f.isFile() && !f.name.startsWith('.') && !f.name.endsWith('.metadata.json')
            ).length;
          } catch {
            // ignore
          }

          const meta = {
            id: convId,
            title: firstPrompt.slice(0, 56),
            firstPrompt: firstPrompt.slice(0, 140),
            lastPrompt: lastPrompt.slice(0, 140),
            turnCount,
            artifactCount,
            createdAt,
            updatedAt: stat.mtimeMs,
          };

          this._setCacheBounded(
            this.convMetaCache,
            convId,
            { mtimeMs: stat.mtimeMs, size: stat.size, meta },
            200
          );
          results.push(meta);
        } catch {
          // ignore unreadable transcript
        }
      })
    );

    return results.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
}
