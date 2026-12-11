import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

const ACP_PATH_ENV = `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`;

function buildCombinedModelId(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  const modelOpt = configOptions.find((c) => c.id === 'model');
  const effortOpt = configOptions.find((c) => c.id === 'thought_level');
  const family = modelOpt?.currentValue || '';
  const effort = effortOpt?.currentValue || '';
  if (!family) return null;
  if (!effort || effort === 'none' || family.endsWith(`-${effort}`)) return family;
  return `${family}-${effort}`;
}

function normalizeStepStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete') return 'done';
  if (s === 'in_progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'skipped' || s === 'cancelled' || s === 'canceled') return 'skipped';
  return 'pending';
}

function normalizeTodoSteps(raw) {
  if (!raw) return null;
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title ?? item.content ?? item.text ?? '').trim();
    if (!title) continue;
    out.push({ title, status: normalizeStepStatus(item.status) });
  }
  return out.length > 0 ? out : null;
}

function normalizeAskQuestions(raw) {
  if (!raw) return null;
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const question = String(item.question ?? item.prompt ?? '').trim();
    if (!question) continue;
    const rawOpts = Array.isArray(item.options) ? item.options : [];
    const options = rawOpts
      .map((o) => (typeof o === 'string' ? o.trim() : String(o?.label ?? o?.value ?? '').trim()))
      .filter(Boolean);
    out.push({
      question,
      options,
      isMultiSelect: Boolean(item.is_multi_select ?? item.isMultiSelect ?? false),
    });
  }
  return out.length > 0 ? out : null;
}

function summarizeAcpToolCall(tc = {}) {
  const name = tc.name || tc.kind || 'tool';
  const title = typeof tc.title === 'string' && tc.title.trim() ? tc.title.trim() : '';
  if (title) return title.slice(0, 96);
  const input = tc.args || tc.rawInput || {};
  if (input.CommandLine) return String(input.CommandLine).slice(0, 96);
  if (input.Path) return `${name}: ${String(input.Path).split('/').slice(-2).join('/')}`;
  if (input.query) return `${name}: ${String(input.query).slice(0, 72)}`;
  return name;
}

class AcpWorker extends EventEmitter {
  constructor({ kiteSessionId, cwd, skipPermissions = false }) {
    super();
    this.kiteSessionId = kiteSessionId;
    this.cwd = cwd;
    this.skipPermissions = Boolean(skipPermissions);
    this.acpSessionId = null;
    this.proc = null;
    this.nextRpcId = 1;
    this.pending = new Map(); // id -> { resolve, reject, timer, method }
    this.stdoutBuf = '';
    this.closed = false;
    this.ready = false;
    this.pendingQuestion = null;
    this._emittedQuestionId = null;

    this.meta = {
      model: null,
      mode: 'default',
      modes: [],
      configOptions: [],
      usageUsed: 0,
      usageSize: 0,
      title: null,
    };

    this.liveState = {
      turnActive: false,
      promptText: '',
      liveText: '',
      lastMessageId: null,
      liveThought: '',
      lastThoughtMessageId: null,
      liveStep: '',
      toolCalls: [],
      steps: [],
      timeline: [],
      manualCancel: false,
      updatedAt: 0,
    };
  }

