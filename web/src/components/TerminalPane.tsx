import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Copy,
  ListTodo,
  Loader2,
  MinusCircle,
  Sparkles,
  Terminal as TerminalIcon,
  X,
  XCircle,
} from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { api, buildWsUrl } from '../api';
import { KITE_THEMES, type ThemeId } from '../themes';
import type {
  LiveToolCall,
  ProcessTimelineItem,
  ScrollInfo,
  SessionArtifact,
  SessionBackend,
  SessionStatus,
  TodoStep,
  WindowTurn,
} from '../types';
import { MarkdownView } from './MarkdownView';
import { ThinkingLoader } from './ThinkingLoader';

export type ConnState = 'connecting' | 'connected' | 'reconnecting' | 'closed';
export type PaneViewMode = 'terminal' | 'reader';

interface TerminalPaneProps {
  sessionId: string;
  sessionBackend?: SessionBackend;
  themeId: ThemeId;
  fontSize?: number;
  viewMode: PaneViewMode;
  sessionStatus?: SessionStatus;
  sessionSummary?: string;
  sessionActivityAt?: number;
  optimisticPrompt?: string | null;
  compactBottomBar?: boolean;
  artifacts?: SessionArtifact[];
  onSelectArtifact?: (artifact: SessionArtifact) => void;
  onOpenLocalHref?: (href: string) => void | Promise<void>;
  onHandoffTerminal?: () => Promise<void>;
  onChangeViewMode: (mode: PaneViewMode) => void;
  onConnStateChange: (state: ConnState) => void;
}

function formatTurnClock(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function ResponseSkeleton({ compact = false }: { compact?: boolean }) {
  return <ThinkingLoader compact={compact} label={compact ? '生成中…' : '思考中…'} />;
}

function buildFallbackTimeline(
  thought?: string,
  toolCalls?: LiveToolCall[]
): ProcessTimelineItem[] {
  const out: ProcessTimelineItem[] = [];
  if (thought && thought.trim()) {
    out.push({ id: 'fallback-thought', type: 'thought', text: thought.trim() });
  }
  for (const tc of toolCalls || []) {
    const n = (tc.name || '').toLowerCase();
    if (n === 'update_steps' || n === 'todowrite' || n === 'ask_question') continue;
    out.push({
      id: tc.id,
      type: 'tool',
      toolName: tc.name,
      title: tc.title || tc.name,
      status: tc.status,
    });
  }
  return out;
}

function timelineWeight(items: ProcessTimelineItem[]): number {
  let w = 0;
  for (const item of items) {
    if (item.type === 'thought') {
      w += (item.text || '').trim().length;
    } else {
      w += 24;
    }
  }
  return w;
}

function ProcessTimeline({
  items,
  expanded,
  onToggle,
  isActive = false,
  isWaitingApproval = false,
  hasAnswer = false,
  showSpinner = false,
}: {
  items: ProcessTimelineItem[];
  expanded: boolean;
  onToggle: () => void;
  isActive?: boolean;
  isWaitingApproval?: boolean;
  hasAnswer?: boolean;
  showSpinner?: boolean;
}) {
  const cleanItems = items.filter((item) =>
    item.type === 'thought' ? Boolean(item.text?.trim()) : true
  );
  if (cleanItems.length === 0) return null;

  const toolItems = cleanItems.filter((item) => item.type === 'tool');
  const hasThought = cleanItems.some((item) => item.type === 'thought');
  const runningTool = [...toolItems]
    .reverse()
    .find((item) => item.status === 'in_progress' || item.status === 'pending');
  const isBusy = isActive && (Boolean(runningTool) || isWaitingApproval || !hasAnswer);

  let label: string;
  if (isWaitingApproval && runningTool) {
    label = `等待审批 · ${runningTool.title || runningTool.toolName || 'tool'}`;
  } else if (isActive && runningTool) {
    label = `执行中 · ${runningTool.title || runningTool.toolName || 'tool'}`;
  } else if (isActive && !hasAnswer) {
    label = toolItems.length > 0 ? `思考中 · 已执行 ${toolItems.length} 步` : '思考中…';
  } else if (hasThought && toolItems.length > 0) {
    label = `思考与执行 · ${toolItems.length} 步`;
  } else if (hasThought) {
    label = '思考过程';
  } else {
    label = `执行过程 · ${toolItems.length} 步`;
  }

  return (
    <div className="mb-2.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="inline-flex max-w-full items-center gap-1.5 rounded-lg py-1 pr-1.5 text-[13px] transition-opacity active:opacity-60"
        style={{
          color: isBusy ? 'var(--kite-text-secondary)' : 'var(--kite-muted)',
        }}
      >
        {isBusy && showSpinner ? (
          <Loader2
            className="h-3.5 w-3.5 shrink-0 animate-spin"
            style={{ color: 'var(--kite-accent)' }}
          />
        ) : (
          <Sparkles className="h-3.5 w-3.5 shrink-0 opacity-80" />
        )}
        <span className="truncate font-medium">{label}</span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
        )}
      </button>

      {expanded && (
        <div
          className="mt-1.5 space-y-2.5 border-l-2 py-0.5 pl-3.5"
          style={{ borderColor: 'var(--kite-border-strong)' }}
        >
          {cleanItems.map((item) => {
            if (item.type === 'thought') {
              return (
                <div
                  key={item.id}
                  className="whitespace-pre-wrap break-words text-[13px] leading-[1.65]"
                  style={{ color: 'var(--kite-text-secondary)' }}
                >
                  {item.text?.trim()}
                </div>
              );
            }
            const isDone = item.status === 'completed';
            const isFailed = item.status === 'failed';
            return (
              <div
                key={item.id}
                className="flex max-w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--kite-surface)',
                  color: isDone ? 'var(--kite-muted)' : 'var(--kite-text)',
                }}
              >
                {isDone ? (
                  <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-green)' }} />
                ) : isFailed ? (
                  <XCircle className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-danger)' }} />
                ) : (
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: 'var(--kite-accent)' }}
                    />
                  </span>
                )}
                <span className="truncate font-mono text-[11.5px]">
                  {item.title || item.toolName || 'tool'}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function isTodoStepFinished(status: string): boolean {
  return status === 'done' || status === 'completed' || status === 'skipped';
}

function StepStatusIcon({ status }: { status: string }) {
  if (status === 'done' || status === 'completed') {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-green)' }} />;
  }
  if (status === 'in_progress' || status === 'running') {
    return (
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        <span
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: 'var(--kite-accent)' }}
        />
      </span>
    );
  }
  if (status === 'failed') {
    return <XCircle className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-danger)' }} />;
  }
  if (status === 'skipped') {
    return <MinusCircle className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-muted)' }} />;
  }
  return <Circle className="h-3.5 w-3.5 shrink-0 opacity-60" style={{ color: 'var(--kite-muted)' }} />;
}

function TodoChecklistBlock({
  steps,
  expanded,
  onToggle,
  onDismiss,
  showSpinner = false,
}: {
  steps: TodoStep[];
  expanded: boolean;
  onToggle: () => void;
  onDismiss?: () => void;
  showSpinner?: boolean;
}) {
  if (!steps || steps.length === 0) return null;
  const doneCount = steps.filter((s) => isTodoStepFinished(s.status)).length;
  const activeStep = steps.find((s) => s.status === 'in_progress' || s.status === 'running');
  const allDone = doneCount === steps.length;
  const pct = Math.round((doneCount / steps.length) * 100);

  return (
    <div
      className="mx-auto max-w-2xl overflow-hidden rounded-xl border"
      style={{
        backgroundColor: 'var(--kite-surface)',
        borderColor: 'var(--kite-border-strong)',
      }}
    >
      {/* Thin top progress line */}
      <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--kite-border)' }}>
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            backgroundColor: allDone ? 'var(--kite-green)' : 'var(--kite-accent)',
          }}
        />
      </div>

      {expanded && (
        <ul
          className="max-h-[26vh] space-y-1.5 overflow-y-auto border-b px-3 py-2.5"
          style={{ borderColor: 'var(--kite-border)' }}
        >
          {steps.map((step, i) => {
            const isDone = isTodoStepFinished(step.status);
            const isActive = step.status === 'in_progress' || step.status === 'running';
            return (
              <li
                key={`${i}-${step.title}`}
                className="flex items-start gap-2 text-[12.5px] leading-snug"
              >
                <span className="mt-0.5">
                  <StepStatusIcon status={step.status} />
                </span>
                <span
                  className={
                    isDone ? 'line-through opacity-60' : isActive ? 'font-medium' : 'opacity-85'
                  }
                  style={{ color: isActive ? 'var(--kite-text)' : 'var(--kite-text-secondary)' }}
                >
                  {step.title}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex items-center gap-1 px-2.5 py-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left active:opacity-70"
        >
          {allDone ? (
            <CheckCircle2
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--kite-green)' }}
            />
          ) : showSpinner ? (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin"
              style={{ color: 'var(--kite-accent)' }}
            />
          ) : (
            <ListTodo className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-accent)' }} />
          )}

          <span
            className="min-w-0 flex-1 truncate text-[12.5px] font-medium"
            style={{ color: 'var(--kite-text)' }}
          >
            {activeStep ? activeStep.title : allDone ? '任务清单已全部完成' : '任务进度'}
          </span>

          <span
            className="shrink-0 font-mono text-[11px] tabular-nums"
            style={{ color: allDone ? 'var(--kite-green)' : 'var(--kite-muted)' }}
          >
            {doneCount}/{steps.length}
          </span>

          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-muted)' }} />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-muted)' }} />
          )}
        </button>

        {allDone && onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md active:opacity-60"
            style={{ color: 'var(--kite-muted)' }}
            title="收起已完成清单"
            aria-label="收起已完成清单"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

export function TerminalPane({
  sessionId,
  sessionBackend = 'tmux',
  themeId,
  fontSize = 13,
  viewMode,
  sessionStatus = 'idle',
  sessionActivityAt = 0,
  optimisticPrompt = null,
  compactBottomBar = false,
  artifacts = [],
  onSelectArtifact,
  onOpenLocalHref,
  onHandoffTerminal,
  onChangeViewMode,
  onConnStateChange,
}: TerminalPaneProps) {
  const isAcp = sessionBackend === 'acp';
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const readerScrollRef = useRef<HTMLDivElement | null>(null);
  const turnRefs = useRef<Map<string, HTMLElement>>(new Map());
  const railRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const scrubThrottleRef = useRef<number>(0);
  const lastSentSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  const pendingJumpTurnIdRef = useRef<string | null>(null);
  const hasNewOutputRef = useRef<boolean>(true);
  const viewModeRef = useRef<PaneViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const fontSizeRef = useRef<number>(fontSize);
  fontSizeRef.current = fontSize;
  const scrollInfoRef = useRef<ScrollInfo>({
    inCopyMode: false,
    scrollPosition: 0,
    historySize: 0,
    paneHeight: 24,
  });
  const turnsCountRef = useRef<number>(0);
  const onChangeViewModeRef = useRef(onChangeViewMode);
  onChangeViewModeRef.current = onChangeViewMode;

  const [turns, setTurns] = useState<WindowTurn[]>([]);
  const [turnsLoaded, setTurnsLoaded] = useState(false);
  const [liveStreamText, setLiveStreamText] = useState<string>('');
  const [liveStreamThought, setLiveStreamThought] = useState<string>('');
  const [liveToolCalls, setLiveToolCalls] = useState<LiveToolCall[]>([]);
  const [liveTimeline, setLiveTimeline] = useState<ProcessTimelineItem[]>([]);
  const [liveSteps, setLiveSteps] = useState<TodoStep[]>([]);
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [bottomTodoExpanded, setBottomTodoExpanded] = useState(false);
  const [dismissedTodoKey, setDismissedTodoKey] = useState<string | null>(null);
  const sawLiveIncompleteTodoRef = useRef<boolean>(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  // Lazy-connect PTY stream: ACP sessions never need PTY; tmux sessions skip PTY in Reader mode!
  const [ptyActive, setPtyActive] = useState<boolean>(!isAcp && viewMode === 'terminal');
  const readerAtBottomRef = useRef<boolean>(true);
  const suppressResizeScrollUntilRef = useRef<number>(0);
  const readerWsRef = useRef<WebSocket | null>(null);
  const [scrollInfo, setScrollInfo] = useState<ScrollInfo>({
    inCopyMode: false,
    scrollPosition: 0,
    historySize: 0,
    paneHeight: 24,
  });
  const [readerActiveIndex, setReaderActiveIndex] = useState<number>(0);
  const [readerAtBottom, setReaderAtBottom] = useState<boolean>(true);
  const [previewTurn, setPreviewTurn] = useState<WindowTurn | null>(null);
  const [scrubbingIndex, setScrubbingIndex] = useState<number | null>(null);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const hideTurnPreview = useCallback(() => {
    if (previewTimerRef.current) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewTurn(null);
  }, []);

  const showTurnPreview = useCallback((turn: WindowTurn, autoHideMs: number | null = 450) => {
    setPreviewTurn(turn);
    if (previewTimerRef.current) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (autoHideMs !== null) {
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        setPreviewTurn(null);
      }, autoHideMs);
    }
  }, []);

  const lastRailTouchAtRef = useRef<number>(0);

  const scrollReaderToTurn = useCallback((turnId: string, smooth = true) => {
    const el = turnRefs.current.get(turnId);
    if (el) {
      el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    }
  }, []);

  const jumpToTurn = useCallback(
    (turn: WindowTurn, previewMs: number | null = 450) => {
      if (previewMs === 0) {
        hideTurnPreview();
      } else {
        showTurnPreview(turn, previewMs);
      }

      if (viewMode === 'reader') {
        scrollReaderToTurn(turn.id, true);
        return;
      }

      // If turn still exists in tmux scrollback, scroll live tmux directly
      if (turn.lineIndex !== null && scrollInfo.historySize > 0) {
        sendWs({ type: 'scroll_to', lineIndex: turn.lineIndex });
        return;
      }

      // If agy cleared tmux scrollback (historySize === 0) and we have full transcript text,
      // seamlessly open the native scrollable full-answer reader jumped to this turn
      if (turn.answer || turn.fullPrompt) {
        pendingJumpTurnIdRef.current = turn.id;
        onChangeViewMode('reader');
      } else if (turn.lineIndex !== null) {
        sendWs({ type: 'scroll_to', lineIndex: turn.lineIndex });
      }
    },
    [
      viewMode,
      scrollInfo.historySize,
      sendWs,
      showTurnPreview,
      hideTurnPreview,
      scrollReaderToTurn,
      onChangeViewMode,
    ]
  );

  const scrollToBottom = useCallback(() => {
    if (viewMode === 'reader') {
      const scroller = readerScrollRef.current;
      if (scroller) {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
      }
      setPreviewTurn(null);
      return;
    }
    sendWs({ type: 'scroll_bottom' });
    setPreviewTurn(null);
  }, [viewMode, sendWs]);

  // Manage lazy PTY lifecycle: ACP never spawns PTY; tmux connects immediately in terminal mode & releases after 6s in reader
  useEffect(() => {
    if (isAcp) {
      setPtyActive(false);
      onConnStateChange('connected');
      return;
    }
    if (viewMode === 'terminal') {
      setPtyActive(true);
      return;
    }
    if (!ptyActive) {
      onConnStateChange('connected');
      return;
    }
    const timer = window.setTimeout(() => {
      setPtyActive(false);
      onConnStateChange('connected');
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [isAcp, viewMode, ptyActive, onConnStateChange]);

  // Lightweight Reader data loader (HTTP GET /turns triggered on open, activity updates, or turn_done)
  const fetchReaderTurns = useCallback(async () => {
    try {
      const data = await api.getTurns(sessionId);
      if (Array.isArray(data.turns)) {
        turnsCountRef.current = data.turns.length;
        setTurns(data.turns);
      }
      if (data.liveState?.turnActive) {
        if (typeof data.liveState.liveText === 'string') {
          setLiveStreamText(data.liveState.liveText);
        }
        if (typeof data.liveState.liveThought === 'string') {
          setLiveStreamThought(data.liveState.liveThought);
        }
        if (Array.isArray(data.liveState.toolCalls)) {
          setLiveToolCalls(data.liveState.toolCalls);
        }
        if (Array.isArray(data.liveState.timeline)) {
          setLiveTimeline(data.liveState.timeline);
        }
        if (Array.isArray(data.liveState.steps)) {
          setLiveSteps(data.liveState.steps);
        }
      }
      if (data.scrollInfo) {
        const nextScroll = {
          inCopyMode: Boolean(data.scrollInfo.inCopyMode),
          scrollPosition: Number(data.scrollInfo.scrollPosition || 0),
          historySize: Number(data.scrollInfo.historySize || 0),
          paneHeight: Number(data.scrollInfo.paneHeight || 24),
        };
        scrollInfoRef.current = nextScroll;
        setScrollInfo(nextScroll);
      }
      setTurnsLoaded(true);
    } catch {
      setTurnsLoaded(true);
    }
  }, [sessionId]);

  useEffect(() => {
    if (viewMode !== 'reader') return;
    fetchReaderTurns();
  }, [viewMode, sessionActivityAt, sessionStatus, fetchReaderTurns]);

  // Periodic HTTP turns polling is ONLY needed for legacy tmux sessions; ACP pushes turn_done over WS
  useEffect(() => {
    if (isAcp || viewMode !== 'reader' || sessionStatus !== 'running') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchReaderTurns();
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [isAcp, viewMode, sessionStatus, fetchReaderTurns]);

  // Reset per-session live buffers & collapsed thought state when switching sessions
  useEffect(() => {
    setLiveStreamText('');
    setLiveStreamThought('');
    setLiveToolCalls([]);
    setLiveTimeline([]);
    setLiveSteps([]);
    setExpandedThoughts({});
    setBottomTodoExpanded(false);
    setDismissedTodoKey(null);
    sawLiveIncompleteTodoRef.current = false;
  }, [sessionId]);

  // Collapse bottom Todo bar automatically when a queue/approval/question drawer opens below
  useEffect(() => {
    if (compactBottomBar) {
      setBottomTodoExpanded(false);
    }
  }, [compactBottomBar]);

  const toggleThought = useCallback((key: string) => {
    setExpandedThoughts((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // Clear live stream buffers once session settles to idle/exited (preserve during waiting_approval)
  useEffect(() => {
    if (sessionStatus !== 'running' && sessionStatus !== 'waiting_approval') {
      setLiveStreamText('');
      setLiveStreamThought('');
      setLiveToolCalls([]);
      setLiveTimeline([]);
      setLiveSteps([]);
    }
  }, [sessionStatus]);

  // Real-time streaming WebSocket in Reader mode:
  // - ACP sessions: stays persistently connected in Reader mode (never tears down on status transitions!)
  // - Legacy tmux sessions: connects while running/waiting_approval (220ms capture-pane delta)
  const activePromptForStream = useMemo(() => {
    if (optimisticPrompt) return optimisticPrompt;
    const last = turns[turns.length - 1];
    return last?.fullPrompt || last?.prompt || '';
  }, [optimisticPrompt, turns]);

  const isTurnActive = sessionStatus === 'running' || sessionStatus === 'waiting_approval';
  const shouldConnectReaderWs = viewMode === 'reader' && (isAcp || isTurnActive);

  useEffect(() => {
    if (!shouldConnectReaderWs) {
      if (readerWsRef.current) {
        try {
          readerWsRef.current.close();
        } catch {
          // ignore
        }
        readerWsRef.current = null;
      }
      if (!isAcp) {
        setLiveStreamText('');
        setLiveStreamThought('');
        setLiveToolCalls([]);
        setLiveTimeline([]);
        setLiveSteps([]);
      }
      return;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(
        buildWsUrl(
          `/ws/reader/${sessionId}`,
          isAcp ? {} : { prompt: activePromptForStream.slice(0, 80) }
        )
      );
      readerWsRef.current = ws;

      ws.onopen = () => {
        if (isAcp) onConnStateChange('connected');
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'live_delta') {
            if (typeof msg.liveText === 'string') {
              setLiveStreamText(msg.liveText);
            }
            if (typeof msg.liveThought === 'string') {
              setLiveStreamThought(msg.liveThought);
            }
            if (Array.isArray(msg.toolCalls)) {
              setLiveToolCalls(msg.toolCalls);
            }
            if (Array.isArray(msg.timeline)) {
              setLiveTimeline(msg.timeline);
            }
            if (Array.isArray(msg.steps)) {
              setLiveSteps(msg.steps);
            }
          } else if (msg.type === 'turn_done') {
            fetchReaderTurns();
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (readerWsRef.current === ws) readerWsRef.current = null;
        if (!disposed && isAcp) {
          reconnectTimer = window.setTimeout(connect, 1800);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      const ws = readerWsRef.current;
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        readerWsRef.current = null;
      }
    };
  }, [sessionId, isAcp, shouldConnectReaderWs, fetchReaderTurns, onConnStateChange]);

  // Update stream matcher prompt for legacy tmux sessions if latest turn arrives mid-stream
  useEffect(() => {
    if (isAcp) return;
    const ws = readerWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && activePromptForStream) {
      ws.send(JSON.stringify({ type: 'set_prompt', prompt: activePromptForStream.slice(0, 80) }));
    }
  }, [isAcp, activePromptForStream]);

  // Pin Reader bottom rock-solid when ComposerBar grows on newline, queue opens, or iOS keyboard resizes.
  // Prevents chat jitter and false "back to bottom" button popups when typing multiline input.
  useEffect(() => {
    if (viewMode !== 'reader') return;
    const scroller = readerScrollRef.current;
    if (!scroller) return;

    let prevClientHeight = scroller.clientHeight;
    const handleHeightChange = () => {
      const nextHeight = scroller.clientHeight;
      const dh = prevClientHeight - nextHeight;
      prevClientHeight = nextHeight;
      if (Math.abs(dh) < 1) return;

      suppressResizeScrollUntilRef.current = performance.now() + 180;
      if (readerAtBottomRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      } else if (dh > 0) {
        // Keep the bottom-most visible line anchored when viewport shrinks (e.g. textarea grows)
        scroller.scrollTop = Math.max(0, scroller.scrollTop + dh);
      }
    };

    const ro = new ResizeObserver(handleHeightChange);
    ro.observe(scroller);

    const vv = window.visualViewport;
    const onViewportResize = () => {
      if (readerAtBottomRef.current && readerScrollRef.current) {
        suppressResizeScrollUntilRef.current = performance.now() + 180;
        requestAnimationFrame(() => {
          if (readerScrollRef.current && readerAtBottomRef.current) {
            readerScrollRef.current.scrollTop = readerScrollRef.current.scrollHeight;
          }
        });
      }
    };
    vv?.addEventListener('resize', onViewportResize);

    return () => {
      ro.disconnect();
      vv?.removeEventListener('resize', onViewportResize);
    };
  }, [viewMode]);

  const dismissSoftKeyboard = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
      active.blur();
    }
  }, []);

  // Keep Reader scrolled to bottom when new turns or live streaming tokens arrive and user was at bottom
  useEffect(() => {
    if (viewMode !== 'reader') return;
    if (pendingJumpTurnIdRef.current) {
      requestAnimationFrame(() => {
        if (pendingJumpTurnIdRef.current) {
          scrollReaderToTurn(pendingJumpTurnIdRef.current, false);
          pendingJumpTurnIdRef.current = null;
        }
      });
      return;
    }
    if (readerAtBottomRef.current && readerScrollRef.current) {
      requestAnimationFrame(() => {
        if (readerScrollRef.current && readerAtBottomRef.current) {
          readerScrollRef.current.scrollTop = readerScrollRef.current.scrollHeight;
        }
      });
    }
  }, [
    viewMode,
    turns,
    liveStreamText,
    liveStreamThought,
    liveToolCalls,
    liveTimeline,
    optimisticPrompt,
    sessionStatus,
    scrollReaderToTurn,
  ]);

  // Re-fit xterm cleanly whenever returning from hidden Reader mode to Terminal mode
  useEffect(() => {
    if (viewMode === 'terminal' && fitRef.current && termRef.current) {
      requestAnimationFrame(() => {
        try {
          fitRef.current?.fit();
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN && termRef.current) {
            ws.send(
              JSON.stringify({
                type: 'resize',
                cols: termRef.current.cols,
                rows: termRef.current.rows,
              })
            );
          }
        } catch {
          // ignore
        }
      });
    }
  }, [viewMode]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = KITE_THEMES[themeId].xterm;
    }
  }, [themeId]);

  useEffect(() => {
    if (termRef.current && fitRef.current) {
      termRef.current.options.fontSize = fontSize;
      try {
        fitRef.current.fit();
      } catch {
        // ignore
      }
    }
  }, [fontSize]);

  useEffect(() => {
    if (!ptyActive) return;
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize,
      fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
      lineHeight: 1.25,
      scrollback: 10000,
      convertEol: false,
      allowProposedApi: true,
      theme: KITE_THEMES[themeId].xterm,
    });

    const fitAddon = new FitAddon();
    const linksAddon = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(linksAddon);
    term.open(container);

    termRef.current = term;
    fitRef.current = fitAddon;

    let resizeDebounceTimer: number | null = null;
    const safeFit = (force = false) => {
      try {
        // Avoid sending transient PTY resizes while iOS soft keyboard is open in ComposerBar,
        // which otherwise causes agy to emit ED3 (\x1b[3J) and wipe tmux scrollback.
        const activeTag = document.activeElement?.tagName;
        const isTypingInInput = activeTag === 'TEXTAREA' || activeTag === 'INPUT';
        fitAddon.fit();

        const cols = term.cols;
        const rows = term.rows;
        if (!force && isTypingInInput && cols === lastSentSizeRef.current.cols) {
          return;
        }
        if (
          !force &&
          cols === lastSentSizeRef.current.cols &&
          rows === lastSentSizeRef.current.rows
        ) {
          return;
        }

        if (resizeDebounceTimer) window.clearTimeout(resizeDebounceTimer);
        resizeDebounceTimer = window.setTimeout(() => {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
            ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
          }
        }, force ? 0 : 180);
      } catch {
        // ignore if hidden
      }
    };

    requestAnimationFrame(() => safeFit(true));

    let disposed = false;
    let reconnectAttempt = 0;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let turnsTimer: number | null = null;
    let receivedSnapshot = false;

    const requestTurns = (force = false) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (!force) {
        if (document.visibilityState !== 'visible') return;
        if (!hasNewOutputRef.current && viewModeRef.current !== 'reader') return;
      }
      hasNewOutputRef.current = false;
      ws.send(JSON.stringify({ type: 'get_turns', force }));
    };

    const connect = (isReconnect = false) => {
      if (disposed) return;
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // ignore
        }
      }

      onConnStateChange(isReconnect ? 'reconnecting' : 'connecting');
      const cols = term.cols || 80;
      const rows = term.rows || 30;
      lastSentSizeRef.current = { cols, rows };
      const ws = new WebSocket(buildWsUrl(`/ws/terminal/${sessionId}`, { cols, rows }));
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        reconnectAttempt = 0;
        receivedSnapshot = false;
        onConnStateChange('connected');
        safeFit(true);
        hasNewOutputRef.current = true;
        requestTurns(true);

        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15000);

        if (turnsTimer) window.clearInterval(turnsTimer);
        turnsTimer = window.setInterval(() => requestTurns(false), 4000);
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'snapshot' && typeof msg.data === 'string') {
            if (!receivedSnapshot) {
              term.reset();
              term.write(msg.data.replace(/\n/g, '\r\n'));
              receivedSnapshot = true;
              hasNewOutputRef.current = true;
            }
          } else if (msg.type === 'output' && typeof msg.data === 'string') {
            term.write(msg.data);
            hasNewOutputRef.current = true;
          } else if (msg.type === 'scroll_state') {
            const nextScroll = {
              inCopyMode: Boolean(msg.inCopyMode),
              scrollPosition: Number(msg.scrollPosition || 0),
              historySize: Number(msg.historySize || 0),
              paneHeight: Number(msg.paneHeight || 24),
            };
            scrollInfoRef.current = nextScroll;
            setScrollInfo(nextScroll);
          } else if (msg.type === 'turns') {
            if (Array.isArray(msg.turns)) {
              turnsCountRef.current = msg.turns.length;
              setTurns(msg.turns);
            }
            if (msg.scrollInfo) {
              const nextScroll = {
                inCopyMode: Boolean(msg.scrollInfo.inCopyMode),
                scrollPosition: Number(msg.scrollInfo.scrollPosition || 0),
                historySize: Number(msg.scrollInfo.historySize || 0),
                paneHeight: Number(msg.scrollInfo.paneHeight || 24),
              };
              scrollInfoRef.current = nextScroll;
              setScrollInfo(nextScroll);
            }
          } else if (msg.type === 'exit') {
            onConnStateChange('closed');
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        if (pingTimer) window.clearInterval(pingTimer);
        if (turnsTimer) window.clearInterval(turnsTimer);
        onConnStateChange('reconnecting');
        const delay = Math.min(3500, 350 * Math.pow(1.6, reconnectAttempt));
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(() => connect(true), delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const dataDisposable = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    connect(false);

    // Touch-drag vertical scrolling with rAF coalescing + iOS exponential inertial decay
    let touchActive = false;
    let isVerticalScroll = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let accumY = 0;
    let lastTime = 0;
    let velocity = 0;
    let pendingScrollLines = 0;
    let lastFlushAt = 0;
    let flushTimer: number | null = null;
    let momentumRaf: number | null = null;

    const getLinePx = () => Math.max(12, Math.round(fontSizeRef.current * 1.32));

    const flushPendingScroll = (force = false) => {
      if (pendingScrollLines === 0) return;
      const now = performance.now();
      const elapsed = now - lastFlushAt;
      if (!force && elapsed < 32) {
        if (flushTimer === null) {
          flushTimer = window.setTimeout(() => {
            flushTimer = null;
            flushPendingScroll(true);
          }, 32 - elapsed);
        }
        return;
      }
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      const delta = pendingScrollLines;
      pendingScrollLines = 0;
      lastFlushAt = now;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'scroll', delta }));
      }
    };

    const queueScrollLines = (delta: number, immediate = false) => {
      if (delta === 0) return;
      pendingScrollLines += delta;
      flushPendingScroll(immediate);
    };

    const stopMomentum = () => {
      if (momentumRaf !== null) {
        window.cancelAnimationFrame(momentumRaf);
        momentumRaf = null;
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (railRef.current && railRef.current.contains(e.target as Node)) return;
      stopMomentum();
      const t = e.touches[0];
      touchActive = true;
      isVerticalScroll = false;
      startX = t.clientX;
      startY = t.clientY;
      lastY = t.clientY;
      accumY = 0;
      lastTime = performance.now();
      velocity = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!touchActive || e.touches.length !== 1) return;
      const t = e.touches[0];
      const totalDx = t.clientX - startX;
      const totalDy = t.clientY - startY;

      if (!isVerticalScroll) {
        if (Math.abs(totalDy) > 7 && Math.abs(totalDy) >= Math.abs(totalDx) * 1.2) {
          isVerticalScroll = true;
        } else if (Math.abs(totalDx) > 10) {
          touchActive = false;
          return;
        } else {
          return;
        }
      }

      e.preventDefault();
      const now = performance.now();
      const dy = t.clientY - lastY;
      const dt = Math.max(8, now - lastTime);
      velocity = 0.7 * (dy / dt) + 0.3 * velocity;
      lastY = t.clientY;
      lastTime = now;

      // If agy wiped tmux scrollback (historySize === 0) and user deliberately pulls down
      // to read older replies, seamlessly switch to the 60fps native Reader view.
      if (
        totalDy > 96 &&
        scrollInfoRef.current.historySize <= 0 &&
        turnsCountRef.current > 0
      ) {
        touchActive = false;
        stopMomentum();
        onChangeViewModeRef.current('reader');
        return;
      }

      const linePx = getLinePx();
      accumY += dy;
      const lineSteps = Math.trunc(accumY / linePx);
      if (lineSteps !== 0) {
        accumY -= lineSteps * linePx;
        queueScrollLines(-lineSteps, false);
      }
    };

    const onTouchEnd = () => {
      if (!touchActive) return;
      touchActive = false;
      if (!isVerticalScroll) return;

      flushPendingScroll(true);

      if (Math.abs(velocity) > 0.32 && scrollInfoRef.current.historySize > 0) {
        let v = Math.max(-3.2, Math.min(3.2, velocity)); // px / ms
        let prevTs = performance.now();
        let residualPx = 0;

        const step = (ts: number) => {
          if (disposed) return;
          const dt = Math.min(40, Math.max(8, ts - prevTs));
          prevTs = ts;
          // Smooth iOS-like exponential deceleration
          v *= Math.pow(0.92, dt / 16.67);
          if (Math.abs(v) < 0.08) {
            flushPendingScroll(true);
            momentumRaf = null;
            return;
          }
          residualPx += v * dt;
          const linePx = getLinePx();
          const lines = Math.trunc(residualPx / linePx);
          if (lines !== 0) {
            residualPx -= lines * linePx;
            queueScrollLines(-lines, false);
          }
          momentumRaf = window.requestAnimationFrame(step);
        };
        momentumRaf = window.requestAnimationFrame(step);
      }
    };

    // Desktop mouse-wheel -> coalesced tmux scrollback
    let wheelAccum = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      wheelAccum += e.deltaY;
      const lines = Math.trunc(wheelAccum / 24);
      if (lines !== 0) {
        wheelAccum -= lines * 24;
        queueScrollLines(lines, false);
      }
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', onTouchEnd, { passive: true });
    container.addEventListener('wheel', onWheel, { passive: false });

    const handleResume = () => {
      if (document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        reconnectAttempt = 0;
        connect(true);
      } else {
        safeFit(false);
        hasNewOutputRef.current = true;
        requestTurns(true);
      }
    };

    const handleResize = () => safeFit(false);
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);
    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('online', handleResume);
    window.addEventListener('pageshow', handleResume);

    return () => {
      disposed = true;
      stopMomentum();
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      if (resizeDebounceTimer) window.clearTimeout(resizeDebounceTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      if (turnsTimer) window.clearInterval(turnsTimer);
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchEnd);
      container.removeEventListener('wheel', onWheel);
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('online', handleResume);
      window.removeEventListener('pageshow', handleResume);
      dataDisposable.dispose();
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [sessionId, ptyActive]);

  // Only show right-side jump bars for turns that actually have answer/process content (or live streaming prose)
  const visibleTurns = useMemo(() => {
    const answered = turns.filter((t, idx) => {
      if (
        Boolean(
          t.answer?.trim() ||
            t.preview?.trim() ||
            t.thought?.trim() ||
            (t.timeline && t.timeline.length > 0)
        )
      ) {
        return true;
      }
      const isLast = idx === turns.length - 1;
      return (
        isLast &&
        isTurnActive &&
        Boolean(liveStreamText.trim() || liveStreamThought.trim() || liveTimeline.length > 0)
      );
    });
    return answered.slice(-24);
  }, [turns, isTurnActive, liveStreamText, liveStreamThought, liveTimeline]);

  const activeTurnIndex = useMemo(() => {
    if (scrubbingIndex !== null) return scrubbingIndex;
    if (visibleTurns.length === 0) return -1;
    if (viewMode === 'reader') {
      return Math.min(visibleTurns.length - 1, Math.max(0, readerActiveIndex));
    }
    if (!scrollInfo.inCopyMode || scrollInfo.scrollPosition <= 0) {
      return visibleTurns.length - 1;
    }
    const currentTopLine = Math.max(0, scrollInfo.historySize - scrollInfo.scrollPosition);
    let best = 0;
    for (let i = 0; i < visibleTurns.length; i++) {
      const li = visibleTurns[i].lineIndex;
      if (li !== null && li <= currentTopLine + 4) {
        best = i;
      }
    }
    return best;
  }, [visibleTurns, viewMode, readerActiveIndex, scrollInfo, scrubbingIndex]);

  const handleReaderScroll = () => {
    const scroller = readerScrollRef.current;
    if (!scroller) return;

    // Ignore transient scroll events caused by textarea newline height growth or keyboard animation
    if (performance.now() < suppressResizeScrollUntilRef.current && readerAtBottomRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }

    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const atBottom = distFromBottom < 56;
    readerAtBottomRef.current = atBottom;
    setReaderAtBottom(atBottom);

    if (visibleTurns.length === 0) return;
    const scrollerTop = scroller.getBoundingClientRect().top;
    let best = 0;
    for (let i = 0; i < visibleTurns.length; i++) {
      const el = turnRefs.current.get(visibleTurns[i].id);
      if (!el) continue;
      if (el.getBoundingClientRect().top - scrollerTop <= 64) {
        best = i;
      }
    }
    setReaderActiveIndex(best);
  };

  const handleRailScrub = (clientY: number, immediate = false) => {
    const rail = railRef.current;
    if (!rail || visibleTurns.length === 0) return;
    const rect = rail.getBoundingClientRect();
    const rel = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    const idx = Math.min(
      visibleTurns.length - 1,
      Math.max(0, Math.floor(rel * visibleTurns.length))
    );
    setScrubbingIndex(idx);
    const turn = visibleTurns[idx];
    if (!turn) return;

    showTurnPreview(turn, null);
    const now = performance.now();
    if (immediate || now - scrubThrottleRef.current > 75) {
      scrubThrottleRef.current = now;
      if (viewMode === 'reader') {
        scrollReaderToTurn(turn.id, false);
      } else if (turn.lineIndex !== null && scrollInfo.historySize > 0) {
        sendWs({ type: 'scroll_to', lineIndex: turn.lineIndex });
      }
    }
  };

  const showOptimisticTurn = useMemo(() => {
    const opt = (optimisticPrompt || '').trim();
    if (!opt) return false;
    const last = turns[turns.length - 1];
    if (!last) return true;
    const lastPrompt = (last.fullPrompt || last.prompt || '').replace(/\s+/g, ' ').trim();
    const optNorm = opt.replace(/\s+/g, ' ').trim();
    if (lastPrompt && (lastPrompt.includes(optNorm.slice(0, 24)) || optNorm.includes(lastPrompt.slice(0, 24)))) {
      return false;
    }
    return true;
  }, [optimisticPrompt, turns]);

  // Unified Bottom Todo + Single-Loading Priority Coordinator:
  // Strict priority order (at most ONE spinning loader on screen at any time):
  //   1. 'todo'     -> Active incomplete Todo checklist at bottom
  //   2. 'process'  -> Active ProcessTimeline (thinking / running tool)
  //   3. 'skeleton' -> Fallback "思考中…" loader (pre-first-token or prose streaming)
  //   4. 'none'     -> Idle / settled
  const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const bottomTodoSteps = showOptimisticTurn
    ? liveSteps.length > 0
      ? liveSteps
      : null
    : isTurnActive && liveSteps.length > 0
      ? liveSteps
      : lastTurn?.steps && lastTurn.steps.length > 0
        ? lastTurn.steps
        : null;
  const todoTurnId = showOptimisticTurn ? 'live' : lastTurn?.id || 'live';
  const todoAllDone = Boolean(
    bottomTodoSteps &&
      bottomTodoSteps.length > 0 &&
      bottomTodoSteps.every((s) => isTodoStepFinished(s.status))
  );
  if (bottomTodoSteps && bottomTodoSteps.length > 0 && !todoAllDone && isTurnActive) {
    sawLiveIncompleteTodoRef.current = true;
  }
  const todoKey = bottomTodoSteps
    ? `${todoTurnId}:${bottomTodoSteps.map((s) => `${s.title}:${s.status}`).join('|')}`
    : null;
  const canShowCompletedTodoBriefly = todoAllDone && sawLiveIncompleteTodoRef.current;
  const showBottomTodo = Boolean(
    bottomTodoSteps &&
      bottomTodoSteps.length > 0 &&
      todoKey !== dismissedTodoKey &&
      (!todoAllDone || canShowCompletedTodoBriefly)
  );

  // Auto-dismiss Todo checklist once all steps finish (1.5s brief checkmark if watched live; instant if opened from history)
  useEffect(() => {
    if (!todoAllDone || !todoKey || todoKey === dismissedTodoKey) return;
    if (!sawLiveIncompleteTodoRef.current) {
      setDismissedTodoKey(todoKey);
      setBottomTodoExpanded(false);
      return;
    }
    const timer = window.setTimeout(() => {
      sawLiveIncompleteTodoRef.current = false;
      setDismissedTodoKey(todoKey);
      setBottomTodoExpanded(false);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [todoAllDone, todoKey, dismissedTodoKey]);

  const activeLiveItems = useMemo(
    () =>
      liveTimeline.length > 0
        ? liveTimeline
        : buildFallbackTimeline(liveStreamThought, liveToolCalls),
    [liveTimeline, liveStreamThought, liveToolCalls]
  );

  const loadingOwner: 'todo' | 'process' | 'skeleton' | 'none' = useMemo(() => {
    if (!isTurnActive) return 'none';
    if (showBottomTodo && !todoAllDone) return 'todo';

    const currentTurnTimeline = showOptimisticTurn
      ? activeLiveItems
      : (() => {
          const persisted =
            lastTurn?.timeline && lastTurn.timeline.length > 0
              ? lastTurn.timeline
              : buildFallbackTimeline(lastTurn?.thought);
          return activeLiveItems.length > 0 &&
            timelineWeight(activeLiveItems) >= timelineWeight(persisted)
            ? activeLiveItems
            : persisted;
        })();

    const currentTurnHasAnswer = showOptimisticTurn
      ? Boolean(liveStreamText)
      : Boolean(
          liveStreamText.length > (lastTurn?.answer || '').length
            ? liveStreamText
            : lastTurn?.answer
        );

    const hasRunningTool = currentTurnTimeline.some(
      (item) =>
        item.type === 'tool' && (item.status === 'in_progress' || item.status === 'pending')
    );

    const processBusy =
      currentTurnTimeline.length > 0 &&
      (hasRunningTool || sessionStatus === 'waiting_approval' || !currentTurnHasAnswer);

    if (processBusy) return 'process';
    if (sessionStatus === 'running') return 'skeleton';
    return 'none';
  }, [
    isTurnActive,
    showBottomTodo,
    todoAllDone,
    showOptimisticTurn,
    activeLiveItems,
    lastTurn,
    liveStreamText,
    sessionStatus,
  ]);

  const showScrollBottomButton =
    viewMode === 'reader'
      ? !readerAtBottom && (visibleTurns.length > 0 || showOptimisticTurn)
      : scrollInfo.inCopyMode && scrollInfo.scrollPosition > 0;

  return (
    <div
      ref={wrapperRef}
      className="relative h-full w-full overflow-hidden"
      style={{
        backgroundColor: viewMode === 'reader' ? 'var(--kite-bg)' : 'var(--kite-terminal)',
      }}
    >
      {/* Live xterm viewport: hidden in Reader mode or on ACP-native sessions */}
      <div
        ref={containerRef}
        className={`h-full w-full ${viewMode === 'reader' || isAcp ? 'hidden pointer-events-none' : ''}`}
      />

      {/* ACP Native Session: sleek one-tap handoff card when user switches to Terminal view */}
      {isAcp && viewMode === 'terminal' && (
        <div
          className="absolute inset-0 z-10 flex flex-col items-center justify-center px-8 text-center"
          style={{ backgroundColor: 'var(--kite-bg)' }}
        >
          <div
            className="flex h-12 w-12 items-center justify-center rounded-2xl"
            style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-accent)' }}
          >
            <TerminalIcon className="h-6 w-6 stroke-[1.75]" />
          </div>
          <h3 className="mt-4 text-[16px] font-semibold">原生流式会话（ACP）</h3>
          <p className="mt-1.5 max-w-xs text-[13px] leading-relaxed" style={{ color: 'var(--kite-muted)' }}>
            当前对话直连 agy 标准流，无需维护终端 TUI。如需使用交互式终端，可一键在 tmux 窗口中恢复接管同一对话。
          </p>
          <div className="mt-5 flex flex-col items-center gap-2.5">
            {onHandoffTerminal && (
              <button
                type="button"
                disabled={handoffBusy}
                onClick={async () => {
                  if (handoffBusy) return;
                  setHandoffBusy(true);
                  try {
                    await onHandoffTerminal();
                  } finally {
                    setHandoffBusy(false);
                  }
                }}
                className="flex items-center gap-2 rounded-xl px-5 py-2.5 text-[14px] font-medium active:opacity-80 disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--kite-accent)',
                  color: 'var(--kite-accent-fg)',
                }}
              >
                {handoffBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{handoffBusy ? '正在启动终端…' : '在终端中接管此对话'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onChangeViewMode('reader')}
              className="rounded-lg px-3 py-1.5 text-[13px] active:opacity-60"
              style={{ color: 'var(--kite-muted)' }}
            >
              返回阅读模式
            </button>
          </div>
        </div>
      )}

      {/* Claude / Grok Editorial Native Smooth-Scrollable Reader */}
      {viewMode === 'reader' && (
        <div
          className="absolute inset-0 z-10 flex flex-col"
          style={{ backgroundColor: 'var(--kite-bg)' }}
        >
        <div className="relative min-h-0 flex-1">
        <div
          ref={readerScrollRef}
          onScroll={handleReaderScroll}
          onTouchMove={dismissSoftKeyboard}
          onClick={(e) => {
            const target = e.target as HTMLElement | null;
            if (!target?.closest('button, a, pre, code')) {
              const sel = window.getSelection?.()?.toString();
              if (!sel) dismissSoftKeyboard();
            }
          }}
          className="absolute inset-0 overflow-y-auto pb-5 pl-4 pr-7 pt-4 select-text sm:px-6"
          style={{
            WebkitOverflowScrolling: 'touch',
            touchAction: 'pan-y',
            isolation: 'isolate',
          }}
        >
          {turns.length === 0 && !showOptimisticTurn ? (
            <div className="flex h-full w-full flex-col items-center justify-center px-2 text-center">
              {loadingOwner === 'skeleton' ? (
                <div className="flex w-full max-w-2xl justify-center">
                  <ResponseSkeleton />
                </div>
              ) : !isTurnActive ? (
                <p className="text-[14px]" style={{ color: 'var(--kite-muted)' }}>
                  {turnsLoaded ? '暂无对话内容，在下方输入消息开始' : '正在加载对话...'}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mx-auto max-w-2xl space-y-8">
              {turns.map((turn, idx) => {
                const isLast = idx === turns.length - 1 && !showOptimisticTurn;
                const timeStr = formatTurnClock(turn.createdAt);
                const promptText = turn.fullPrompt || turn.prompt;
                const persistedAnswer = turn.answer || '';
                const persistedTimeline =
                  turn.timeline && turn.timeline.length > 0
                    ? turn.timeline
                    : buildFallbackTimeline(turn.thought);
                const isActiveStreamingTurn = isLast && isTurnActive;
                const displayAnswer =
                  isActiveStreamingTurn && liveStreamText.length > persistedAnswer.length
                    ? liveStreamText
                    : persistedAnswer;
                const displayTimeline =
                  isActiveStreamingTurn &&
                  activeLiveItems.length > 0 &&
                  timelineWeight(activeLiveItems) >= timelineWeight(persistedTimeline)
                    ? activeLiveItems
                    : persistedTimeline;
                const showSkeletonHere =
                  isActiveStreamingTurn && loadingOwner === 'skeleton';

                return (
                  <section
                    key={turn.id}
                    ref={(el) => {
                      if (el) turnRefs.current.set(turn.id, el);
                      else turnRefs.current.delete(turn.id);
                    }}
                    className="space-y-4"
                  >
                    {/* User message: right-aligned soft pill bubble (Claude / Grok style) */}
                    {promptText && (
                      <div className="flex justify-end">
                        <div
                          className="max-w-[85%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-[6px] px-4 py-2.5 text-[15px] leading-[1.55]"
                          style={{
                            backgroundColor: 'var(--kite-surface)',
                            color: 'var(--kite-text)',
                          }}
                        >
                          {promptText}
                        </div>
                      </div>
                    )}

                    {/* AI response: unified collapsible process timeline (collapsed by default) + clean result */}
                    <div className="px-0.5">
                      {displayTimeline.length > 0 && (
                        <ProcessTimeline
                          items={displayTimeline}
                          expanded={Boolean(expandedThoughts[turn.id])}
                          onToggle={() => toggleThought(turn.id)}
                          isActive={isActiveStreamingTurn}
                          isWaitingApproval={
                            isActiveStreamingTurn && sessionStatus === 'waiting_approval'
                          }
                          hasAnswer={Boolean(displayAnswer)}
                          showSpinner={isActiveStreamingTurn && loadingOwner === 'process'}
                        />
                      )}
                      {displayAnswer ? (
                        <>
                          <MarkdownView
                            content={displayAnswer}
                            sessionId={sessionId}
                            artifacts={artifacts}
                            onSelectArtifact={onSelectArtifact}
                            onOpenLocalHref={onOpenLocalHref}
                          />

                          {/* Show compact loader only when skeleton owns loading; show quiet copy/time footer once settled */}
                          {isActiveStreamingTurn ? (
                            showSkeletonHere ? (
                              <div className="mt-2">
                                <ResponseSkeleton compact />
                              </div>
                            ) : null
                          ) : (
                            <div className="mt-3 flex items-center gap-3">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(displayAnswer);
                                    setCopiedTurnId(turn.id);
                                    window.setTimeout(
                                      () => setCopiedTurnId((cur) => (cur === turn.id ? null : cur)),
                                      1400
                                    );
                                  } catch {
                                    // ignore
                                  }
                                }}
                                className="flex items-center gap-1 rounded-md py-1 text-[12px] active:opacity-60"
                                style={{
                                  color:
                                    copiedTurnId === turn.id
                                      ? 'var(--kite-green)'
                                      : 'var(--kite-muted)',
                                }}
                                title="复制回答"
                              >
                                {copiedTurnId === turn.id ? (
                                  <Check className="h-3.5 w-3.5" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                                <span>{copiedTurnId === turn.id ? '已复制' : '复制'}</span>
                              </button>

                              {timeStr && (
                                <span
                                  className="font-mono text-[11px]"
                                  style={{ color: 'var(--kite-muted)', opacity: 0.7 }}
                                >
                                  {timeStr}
                                </span>
                              )}
                            </div>
                          )}
                        </>
                      ) : showSkeletonHere ? (
                        <ResponseSkeleton />
                      ) : turn.preview ? (
                        <p
                          className="whitespace-pre-wrap break-words text-[15px] leading-relaxed"
                          style={{ color: 'var(--kite-text-secondary)' }}
                        >
                          {turn.preview}
                        </p>
                      ) : null}
                    </div>
                  </section>
                );
              })}

              {/* Optimistic latest user turn before transcript flushes + unified live process timeline & text */}
              {showOptimisticTurn && optimisticPrompt && (
                <section className="space-y-4">
                  <div className="flex justify-end">
                    <div
                      className="max-w-[85%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-[6px] px-4 py-2.5 text-[15px] leading-[1.55]"
                      style={{
                        backgroundColor: 'var(--kite-surface)',
                        color: 'var(--kite-text)',
                      }}
                    >
                      {optimisticPrompt}
                    </div>
                  </div>
                  <div className="px-0.5">
                    {activeLiveItems.length > 0 && (
                      <ProcessTimeline
                        items={activeLiveItems}
                        expanded={Boolean(expandedThoughts['__optimistic__'])}
                        onToggle={() => toggleThought('__optimistic__')}
                        isActive={isTurnActive}
                        isWaitingApproval={sessionStatus === 'waiting_approval'}
                        hasAnswer={Boolean(liveStreamText)}
                        showSpinner={loadingOwner === 'process'}
                      />
                    )}
                    {liveStreamText && (
                      <MarkdownView
                        content={liveStreamText}
                        sessionId={sessionId}
                        artifacts={artifacts}
                        onSelectArtifact={onSelectArtifact}
                        onOpenLocalHref={onOpenLocalHref}
                      />
                    )}
                    {loadingOwner === 'skeleton' && (
                      <div className={liveStreamText ? 'mt-2' : ''}>
                        <ResponseSkeleton compact={Boolean(liveStreamText)} />
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>

        {/* Floating Return-to-Bottom Pill anchored cleanly above the bottom Todo bar */}
        {showScrollBottomButton && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border shadow-md backdrop-blur-md active:opacity-70"
            style={{
              backgroundColor: 'var(--kite-bar)',
              borderColor: 'var(--kite-border-strong)',
              color: 'var(--kite-text)',
            }}
            aria-label="回到底部"
            title="回到底部"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        )}
        </div>

        {/* Single Bottom-Docked Todo List (auto-dismisses 1.5s after all steps complete) */}
        {showBottomTodo && bottomTodoSteps && (
          <div className="shrink-0 px-3 pb-2 pt-1">
            <TodoChecklistBlock
              steps={bottomTodoSteps}
              expanded={bottomTodoExpanded}
              showSpinner={loadingOwner === 'todo'}
              onToggle={() => {
                suppressResizeScrollUntilRef.current = performance.now() + 260;
                setBottomTodoExpanded((v) => !v);
              }}
              onDismiss={() => {
                if (todoKey) setDismissedTodoKey(todoKey);
              }}
            />
          </div>
        )}
        </div>
      )}

      {/* Moshi-style Right-Side Answer Jump Short-Bars (only shown when >= 2 turns to jump between) */}
      {visibleTurns.length >= 2 && (
        <div
          ref={railRef}
          data-no-swipe="true"
          onTouchStart={(e) => {
            if (e.touches.length === 1) {
              e.stopPropagation();
              lastRailTouchAtRef.current = Date.now();
              handleRailScrub(e.touches[0].clientY, true);
            }
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 1) {
              e.stopPropagation();
              e.preventDefault();
              lastRailTouchAtRef.current = Date.now();
              handleRailScrub(e.touches[0].clientY, false);
            }
          }}
          onTouchEnd={(e) => {
            e.stopPropagation();
            lastRailTouchAtRef.current = Date.now();
            if (scrubbingIndex !== null && visibleTurns[scrubbingIndex]) {
              jumpToTurn(visibleTurns[scrubbingIndex], 0);
            } else {
              hideTurnPreview();
            }
            setScrubbingIndex(null);
          }}
          onTouchCancel={(e) => {
            e.stopPropagation();
            lastRailTouchAtRef.current = Date.now();
            hideTurnPreview();
            setScrubbingIndex(null);
          }}
          className="absolute right-0 top-1/2 z-20 flex -translate-y-1/2 flex-col items-end justify-center gap-1.5 py-3 pl-3 pr-1.5"
          style={{ touchAction: 'none' }}
          title="点按或上下滑动快速跳转回答"
        >
          {visibleTurns.map((turn, idx) => {
            const active = idx === activeTurnIndex;
            return (
              <button
                key={turn.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  // Ignore synthetic click immediately following touch release on iOS
                  if (Date.now() - lastRailTouchAtRef.current < 450) return;
                  jumpToTurn(turn, 450);
                }}
                className="flex h-2.5 items-center justify-end"
                aria-label={`跳转到第 ${turn.index} 轮: ${turn.prompt}`}
              >
                <span
                  className="block rounded-full transition-all duration-150"
                  style={{
                    width: active ? '16px' : '9px',
                    height: active ? '3.5px' : '2.5px',
                    backgroundColor: active ? 'var(--kite-accent)' : 'var(--kite-muted)',
                    opacity: active ? 1 : 0.45,
                  }}
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Turn Preview Pill while jumping/scrubbing */}
      {previewTurn && (
        <div
          className="pointer-events-none absolute right-7 top-1/2 z-30 max-w-[68vw] -translate-y-1/2 rounded-xl border px-3 py-2 shadow-lg backdrop-blur-md"
          style={{
            backgroundColor: 'var(--kite-bar)',
            borderColor: 'var(--kite-border-strong)',
          }}
        >
          <div className="flex items-center gap-1.5 text-[12px] font-medium">
            <span className="font-mono text-[11px]" style={{ color: 'var(--kite-accent)' }}>
              #{previewTurn.index}
            </span>
            <span className="truncate">{previewTurn.prompt}</span>
          </div>
          {previewTurn.preview && (
            <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--kite-muted)' }}>
              {previewTurn.preview}
            </div>
          )}
        </div>
      )}

      {/* Floating Return-to-Bottom Pill for terminal mode (reader mode renders it above bottom Todo bar) */}
      {showScrollBottomButton && viewMode !== 'reader' && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="absolute bottom-3 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border shadow-md backdrop-blur-md active:opacity-70"
          style={{
            backgroundColor: 'var(--kite-bar)',
            borderColor: 'var(--kite-border-strong)',
            color: 'var(--kite-text)',
          }}
          aria-label="回到底部"
          title="回到底部"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