  async start({ resumeConversationId = null, modelId = null, modeId = null } = {}) {
    if (this.proc) return this.acpSessionId;

    const args = ['acp', '--stdio'];
    if (this.skipPermissions) {
      args.push('--dangerously-skip-permissions');
    }

    const child = spawn('agy', args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PATH: ACP_PATH_ENV,
        KITE_ACP_MANAGED: '1',
        KITE_SESSION_ID: this.kiteSessionId,
      },
    });
    this.proc = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._handleStdout(chunk));

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const msg = chunk.trim();
      if (msg) {
        console.error(`[acp:${this.kiteSessionId}] stderr:`, msg.slice(0, 300));
      }
    });

    child.on('error', (err) => {
      console.error(`[acp:${this.kiteSessionId}] spawn error:`, err.message);
      this._handleExit(-1, err.message);
    });

    child.on('exit', (code, signal) => {
      this._handleExit(code, signal ? `signal ${signal}` : '');
    });

    // 1. ACP Handshake
    await this.rpc(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'kite', version: '0.2.0' },
      },
      15000
    );

    // 2. Open or resume conversation
    let sessionResult;
    if (resumeConversationId) {
      try {
        sessionResult = await this.rpc(
          'session/resume',
          {
            sessionId: resumeConversationId,
            cwd: this.cwd,
            mcpServers: [],
          },
          20000
        );
      } catch (err) {
        // Fallback to session/load if resume isn't supported for an older format
        try {
          sessionResult = await this.rpc(
            'session/load',
            {
              sessionId: resumeConversationId,
              cwd: this.cwd,
              mcpServers: [],
            },
            20000
          );
          if (sessionResult && !sessionResult.sessionId) {
            sessionResult.sessionId = resumeConversationId;
          }
        } catch {
          throw err;
        }
      }
    } else {
      sessionResult = await this.rpc(
        'session/new',
        {
          cwd: this.cwd,
          mcpServers: [],
        },
        20000
      );
    }

    this.acpSessionId = sessionResult?.sessionId || resumeConversationId;
    if (!this.acpSessionId) {
      throw new Error('ACP session did not return a sessionId');
    }

    // Extract initial metadata
    if (sessionResult?.models?.currentModelId) {
      this.meta.model = sessionResult.models.currentModelId;
    }
    if (sessionResult?.modes?.currentModeId) {
      this.meta.mode = sessionResult.modes.currentModeId;
    }
    if (Array.isArray(sessionResult?.modes?.availableModes)) {
      this.meta.modes = sessionResult.modes.availableModes;
    }
    if (Array.isArray(sessionResult?.configOptions)) {
      this.meta.configOptions = sessionResult.configOptions;
      if (!this.meta.model) {
        this.meta.model = buildCombinedModelId(sessionResult.configOptions);
      }
    }

    this.ready = true;

    // Re-apply persisted model/mode preferences if restoring an existing Kite session
    if (modelId && modelId !== this.meta.model) {
      await this.setModel(modelId).catch(() => {});
    }
    if (modeId && modeId !== this.meta.mode) {
      await this.setMode(modeId).catch(() => {});
    }

    return this.acpSessionId;
  }

  _writeJson(obj) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed || this.closed) {
      throw new Error('ACP worker stdin closed');
    }
    this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  rpc(method, params, timeoutMs = 0) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.proc) {
        reject(new Error(`ACP worker closed before calling ${method}`));
        return;
      }
      const id = this.nextRpcId++;
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP RPC ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    if (this.closed || !this.proc) return;
    try {
      this._writeJson({ jsonrpc: '2.0', method, params });
    } catch {
      // ignore
    }
  }

  respondRpc(id, result, error = null) {
    if (this.closed || !this.proc) return;
    try {
      if (error) {
        this._writeJson({ jsonrpc: '2.0', id, error });
      } else {
        this._writeJson({ jsonrpc: '2.0', id, result });
      }
    } catch {
      // ignore
    }
  }

  _handleStdout(chunk) {
    this.stdoutBuf += chunk;
    const lines = this.stdoutBuf.split('\n');
    this.stdoutBuf = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this._dispatchMessage(msg);
    }
  }

  _dispatchMessage(msg) {
    // 1. Response to one of our outgoing RPCs
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Incoming Server -> Client RPC request (e.g., session/request_permission)
    if (msg.id !== undefined && typeof msg.method === 'string') {
      if (msg.method === 'session/request_permission') {
        const params = msg.params || {};
        this.emit('permission_request', {
          kiteSessionId: this.kiteSessionId,
          acpSessionId: params.sessionId || this.acpSessionId,
          toolCall: params.toolCall || {},
          options: Array.isArray(params.options) ? params.options : [],
          respond: (outcome) => {
            this.respondRpc(msg.id, { outcome });
          },
        });
        return;
      }

      // Gracefully reject unsupported host RPCs
      this.respondRpc(msg.id, null, {
        code: -32601,
        message: `Method not implemented by Kite client: ${msg.method}`,
      });
      return;
    }

    // 3. Incoming Notification (session/update)
    if (msg.method === 'session/update') {
      const update = msg.params?.update;
      if (!update || typeof update !== 'object') return;
      this._handleSessionUpdate(update);
    }
  }

  _handleSessionUpdate(update) {
    const kind = update.sessionUpdate;

    if (kind === 'agent_message_chunk') {
      const text = update.content?.type === 'text' ? String(update.content.text || '') : '';
      if (!text) return;
      const msgId = update.messageId || null;
      if (
        this.liveState.liveText &&
        msgId &&
        this.liveState.lastMessageId &&
        msgId !== this.liveState.lastMessageId
      ) {
        // Separate distinct assistant message segments cleanly (e.g., before/after tool calls)
        if (!this.liveState.liveText.endsWith('\n\n')) {
          this.liveState.liveText += this.liveState.liveText.endsWith('\n') ? '\n' : '\n\n';
        }
      }
      this.liveState.lastMessageId = msgId;
      this.liveState.liveText += text;
      this.liveState.updatedAt = Date.now();
      this.emit('stream', this.getLiveSnapshot());
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const text = update.content?.type === 'text' ? String(update.content.text || '') : '';
      if (!text) return;
      const msgId = update.messageId || null;
      const isNewThoughtSegment =
        Boolean(msgId) &&
        Boolean(this.liveState.lastThoughtMessageId) &&
        msgId !== this.liveState.lastThoughtMessageId;
      if (this.liveState.liveThought && isNewThoughtSegment) {
        if (!this.liveState.liveThought.endsWith('\n\n')) {
          this.liveState.liveThought += this.liveState.liveThought.endsWith('\n') ? '\n' : '\n\n';
        }
      }
      this.liveState.lastThoughtMessageId = msgId;
      this.liveState.liveThought += text;

      const lastItem = this.liveState.timeline[this.liveState.timeline.length - 1];
      if (lastItem && lastItem.type === 'thought' && !isNewThoughtSegment) {
        lastItem.text += text;
      } else {
        this.liveState.timeline.push({
          id: `th_${this.liveState.timeline.length + 1}_${Date.now().toString(36)}`,
          type: 'thought',
          text,
        });
        if (this.liveState.timeline.length > 80) {
          this.liveState.timeline = this.liveState.timeline.slice(-80);
        }
      }

      this.liveState.updatedAt = Date.now();
      this.emit('stream', this.getLiveSnapshot());
      return;
    }

    if (kind === 'plan' && Array.isArray(update.entries)) {
      const parsed = normalizeTodoSteps(update.entries);
      if (parsed) {
        this.liveState.steps = parsed;
        this.liveState.updatedAt = Date.now();
        this.emit('stream', this.getLiveSnapshot());
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const input = update.args || update.rawInput || {};
      const toolName = String(update.name || '').toLowerCase();
      const tcId = update.toolCallId || `tc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const tcStatus = update.status || 'in_progress';

      if (toolName === 'update_steps' || toolName === 'todowrite' || input.steps || input.todos) {
        const parsed = normalizeTodoSteps(input.steps ?? input.todos);
        if (parsed) {
          this.liveState.steps = parsed;
        }
      }

      if (toolName === 'ask_question') {
        if (tcStatus === 'completed' || tcStatus === 'failed') {
          if (this.pendingQuestion) {
            this.pendingQuestion = null;
            this._emittedQuestionId = null;
            this.emit('question_cleared', { kiteSessionId: this.kiteSessionId });
          }
        } else {
          const parsedQuestions = normalizeAskQuestions(input.questions);
          if (parsedQuestions) {
            this.pendingQuestion = {
              id: tcId,
              questions: parsedQuestions,
              createdAt: this.pendingQuestion?.id === tcId ? this.pendingQuestion.createdAt : Date.now(),
            };
            if (tcStatus === 'pending' && this._emittedQuestionId !== tcId) {
              this._emittedQuestionId = tcId;
              this.emit('question_request', {
                kiteSessionId: this.kiteSessionId,
                question: this.pendingQuestion,
              });
            }
          }
        }
      }

      const id = tcId;
      const summary = summarizeAcpToolCall(update);
      const status = tcStatus;
      const existing = this.liveState.toolCalls.find((t) => t.id === id);
      if (existing) {
        if (update.name) existing.name = update.name;
        if (update.kind) existing.kind = update.kind;
        if (summary) existing.title = summary;
        existing.status = status;
      } else {
        this.liveState.toolCalls.push({
          id,
          name: update.name || update.kind || 'tool',
          kind: update.kind || 'other',
          title: summary,
          status,
        });
        if (this.liveState.toolCalls.length > 16) {
          this.liveState.toolCalls = this.liveState.toolCalls.slice(-16);
        }
      }

      const isMetaTool =
        toolName === 'update_steps' || toolName === 'todowrite' || toolName === 'ask_question';
      if (!isMetaTool) {
        const existingTimeline = this.liveState.timeline.find(
          (item) => item.type === 'tool' && item.id === id
        );
        if (existingTimeline) {
          if (update.name) existingTimeline.toolName = update.name;
          if (summary) existingTimeline.title = summary;
          existingTimeline.status = status;
        } else {
          this.liveState.timeline.push({
            id,
            type: 'tool',
            toolName: update.name || update.kind || 'tool',
            title: summary,
            status,
          });
          if (this.liveState.timeline.length > 80) {
            this.liveState.timeline = this.liveState.timeline.slice(-80);
          }
        }
      }

      if (status === 'in_progress' || status === 'pending') {
        this.liveState.liveStep = summary;
      } else if (status === 'completed' || status === 'failed') {
        const stillRunning = [...this.liveState.toolCalls]
          .reverse()
          .find((t) => t.status === 'in_progress' || t.status === 'pending');
        this.liveState.liveStep = stillRunning ? stillRunning.title : '';
      }
      this.liveState.updatedAt = Date.now();
      this.emit('stream', this.getLiveSnapshot());
      return;
    }

    if (kind === 'usage_update') {
      const used = Number(update.used || 0);
      const size = Number(update.size || 0);
      if (used !== this.meta.usageUsed || size !== this.meta.usageSize) {
        this.meta.usageUsed = used;
        this.meta.usageSize = size;
        this.emit('meta_update', {
          kiteSessionId: this.kiteSessionId,
          usageUsed: used,
          usageSize: size,
        });
        if (this.liveState.turnActive) {
          this.emit('stream', this.getLiveSnapshot());
        }
      }
      return;
    }

    if (kind === 'session_info_update') {
      if (typeof update.title === 'string' && update.title.trim()) {
        this.meta.title = update.title.trim();
        this.emit('meta_update', {
          kiteSessionId: this.kiteSessionId,
          title: this.meta.title,
        });
      }
      return;
    }

    if (kind === 'current_mode_update') {
      if (typeof update.currentModeId === 'string' && update.currentModeId) {
        this.meta.mode = update.currentModeId;
        this.emit('meta_update', {
          kiteSessionId: this.kiteSessionId,
          mode: this.meta.mode,
        });
      }
      return;
    }

    if (kind === 'config_option_update' && Array.isArray(update.configOptions)) {
      this.meta.configOptions = update.configOptions;
      const combined = buildCombinedModelId(update.configOptions);
      const modeOpt = update.configOptions.find((c) => c.id === 'mode');
      const patch = { kiteSessionId: this.kiteSessionId };
      if (combined && combined !== this.meta.model) {
        this.meta.model = combined;
        patch.model = combined;
      }
      if (modeOpt?.currentValue && modeOpt.currentValue !== this.meta.mode) {
        this.meta.mode = modeOpt.currentValue;
        patch.mode = this.meta.mode;
      }
      if (patch.model || patch.mode) {
        this.emit('meta_update', patch);
      }
    }
  }

  getLiveSnapshot() {
    return {
      kiteSessionId: this.kiteSessionId,
      turnActive: this.liveState.turnActive,
      liveText: this.liveState.liveText,
      liveThought: this.liveState.liveThought,
      liveStep: this.liveState.liveStep,
      toolCalls: this.liveState.toolCalls.map((t) => ({ ...t })),
      steps: (this.liveState.steps || []).map((s) => ({ ...s })),
      timeline: (this.liveState.timeline || []).map((item) => ({ ...item })),
      usage:
        this.meta.usageSize > 0
          ? { used: this.meta.usageUsed, size: this.meta.usageSize }
          : null,
      ts: Date.now(),
    };
  }

  async sendPrompt(text) {
    if (!this.ready || !this.acpSessionId) {
      throw new Error('ACP session not ready');
    }

    this.liveState = {
      turnActive: true,
      promptText: text,
      liveText: '',
      lastMessageId: null,
      liveThought: '',
      lastThoughtMessageId: null,
      liveStep: '',
      toolCalls: [],
      steps: [],
      timeline: [],
      manualCancel: false,
      updatedAt: Date.now(),
    };
    this.emit('stream', this.getLiveSnapshot());

    try {
      const result = await this.rpc(
        'session/prompt',
        {
          sessionId: this.acpSessionId,
          prompt: [{ type: 'text', text }],
        },
        0 // no timeout: long agent turns can run for minutes
      );

      const responseText = this.liveState.liveText;
      const thoughtText = this.liveState.liveThought;
      const manualCancel = this.liveState.manualCancel;
      const stopReason = result?.stopReason || 'end_turn';
      this.liveState.turnActive = false;
      this.liveState.liveStep = '';
      this.liveState.updatedAt = Date.now();

      this.emit('turn_done', {
        kiteSessionId: this.kiteSessionId,
        acpSessionId: this.acpSessionId,
        promptText: text,
        responseText,
        thoughtText,
        stopReason,
        usage: result?.usage || null,
        pendingQuestion: this.pendingQuestion ? { ...this.pendingQuestion } : null,
        manualCancel: manualCancel || stopReason === 'cancelled',
        error: null,
      });
      return result;
    } catch (err) {
      const responseText = this.liveState.liveText;
      const thoughtText = this.liveState.liveThought;
      const manualCancel = this.liveState.manualCancel;
      this.liveState.turnActive = false;
      this.liveState.liveStep = '';
      this.liveState.updatedAt = Date.now();

      this.emit('turn_done', {
        kiteSessionId: this.kiteSessionId,
        acpSessionId: this.acpSessionId,
        promptText: text,
        responseText,
        thoughtText,
        stopReason: manualCancel ? 'cancelled' : 'error',
        usage: null,
        manualCancel,
        error: err?.message || String(err),
      });
      throw err;
    }
  }

  cancelTurn() {
    if (!this.ready || !this.acpSessionId) return false;
    this.liveState.manualCancel = true;
    this.notify('session/cancel', { sessionId: this.acpSessionId });
    return true;
  }

  async setModel(modelId) {
    if (!this.ready || !this.acpSessionId) {
      throw new Error('ACP session not ready');
    }
    await this.rpc('session/set_model', { sessionId: this.acpSessionId, modelId }, 10000);
    this.meta.model = modelId;
    return modelId;
  }

  async setMode(modeId) {
    if (!this.ready || !this.acpSessionId) {
      throw new Error('ACP session not ready');
    }
    await this.rpc('session/set_mode', { sessionId: this.acpSessionId, modeId }, 10000);
    this.meta.mode = modeId;
    return modeId;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.ready && this.acpSessionId && this.proc) {
      try {
        await this.rpc('session/close', { sessionId: this.acpSessionId }, 1500);
      } catch {
        // ignore close RPC timeout
      }
    }
    for (const [, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error('ACP session closed'));
    }
    this.pending.clear();

    const child = this.proc;
    this.proc = null;
    if (child && !child.killed) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500);
    }
  }

  _handleExit(code, detail = '') {
    const wasActive = this.liveState.turnActive;
    this.ready = false;
    this.proc = null;
    this.liveState.turnActive = false;
    for (const [, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error(`ACP process exited (${code}${detail ? `, ${detail}` : ''})`));
    }
    this.pending.clear();
    if (!this.closed) {
      this.closed = true;
      this.emit('worker_exit', {
        kiteSessionId: this.kiteSessionId,
        code,
        detail,
        wasActive,
      });
    }
  }
}

export class AcpManager extends EventEmitter {
  constructor() {
    super();
    this.workers = new Map(); // kiteSessionId -> AcpWorker
    this.starting = new Map(); // kiteSessionId -> Promise<AcpWorker>
  }

  hasWorker(kiteSessionId) {
    const w = this.workers.get(kiteSessionId);
    return Boolean(w && w.ready && !w.closed);
  }

  getLiveState(kiteSessionId) {
    const w = this.workers.get(kiteSessionId);
    if (!w) return null;
    return w.getLiveSnapshot();
  }

  async openSession({
    kiteSessionId,
    cwd,
    skipPermissions = false,
    resumeConversationId = null,
    modelId = null,
    modeId = null,
  }) {
    const existing = this.workers.get(kiteSessionId);
    if (existing && existing.ready && !existing.closed) {
      return {
        acpSessionId: existing.acpSessionId,
        meta: { ...existing.meta },
      };
    }

    if (this.starting.has(kiteSessionId)) {
      const w = await this.starting.get(kiteSessionId);
      return {
        acpSessionId: w.acpSessionId,
        meta: { ...w.meta },
      };
    }

    const startPromise = (async () => {
      const worker = new AcpWorker({ kiteSessionId, cwd, skipPermissions });
      worker.on('stream', (snap) => this.emit('stream', snap));
      worker.on('turn_done', (evt) => this.emit('turn_done', evt));
      worker.on('meta_update', (evt) => this.emit('meta_update', evt));
      worker.on('permission_request', (evt) => this.emit('permission_request', evt));
      worker.on('question_request', (evt) => this.emit('question_request', evt));
      worker.on('question_cleared', (evt) => this.emit('question_cleared', evt));
      worker.on('worker_exit', (evt) => {
        if (this.workers.get(kiteSessionId) === worker) {
          this.workers.delete(kiteSessionId);
        }
        this.emit('worker_exit', evt);
      });

      this.workers.set(kiteSessionId, worker);
      try {
        await worker.start({ resumeConversationId, modelId, modeId });
        return worker;
      } catch (err) {
        if (this.workers.get(kiteSessionId) === worker) {
          this.workers.delete(kiteSessionId);
        }
        await worker.close().catch(() => {});
        throw err;
      } finally {
        this.starting.delete(kiteSessionId);
      }
    })();

    this.starting.set(kiteSessionId, startPromise);
    const worker = await startPromise;
    return {
      acpSessionId: worker.acpSessionId,
      meta: { ...worker.meta },
    };
  }

  async ensureWorker(session) {
    const existing = this.workers.get(session.id);
    if (existing && existing.ready && !existing.closed) {
      return existing;
    }
    await this.openSession({
      kiteSessionId: session.id,
      cwd: session.cwd,
      skipPermissions: Boolean(session.skipPermissions),
      resumeConversationId: session.conversationId || session.acpSessionId || null,
      modelId: session.model || null,
      modeId: session.mode || null,
    });
    const w = this.workers.get(session.id);
    if (!w) throw new Error('Failed to start ACP worker');
    return w;
  }

  async sendPrompt(session, text) {
    const worker = await this.ensureWorker(session);
    // Fire prompt without blocking the HTTP caller; turn completion flows via 'turn_done' event
    const promptPromise = worker.sendPrompt(text);
    promptPromise.catch((err) => {
      console.error(`[acp:${session.id}] prompt error:`, err?.message || err);
    });
    return {
      acpSessionId: worker.acpSessionId,
      meta: { ...worker.meta },
    };
  }

  cancelTurn(kiteSessionId) {
    const w = this.workers.get(kiteSessionId);
    if (!w) return false;
    return w.cancelTurn();
  }

  async setModel(session, modelId) {
    const worker = await this.ensureWorker(session);
    return worker.setModel(modelId);
  }

  async setMode(session, modeId) {
    const worker = await this.ensureWorker(session);
    return worker.setMode(modeId);
  }

  async closeSession(kiteSessionId) {
    const w = this.workers.get(kiteSessionId);
    this.workers.delete(kiteSessionId);
    if (w) {
      await w.close().catch(() => {});
    }
  }

  async closeAll() {
    const all = Array.from(this.workers.values());
    this.workers.clear();
    await Promise.all(all.map((w) => w.close().catch(() => {})));
  }
}
