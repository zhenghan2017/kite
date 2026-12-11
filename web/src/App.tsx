import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  PanelLeft,
  SlidersHorizontal,
  Terminal,
  X,
} from 'lucide-react';
import {
  api,
  buildWsUrl,
  clearKiteNotifications,
  clearToken,
  enableWebPush,
  initTokenFromUrl,
  setToken,
  syncExistingWebPush,
} from './api';
import { applyTheme, getSavedTheme, type ThemeId } from './themes';
import type {
  AgentExecutionMode,
  AgentType,
  ApprovalMode,
  ApprovalScope,
  KiteSession,
  KiteSettings,
  ModelsInfo,
  PendingApproval,
  ProjectDir,
  SavedConversation,
  SessionArtifact,
  UsageInfo,
} from './types';
import { TerminalPane, type ConnState, type PaneViewMode } from './components/TerminalPane';
import { ApprovalDrawer } from './components/ApprovalDrawer';
import { QuestionDrawer } from './components/QuestionDrawer';
import { InboxDrawer } from './components/InboxDrawer';
import { NewSessionModal } from './components/NewSessionModal';
import { ComposerBar } from './components/ComposerBar';
import { SettingsModal } from './components/SettingsModal';
import { UsageModal, getQuotaColor } from './components/UsageModal';
import { ArtifactsModal, type ArtifactsTab } from './components/ArtifactsModal';
import { matchArtifactByHref } from './components/MarkdownView';
import { ResumeModal } from './components/ResumeModal';
import { ModelPickerModal, resolveModelDisplay } from './components/ModelPickerModal';

export function App() {
  const [token, setTokenState] = useState<string>(() => initTokenFromUrl());
  const [tailscaleAuthed, setTailscaleAuthed] = useState<boolean>(false);
  const [tailscaleUser, setTailscaleUser] = useState<string | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');

  const isAuthenticated = Boolean(token) || tailscaleAuthed;

  const [themeId, setThemeId] = useState<ThemeId>(() => getSavedTheme());
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('kite_font_size') || 13);
    return saved >= 11 && saved <= 16 ? saved : 13;
  });

  const [sessions, setSessions] = useState<KiteSession[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [projects, setProjects] = useState<ProjectDir[]>([]);
  const [homeDir, setHomeDir] = useState('~');
  const [vapidPublicKey, setVapidPublicKey] = useState('');
  const [settings, setSettings] = useState<KiteSettings>({
    approvalMode: 'smart',
    pushEnabled: false,
    subscriptionCount: 0,
  });
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);

  const [modelsInfo, setModelsInfo] = useState<ModelsInfo | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  const [artifacts, setArtifacts] = useState<SessionArtifact[]>([]);
  const [artifactsLoading, setArtifactsLoading] = useState(false);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('session') || localStorage.getItem('kite_active_session');
  });
  const [connState, setConnState] = useState<ConnState>('connecting');
  const [defaultViewMode, setDefaultViewMode] = useState<PaneViewMode>(() => {
    const saved = localStorage.getItem('kite_default_view_mode');
    return saved === 'terminal' ? 'terminal' : 'reader';
  });
  const [viewMode, setViewMode] = useState<PaneViewMode>(() => {
    const saved = localStorage.getItem('kite_default_view_mode');
    return saved === 'terminal' ? 'terminal' : 'reader';
  });
  const [inboxOpen, setInboxOpen] = useState(false);
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [artifactsInitialTab, setArtifactsInitialTab] = useState<ArtifactsTab>('all');
  const [artifactsInitialItem, setArtifactsInitialItem] = useState<SessionArtifact | null>(null);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [navKeysSignal, setNavKeysSignal] = useState(0);
  const [optimisticPrompts, setOptimisticPrompts] = useState<Record<string, string>>({});
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [pushBannerDismissed, setPushBannerDismissed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const eventsWsRef = useRef<WebSocket | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const anyOverlayOpenRef = useRef<boolean>(false);
  anyOverlayOpenRef.current =
    inboxOpen ||
    settingsOpen ||
    newModalOpen ||
    usageOpen ||
    artifactsOpen ||
    resumeOpen ||
    modelPickerOpen;

  // Native axis-locked horizontal swipe listener on <main>:
  // Once horizontal swipe intent is detected, `e.preventDefault()` (passive: false, capture)
  // completely locks vertical chat/terminal scrolling so swiping left/right never moves the chat.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;

    type AxisLock = 'none' | 'horizontal' | 'vertical';
    let gesture: { x: number; y: number; ts: number; lock: AxisLock } | null = null;

    const shouldIgnore = (target: EventTarget | null): boolean => {
      let node = target instanceof HTMLElement ? target : null;
      while (node && node !== el) {
        if (node.dataset?.noSwipe === 'true') return true;
        const tag = node.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'PRE' || tag === 'TABLE') return true;
        if (node.scrollWidth > node.clientWidth + 6) {
          const ox = window.getComputedStyle(node).overflowX;
          if (ox === 'auto' || ox === 'scroll') return true;
        }
        node = node.parentElement;
      }
      return false;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || anyOverlayOpenRef.current) {
        gesture = null;
        return;
      }
      if (shouldIgnore(e.target)) {
        gesture = null;
        return;
      }
      const t = e.touches[0];
      gesture = { x: t.clientX, y: t.clientY, ts: performance.now(), lock: 'none' };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!gesture || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - gesture.x;
      const dy = t.clientY - gesture.y;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (gesture.lock === 'none') {
        if (absX > 8 && absX > absY * 1.2) {
          gesture.lock = 'horizontal';
        } else if (absY > 8 && absY >= absX) {
          gesture.lock = 'vertical';
          return;
        } else {
          return;
        }
      }

      if (gesture.lock === 'horizontal') {
        // Freeze native Reader scroll & xterm scroll immediately during horizontal swipe
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const g = gesture;
      gesture = null;
      if (!g || g.lock !== 'horizontal' || e.changedTouches.length !== 1) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - g.x;
      const dy = t.clientY - g.y;
      const dt = Math.max(1, performance.now() - g.ts);
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (absX < 34 || absX <= absY * 1.4) return;
      const isFlick = absX >= 34 && absX / dt >= 0.35;
      if (absX < 54 && !isFlick) return;

      if (dx > 0) {
        setInboxOpen(true);
      } else {
        setSettingsOpen(true);
      }
    };

    const onTouchCancel = () => {
      gesture = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true, capture: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart, true);
      el.removeEventListener('touchmove', onTouchMove, true);
      el.removeEventListener('touchend', onTouchEnd, true);
      el.removeEventListener('touchcancel', onTouchCancel, true);
    };
  }, [isAuthenticated, authChecking]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3500);
  }, []);

  // Check if local Tailscale Serve already authenticates this device without manual token entry
  useEffect(() => {
    let cancelled = false;
    api
      .authStatus()
      .then((res) => {
        if (cancelled) return;
        if (res.via === 'tailscale') {
          setTailscaleAuthed(true);
          setTailscaleUser(res.tailscaleUser);
        } else {
          setTailscaleAuthed(false);
          setTailscaleUser(null);
        }
      })
      .catch(() => {
        // ignore network errors during initial probe
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    applyTheme(themeId);
  }, [themeId]);

  const handleChangeFontSize = (size: number) => {
    setFontSize(size);
    localStorage.setItem('kite_font_size', String(size));
  };

  const handleChangeDefaultViewMode = (mode: PaneViewMode) => {
    setDefaultViewMode(mode);
    setViewMode(mode);
    localStorage.setItem('kite_default_view_mode', mode);
  };

  const bootstrap = useCallback(async () => {
    if (authChecking) return;
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }
    try {
      setAuthError('');
      const data = await api.bootstrap();
      setSessions(data.sessions);
      setPendingApprovals(data.pendingApprovals);
      setProjects(data.projects);
      setHomeDir(data.homeDir);
      setVapidPublicKey(data.vapidPublicKey);
      setSettings(data.settings);
      if (data.vapidPublicKey && !data.settings.pushEnabled) {
        syncExistingWebPush(data.vapidPublicKey).catch(() => {});
      }
      if (data.usage) {
        setUsage(data.usage);
      } else {
        api
          .getUsage(false)
          .then((res) => setUsage(res.usage))
          .catch(() => {});
      }
      if (data.models) {
        setModelsInfo(data.models);
      } else {
        api
          .getModels(false)
          .then((res) => setModelsInfo(res.models))
          .catch(() => {});
      }

      setActiveSessionId((prev) => {
        if (prev && data.sessions.some((s) => s.id === prev)) return prev;
        return data.sessions[0]?.id || null;
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'UNAUTHORIZED') {
        clearToken();
        setTokenState('');
        setTailscaleAuthed(false);
        setAuthError('访问 Token 无效，请重新扫码或输入正确 Token');
      }
    } finally {
      setLoading(false);
    }
  }, [authChecking, isAuthenticated]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (activeSessionId) {
      localStorage.setItem('kite_active_session', activeSessionId);
    }
  }, [activeSessionId]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let disposed = false;
    let timer: number | null = null;

    const connectEvents = () => {
      if (disposed) return;
      const ws = new WebSocket(buildWsUrl('/ws/events'));
      eventsWsRef.current = ws;

      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'state' && msg.payload) {
            setSessions(msg.payload.sessions || []);
            setPendingApprovals(msg.payload.pendingApprovals || []);
            if (msg.payload.settings) setSettings(msg.payload.settings);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        timer = window.setTimeout(connectEvents, 1500);
      };
    };

    connectEvents();

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        if (!eventsWsRef.current || eventsWsRef.current.readyState !== WebSocket.OPEN) {
          if (timer) window.clearTimeout(timer);
          connectEvents();
        }
      }
    };
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleResume);
      eventsWsRef.current?.close();
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handler = (event: MessageEvent) => {
      if (event.data?.type === 'KITE_FOCUS_SESSION' && event.data.sessionId) {
        setActiveSessionId(event.data.sessionId);
        setInboxOpen(false);
      }
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  // Automatically keep sw.js fresh and clear delivered Kite notifications from iOS Notification Center
  // whenever the user opens Kite, returns to foreground, or switches sessions
  useEffect(() => {
    if (!isAuthenticated) return;
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
    const clearNow = () => {
      if (document.visibilityState === 'visible') {
        clearKiteNotifications({ sessionId: activeSessionId, clearAll: true });
      }
    };
    clearNow();
    document.addEventListener('visibilitychange', clearNow);
    window.addEventListener('focus', clearNow);
    window.addEventListener('pageshow', clearNow);
    return () => {
      document.removeEventListener('visibilitychange', clearNow);
      window.removeEventListener('focus', clearNow);
      window.removeEventListener('pageshow', clearNow);
    };
  }, [isAuthenticated, activeSessionId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0] || null,
    [sessions, activeSessionId]
  );

  // Strictly scope approval queue to the currently active session ONLY (never mix sessions!)
  const activeSessionApprovals = useMemo(() => {
    if (!activeSession) return [];
    const list = pendingApprovals.filter((a) => a.sessionId === activeSession.id);
    if (list.length > 0) return list;
    return activeSession.pendingApproval ? [activeSession.pendingApproval] : [];
  }, [activeSession, pendingApprovals]);

  const activeApproval = activeSessionApprovals[0] || null;

  // Approvals waiting in OTHER sessions (shown as a slim jump banner, never approved inside wrong session)
  const otherSessionApprovals = useMemo(() => {
    return pendingApprovals.filter(
      (a) => a.sessionId && a.sessionId !== activeSession?.id
    );
  }, [pendingApprovals, activeSession?.id]);

  // External non-tmux approvals with no matching Kite session
  const externalApprovals = useMemo(() => {
    return pendingApprovals.filter((a) => !a.sessionId);
  }, [pendingApprovals]);

  const primaryQuotaPercent = useMemo(() => {
    if (!usage || usage.groups.length === 0) return null;
    const gemini =
      usage.groups.find((g) => g.name.toLowerCase().includes('gemini')) || usage.groups[0];
    const fiveH = gemini.buckets.find((b) => b.window === '5h') || gemini.buckets[0];
    return typeof fiveH?.remainingPercent === 'number' ? fiveH.remainingPercent : null;
  }, [usage]);

  const primaryArtifactCount = useMemo(
    () => artifacts.filter((a) => a.category !== 'scratch' && !a.committed).length,
    [artifacts]
  );

  const handleQuickEnablePush = async () => {
    if (!vapidPublicKey || pushBusy) return;
    setPushBusy(true);
    setPushNotice(null);
    try {
      const res = await enableWebPush(vapidPublicKey);
      setPushNotice(res.message);
      if (res.ok) {
        window.setTimeout(() => setPushNotice(null), 3500);
      }
    } catch (err) {
      setPushNotice(err instanceof Error ? err.message : '开启通知失败');
    } finally {
      setPushBusy(false);
    }
  };

  const handleCreateSession = async (opts: {
    title: string;
    cwd: string;
    agentType: AgentType;
    customCommand: string;
    skipPermissions: boolean;
  }) => {
    const { session } = await api.createSession(opts);
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
    setActiveSessionId(session.id);
    setInboxOpen(false);
  };

  const handleDeleteSession = async (id: string) => {
    await api.deleteSession(id);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id || null);
      }
      return next;
    });
  };

  const handleRenameSession = async (id: string, title: string) => {
    await api.renameSession(id, title);
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'allow' | 'deny' | 'ask',
    scope: ApprovalScope = 'once',
    reason = ''
  ) => {
    await api.resolveApproval(approvalId, decision, scope, reason);
    clearKiteNotifications({ approvalId, sessionId: activeSession?.id, clearAll: false });
  };

  const refreshModels = useCallback(async (force = true) => {
    setModelsLoading(true);
    try {
      const res = await api.getModels(force);
      setModelsInfo(res.models);
    } catch {
      // non-fatal
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const handleOpenModelPicker = useCallback(() => {
    setModelPickerOpen(true);
    if (!modelsInfo || Date.now() - modelsInfo.fetchedAt > 10 * 60 * 1000) {
      refreshModels(false);
    }
  }, [modelsInfo, refreshModels]);

  const handleSelectModel = async (modelId: string) => {
    if (!activeSession) return;
    const res = await api.setSessionModel(activeSession.id, modelId);
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, model: res.model } : s))
    );
  };

  const handleSelectMode = async (modeId: AgentExecutionMode) => {
    if (!activeSession) return;
    const res = await api.setSessionMode(activeSession.id, modeId);
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, mode: res.mode as AgentExecutionMode } : s))
    );
  };

  const handleHandoffTerminal = async () => {
    if (!activeSession) return;
    try {
      const { session } = await api.handoffTerminal(activeSession.id);
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      setActiveSessionId(session.id);
      setViewMode('terminal');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切入终端失败');
    }
  };

  const refreshUsage = useCallback(async (force = true) => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const res = await api.getUsage(force);
      setUsage(res.usage);
    } catch (err) {
      setUsageError(err instanceof Error ? err.message : '查询模型额度失败');
    } finally {
      setUsageLoading(false);
    }
  }, []);

  const handleOpenUsage = useCallback(() => {
    setUsageOpen(true);
    if (!usage || Date.now() - usage.fetchedAt > 60000) {
      refreshUsage(false);
    }
  }, [usage, refreshUsage]);

  const refreshArtifacts = useCallback(async (sessionId: string) => {
    setArtifactsLoading(true);
    setArtifactsError(null);
    try {
      const res = await api.getArtifacts(sessionId);
      setArtifacts(res.artifacts || []);
    } catch (err) {
      setArtifactsError(err instanceof Error ? err.message : '加载对话产物失败');
    } finally {
      setArtifactsLoading(false);
    }
  }, []);

  const lastArtifactsSessionRef = useRef<string | null>(null);

  // Switch to preferred default view (auto-terminal for plain shell/custom windows without transcripts)
  const lastViewSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSession?.id) return;
    if (lastViewSessionRef.current === activeSession.id) return;
    lastViewSessionRef.current = activeSession.id;
    const isPlainShell =
      activeSession.agentType === 'shell' ||
      (activeSession.agentType === 'custom' && !activeSession.conversationId);
    setViewMode(
      activeSession.backend === 'acp' ? 'reader' : isPlainShell ? 'terminal' : defaultViewMode
    );
  }, [activeSession?.id, activeSession?.agentType, activeSession?.conversationId, defaultViewMode]);

  // Sync artifacts immediately on session switch, debounced during rapid tool activity
  useEffect(() => {
    if (!isAuthenticated || !activeSession?.id) {
      setArtifacts([]);
      lastArtifactsSessionRef.current = null;
      return;
    }
    const sid = activeSession.id;
    const isSessionSwitch = lastArtifactsSessionRef.current !== sid;
    lastArtifactsSessionRef.current = sid;

    if (isSessionSwitch) {
      refreshArtifacts(sid);
      return;
    }

    const timer = window.setTimeout(() => {
      refreshArtifacts(sid);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [isAuthenticated, activeSession?.id, activeSession?.lastActivityAt, activeSession?.status, refreshArtifacts]);

  const handleOpenArtifacts = useCallback(
    (initialTab: ArtifactsTab = 'all', initialArtifact: SessionArtifact | null = null) => {
      if (!activeSession?.id) return;
      setArtifactsInitialTab(initialTab);
      setArtifactsInitialItem(initialArtifact);
      setArtifactsOpen(true);
      refreshArtifacts(activeSession.id);
    },
    [activeSession?.id, refreshArtifacts]
  );

  const handleOpenLocalHref = useCallback(
    async (href: string) => {
      if (!activeSession?.id) return;
      const localMatch = matchArtifactByHref(href, artifacts);
      if (localMatch) {
        handleOpenArtifacts('all', localMatch);
        return;
      }
      try {
        const res = await api.getArtifacts(activeSession.id);
        const fresh = res.artifacts || [];
        setArtifacts(fresh);
        const freshMatch = matchArtifactByHref(href, fresh);
        setArtifactsInitialTab('all');
        setArtifactsInitialItem(freshMatch);
        setArtifactsOpen(true);
      } catch {
        handleOpenArtifacts('all', null);
      }
    },
    [activeSession?.id, artifacts, handleOpenArtifacts]
  );

  const handleResumeInNewWindow = async (conv: SavedConversation, cwd: string) => {
    const savedSkip = localStorage.getItem('kite_skip_permissions');
    const skipPermissions = savedSkip === null ? true : savedSkip === '1';
    const { session } = await api.createSession({
      title: conv.title.slice(0, 24),
      cwd,
      agentType: 'agy',
      skipPermissions,
      resumeConversationId: conv.id,
    });
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
    setActiveSessionId(session.id);
    setViewMode(defaultViewMode);
    setInboxOpen(false);
  };

  const handleFallbackTerminalResume = async () => {
    if (!activeSession) return;
    if (viewMode === 'reader') setViewMode('terminal');
    try {
      await api.sendInput(activeSession.id, { text: '/resume', pressEnter: true });
      setNavKeysSignal((n) => n + 1);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送 /resume 失败');
    }
  };

  const handleSendText = async (text: string) => {
    if (!activeSession) return;
    const trimmed = text.trim();
    const firstCmd = trimmed.split(/\s+/)[0]?.toLowerCase() || '';

    // ACP native shortcuts for local commands
    if (activeSession.backend === 'acp') {
      if (firstCmd === '/new') {
        const { session } = await api.createSession({
          cwd: activeSession.cwd,
          agentType: 'agy',
          skipPermissions: Boolean(activeSession.skipPermissions),
        });
        setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
        setActiveSessionId(session.id);
        setViewMode('reader');
        return;
      }
      if (firstCmd === '/rename') {
        const newName = trimmed.replace(/^\/rename\s+/i, '').trim();
        if (newName) {
          await api.renameSession(activeSession.id, newName);
        }
        return;
      }
    }

    // Interactive TUI commands should switch back to live terminal view on tmux sessions
    if (
      activeSession.backend !== 'acp' &&
      viewMode === 'reader' &&
      ['/resume', '/model', '/new', '/clear', '/help', '/config', '/settings'].includes(firstCmd)
    ) {
      setViewMode('terminal');
    }
    const isLocalSlash =
      /^\/(resume|model|new|clear|help|rename|config|settings|usage|artifacts|diff)\b/i.test(
        trimmed
      );
    if (trimmed && !isLocalSlash) {
      const sid = activeSession.id;
      setOptimisticPrompts((prev) => ({ ...prev, [sid]: trimmed }));
    }
    await api.sendInput(activeSession.id, { text, pressEnter: true });

    // If user ran `/rename <newName>`, sync the new title to Kite & tmux window name as well
    const renameMatch = trimmed.match(/^\/rename\s+(.+)$/i);
    if (renameMatch && renameMatch[1].trim()) {
      api.renameSession(activeSession.id, renameMatch[1].trim()).catch(() => {});
    }
  };

  // Clear optimistic prompt once session becomes idle
  useEffect(() => {
    if (activeSession?.id && activeSession.status === 'idle') {
      setOptimisticPrompts((prev) => {
        if (!prev[activeSession.id]) return prev;
        const next = { ...prev };
        delete next[activeSession.id];
        return next;
      });
    }
  }, [activeSession?.id, activeSession?.status]);

  const handleEnqueueText = async (text: string) => {
    if (!activeSession) return;
    await api.enqueueMessage(activeSession.id, text);
  };

  const handleRemoveQueued = async (msgId: string) => {
    if (!activeSession) return;
    await api.removeQueuedMessage(activeSession.id, msgId);
  };

  const handleSendQueuedNow = async (msgId: string) => {
    if (!activeSession) return;
    const item = activeSession.queuedMessages?.find((m) => m.id === msgId);
    if (item && item.text.trim()) {
      const sid = activeSession.id;
      setOptimisticPrompts((prev) => ({ ...prev, [sid]: item.text.trim() }));
    }
    await api.sendQueuedNow(activeSession.id, msgId);
  };

  const handleClearQueue = async () => {
    if (!activeSession) return;
    await api.clearQueue(activeSession.id);
  };

  const handleSendKey = async (key: string) => {
    if (!activeSession) return;
    await api.sendInput(activeSession.id, { key });
  };

  const handleUploadFile = async (file: File) => {
    if (!activeSession) return null;
    const res = await api.uploadFile(activeSession.id, file);
    return res.path;
  };

  const handleTokenLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    setToken(tokenInput.trim());
    setTokenState(tokenInput.trim());
    setLoading(true);
  };

  // Minimal loading screen while checking Tailscale identity auto-login
  if (authChecking && !token) {
    return (
      <div
        className="flex h-full w-full items-center justify-center text-xs"
        style={{ backgroundColor: 'var(--kite-bg)', color: 'var(--kite-muted)' }}
      >
        正在验证身份...
      </div>
    );
  }

  // Minimal iOS Inset Grouped Auth Gate
  if (!isAuthenticated) {
    return (
      <div
        className="flex h-full w-full items-center justify-center px-5"
        style={{ backgroundColor: 'var(--kite-bg)' }}
      >
        <form onSubmit={handleTokenLogin} className="w-full max-w-sm">
          <div className="mb-6 text-center">
            <h1 className="text-2xl font-semibold tracking-tight">Kite</h1>
            <p className="mt-1 text-[13px]" style={{ color: 'var(--kite-muted)' }}>
              扫描终端二维码或输入本机访问 Token
            </p>
          </div>

          <div
            className="overflow-hidden rounded-xl px-4 py-3"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="~/.kite/config.json 中的 authToken"
              className="w-full bg-transparent font-mono text-[13px] outline-none placeholder:text-[var(--kite-muted)]"
              style={{ color: 'var(--kite-text)' }}
            />
          </div>

          {authError && (
            <p className="mt-2 px-1 text-[12px]" style={{ color: 'var(--kite-danger)' }}>
              {authError}
            </p>
          )}

          <button
            type="submit"
            className="mt-4 w-full rounded-xl py-3 text-[15px] font-semibold active:opacity-80"
            style={{
              backgroundColor: 'var(--kite-accent)',
              color: 'var(--kite-accent-fg)',
            }}
          >
            连接
          </button>
        </form>
      </div>
    );
  }

  const statusColor =
    connState === 'connected'
      ? activeApproval
        ? 'var(--kite-warn)'
        : 'var(--kite-green)'
      : connState === 'reconnecting'
        ? 'var(--kite-warn)'
        : 'var(--kite-danger)';

  const isAgySession = activeSession?.agentType === 'agy';
  const modelDisplay = resolveModelDisplay(modelsInfo, activeSession?.model || null);

  const subtitleText = activeSession
    ? [
        isAgySession
          ? modelDisplay.shortLabel
          : `${activeSession.tmuxSession} · #${activeSession.tmuxWindowIndex ?? 0}`,
        connState === 'reconnecting'
          ? '重连中'
          : connState === 'closed'
            ? '已断开'
            : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '本机 tmux';

  return (
    <div
      className="flex h-full w-full overflow-hidden"
      style={{ backgroundColor: 'var(--kite-bg)' }}
    >
      {/* Inset Grouped Session / Window Sidebar */}
      <InboxDrawer
        open={inboxOpen}
        onClose={() => setInboxOpen(false)}
        sessions={sessions}
        activeSessionId={activeSession?.id || null}
        pendingApprovals={pendingApprovals}
        usage={usage}
        onOpenUsage={handleOpenUsage}
        onSelectSession={(id) => setActiveSessionId(id)}
        onOpenNewSession={() => {
          setInboxOpen(false);
          setNewModalOpen(true);
        }}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
      />

      {/* Main Terminal Workspace (axis-locked horizontal swipe: right -> Inbox, left -> Settings) */}
      <main ref={mainRef} className="flex h-full min-w-0 flex-1 flex-col">
        {/* Restrained Apple-style Navigation Bar */}
        <header
          className="pt-safe flex items-center justify-between border-b px-2.5 pb-2 backdrop-blur-md"
          style={{
            backgroundColor: 'var(--kite-bar)',
            borderColor: 'var(--kite-border)',
          }}
        >
          {/* Left: Drawer trigger + compact title stack */}
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setInboxOpen(true)}
              className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg active:opacity-60 lg:hidden"
              style={{ color: 'var(--kite-accent)' }}
              title="窗口列表"
            >
              <PanelLeft className="h-[19px] w-[19px]" />
              {pendingApprovals.length > 0 && (
                <span
                  className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[9px] font-bold text-black"
                  style={{ backgroundColor: 'var(--kite-warn)' }}
                >
                  {pendingApprovals.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (isAgySession) handleOpenModelPicker();
                else setInboxOpen(true);
              }}
              className="flex min-w-0 flex-col items-start text-left active:opacity-65"
              title={isAgySession ? '切换模型与思考强度' : '窗口列表'}
            >
              <span className="max-w-[56vw] truncate text-[15px] font-semibold leading-tight tracking-tight sm:max-w-xs">
                {activeSession ? activeSession.title : 'Kite'}
              </span>
              <span className="flex items-center gap-1 text-[11px] leading-tight">
                {activeSession && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: statusColor }}
                  />
                )}
                <span className="truncate font-medium" style={{ color: 'var(--kite-muted)' }}>
                  {subtitleText}
                </span>
                {isAgySession && (
                  <ChevronDown
                    className="h-3 w-3 shrink-0"
                    style={{ color: 'var(--kite-muted)' }}
                  />
                )}
              </span>
            </button>
          </div>

          {/* Right: Restrained borderless tool actions */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={handleOpenUsage}
              className="mr-0.5 flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[11px] font-medium tabular-nums active:opacity-60"
              style={{
                backgroundColor: 'var(--kite-surface)',
                color:
                  primaryQuotaPercent !== null && primaryQuotaPercent <= 40
                    ? getQuotaColor(primaryQuotaPercent)
                    : 'var(--kite-text-secondary)',
              }}
              title="查询模型剩余额度"
            >
              {primaryQuotaPercent !== null && (
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: getQuotaColor(primaryQuotaPercent) }}
                />
              )}
              {primaryQuotaPercent !== null ? `${primaryQuotaPercent}%` : '额度'}
            </button>

            {activeSession && (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenArtifacts('all')}
                  className="relative flex h-8 w-8 items-center justify-center rounded-lg active:opacity-60"
                  style={{
                    color: artifactsOpen ? 'var(--kite-accent)' : 'var(--kite-muted)',
                  }}
                  title="查看对话产物（图片与文件）"
                >
                  <FolderOpen className="h-[18px] w-[18px]" />
                  {primaryArtifactCount > 0 && (
                    <span
                      className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold"
                      style={{
                        backgroundColor: 'var(--kite-accent)',
                        color: 'var(--kite-accent-fg)',
                      }}
                    >
                      {primaryArtifactCount > 9 ? '9+' : primaryArtifactCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode((m) => (m === 'terminal' ? 'reader' : 'terminal'))}
                  className="flex h-8 w-8 items-center justify-center rounded-lg active:opacity-60"
                  style={{
                    color: viewMode === 'reader' ? 'var(--kite-accent)' : 'var(--kite-muted)',
                  }}
                  title={viewMode === 'reader' ? '返回实时终端' : '查看完整回答列表'}
                >
                  {viewMode === 'reader' ? (
                    <Terminal className="h-[18px] w-[18px]" />
                  ) : (
                    <BookOpen className="h-[18px] w-[18px]" />
                  )}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="relative flex h-8 w-8 items-center justify-center rounded-lg active:opacity-60"
              style={{ color: 'var(--kite-muted)' }}
              title="设置"
            >
              <SlidersHorizontal className="h-[18px] w-[18px]" />
              {!settings.pushEnabled && (
                <span
                  className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--kite-warn)' }}
                />
              )}
            </button>
          </div>
        </header>

        {/* Slim 1-tap iOS Push Setup Strip when not yet subscribed */}
        {!loading && !settings.pushEnabled && !pushBannerDismissed && (
          <div
            className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[12px]"
            style={{
              backgroundColor: 'var(--kite-surface)',
              borderColor: 'var(--kite-border)',
            }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <Bell className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-warn)' }} />
              <span className="truncate" style={{ color: 'var(--kite-text-secondary)' }}>
                {pushNotice || '未开启 iOS 系统锁屏通知'}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={pushBusy}
                onClick={handleQuickEnablePush}
                className="rounded-md px-2.5 py-1 text-[11px] font-semibold active:opacity-70 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--kite-accent)',
                  color: 'var(--kite-accent-fg)',
                }}
              >
                {pushBusy ? '开启中...' : '一键开启'}
              </button>
              <button
                type="button"
                onClick={() => setPushBannerDismissed(true)}
                className="p-0.5 active:opacity-60"
                style={{ color: 'var(--kite-muted)' }}
                aria-label="忽略提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Subtle Error / Notice Toast */}
        {toastMsg && (
          <div
            className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[12px]"
            style={{
              backgroundColor: 'var(--kite-danger-soft)',
              borderColor: 'var(--kite-border)',
              color: 'var(--kite-danger)',
            }}
          >
            <span className="truncate">{toastMsg}</span>
            <button
              type="button"
              onClick={() => setToastMsg(null)}
              className="p-0.5 active:opacity-60"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Clean Flush Terminal Viewport */}
        <section className="relative min-h-0 flex-1">
          {loading ? (
            <div
              className="flex h-full w-full items-center justify-center text-xs"
              style={{ backgroundColor: 'var(--kite-terminal)', color: 'var(--kite-muted)' }}
            >
              正在连接...
            </div>
          ) : activeSession ? (
            <TerminalPane
              key={activeSession.id}
              sessionId={activeSession.id}
              sessionBackend={activeSession.backend || 'tmux'}
              themeId={themeId}
              fontSize={fontSize}
              viewMode={viewMode}
              sessionStatus={activeSession.status}
              sessionSummary={activeSession.lastSummary}
              sessionActivityAt={activeSession.lastActivityAt}
              optimisticPrompt={optimisticPrompts[activeSession.id] || null}
              compactBottomBar={Boolean(
                activeApproval ||
                  activeSession.pendingQuestion ||
                  (activeSession.queuedMessages && activeSession.queuedMessages.length > 0)
              )}
              artifacts={artifacts}
              onSelectArtifact={(art) => handleOpenArtifacts('all', art)}
              onOpenLocalHref={handleOpenLocalHref}
              onHandoffTerminal={handleHandoffTerminal}
              onChangeViewMode={setViewMode}
              onConnStateChange={setConnState}
            />
          ) : (
            <div
              className="flex h-full w-full flex-col items-center justify-center px-8 text-center"
              style={{ backgroundColor: 'var(--kite-terminal)' }}
            >
              <Terminal
                className="h-8 w-8 stroke-[1.5]"
                style={{ color: 'var(--kite-muted)' }}
              />
              <h2 className="mt-3 text-[15px] font-semibold">暂无活跃窗口</h2>
              <p className="mt-1 max-w-xs text-[13px]" style={{ color: 'var(--kite-muted)' }}>
                新建窗口将在本机 tmux 会话 <span className="font-mono">agy</span> 中启动。
              </p>
              <button
                type="button"
                onClick={() => setNewModalOpen(true)}
                className="mt-4 rounded-xl px-5 py-2.5 text-[14px] font-medium active:opacity-80"
                style={{
                  backgroundColor: 'var(--kite-accent)',
                  color: 'var(--kite-accent-fg)',
                }}
              >
                新建窗口
              </button>
            </div>
          )}
        </section>

        {/* Contextual Approval Card: strictly for the active session */}
        {activeApproval && (
          <ApprovalDrawer
            approval={activeApproval}
            queueCount={activeSessionApprovals.length}
            onResolve={handleResolveApproval}
            onError={showToast}
          />
        )}

        {/* Slim non-intrusive jump banner when ANOTHER session has pending approvals */}
        {!activeApproval && otherSessionApprovals.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const targetId = otherSessionApprovals[0].sessionId;
              if (targetId) setActiveSessionId(targetId);
            }}
            className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] active:opacity-75"
            style={{
              backgroundColor: 'var(--kite-surface)',
              borderColor: 'var(--kite-border-strong)',
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: 'var(--kite-warn)' }}
              />
              <span className="truncate">
                窗口「
                {otherSessionApprovals[0].sessionTitle ||
                  sessions.find((s) => s.id === otherSessionApprovals[0].sessionId)?.title ||
                  '其他会话'}
                」有待审批
                {otherSessionApprovals.length > 1 ? `（共 ${otherSessionApprovals.length} 条）` : ''}
              </span>
            </div>
            <span
              className="flex shrink-0 items-center gap-0.5 font-medium"
              style={{ color: 'var(--kite-accent)' }}
            >
              前往处理
              <ChevronRight className="h-3.5 w-3.5" />
            </span>
          </button>
        )}

        {/* External non-tmux approval (explicitly labeled as external terminal, never confused with active session) */}
        {!activeApproval && otherSessionApprovals.length === 0 && externalApprovals.length > 0 && (
          <ApprovalDrawer
            approval={externalApprovals[0]}
            queueCount={externalApprovals.length}
            sessionTitle="外部终端（非 tmux 窗口）"
            onResolve={handleResolveApproval}
            onError={showToast}
          />
        )}

        {/* Interactive Question Drawer for ACP ask_question */}
        {!activeApproval && activeSession?.pendingQuestion && (
          <QuestionDrawer
            question={activeSession.pendingQuestion}
            onSubmit={async (formatted) => {
              await handleSendText(formatted);
              clearKiteNotifications({ sessionId: activeSession.id, clearAll: false });
            }}
            onError={showToast}
          />
        )}

        {/* Contextual Question Banner when tmux agy triggers ask_question while user is in Reader mode */}
        {!activeApproval &&
          !activeSession?.pendingQuestion &&
          viewMode === 'reader' &&
          activeSession?.lastSummary?.startsWith('等待选择:') && (
            <button
              type="button"
              onClick={() => {
                setViewMode('terminal');
                setNavKeysSignal((n) => n + 1);
              }}
              className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] active:opacity-75"
              style={{
                backgroundColor: 'var(--kite-surface)',
                borderColor: 'var(--kite-border-strong)',
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--kite-accent)' }}
                />
                <span className="truncate">
                  {activeSession.lastSummary}
                </span>
              </div>
              <span
                className="flex shrink-0 items-center gap-0.5 font-medium"
                style={{ color: 'var(--kite-accent)' }}
              >
                前往选择
                <ChevronRight className="h-3.5 w-3.5" />
              </span>
            </button>
          )}

        {/* Composer & Terminal Key Bar */}
        <ComposerBar
          sessionId={activeSession?.id || null}
          viewMode={viewMode}
          isRunning={activeSession?.status === 'running'}
          disabled={!activeSession}
          navKeysSignal={navKeysSignal}
          queuedMessages={activeSession?.queuedMessages || []}
          onSendText={handleSendText}
          onEnqueueText={handleEnqueueText}
          onRemoveQueued={handleRemoveQueued}
          onSendQueuedNow={handleSendQueuedNow}
          onClearQueue={handleClearQueue}
          onSendKey={handleSendKey}
          onUploadFile={handleUploadFile}
          onOpenModelPicker={handleOpenModelPicker}
          onOpenUsage={handleOpenUsage}
          onOpenArtifacts={(tab) => handleOpenArtifacts(tab || 'all')}
          onOpenResume={() => setResumeOpen(true)}
          onError={showToast}
        />
      </main>

      {/* Modals */}
      <ModelPickerModal
        open={modelPickerOpen}
        onClose={() => setModelPickerOpen(false)}
        modelsInfo={modelsInfo}
        currentModelId={activeSession?.model || null}
        isAcp={activeSession?.backend === 'acp'}
        currentMode={activeSession?.mode || 'default'}
        usageUsed={activeSession?.usageUsed || 0}
        usageSize={activeSession?.usageSize || 0}
        loading={modelsLoading}
        onRefresh={() => refreshModels(true)}
        onSelectModel={handleSelectModel}
        onSelectMode={handleSelectMode}
      />

      <ResumeModal
        open={resumeOpen}
        onClose={() => setResumeOpen(false)}
        defaultCwd={activeSession?.cwd || projects[0]?.path || homeDir}
        onResumeInNewWindow={handleResumeInNewWindow}
        onFallbackTerminalResume={handleFallbackTerminalResume}
      />

      <ArtifactsModal
        open={artifactsOpen}
        onClose={() => {
          setArtifactsOpen(false);
          setArtifactsInitialItem(null);
        }}
        sessionId={activeSession?.id || null}
        sessionTitle={activeSession?.title}
        artifacts={artifacts}
        loading={artifactsLoading}
        error={artifactsError}
        initialTab={artifactsInitialTab}
        initialArtifact={artifactsInitialItem}
        onRefresh={() => {
          if (activeSession?.id) refreshArtifacts(activeSession.id);
        }}
      />

      <UsageModal
        open={usageOpen}
        onClose={() => setUsageOpen(false)}
        usage={usage}
        loading={usageLoading}
        error={usageError}
        onRefresh={() => refreshUsage(true)}
      />
      <NewSessionModal
        open={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        projects={projects}
        homeDir={homeDir}
        onCreate={handleCreateSession}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        themeId={themeId}
        onChangeTheme={setThemeId}
        fontSize={fontSize}
        onChangeFontSize={handleChangeFontSize}
        defaultViewMode={defaultViewMode}
        onChangeDefaultViewMode={handleChangeDefaultViewMode}
        settings={settings}
        tailscaleUser={tailscaleUser}
        onUpdateApprovalMode={async (mode: ApprovalMode) => {
          const res = await api.updateSettings({ approvalMode: mode });
          setSettings(res.settings);
        }}
        onEnablePush={async () => {
          const res = await enableWebPush(vapidPublicKey);
          return res.message;
        }}
        onTestPush={async () => {
          const res = await api.testPush();
          if (res.sent > 0) {
            return `已向 ${res.sent} 台设备发送测试通知，请查看锁屏或通知中心。`;
          }
          if (res.errors && res.errors.length > 0) {
            return `推送失败：${res.errors[0]}`;
          }
          return '未找到已订阅设备，请先点击「开启或刷新推送」。';
        }}
        onResetPush={async () => {
          await api.resetPushSubscriptions();
          return '已清空所有旧设备订阅；如需接收通知，请点「开启或刷新推送」重新绑定当前设备。';
        }}
        onSimulateApproval={async () => {
          await api.simulateApproval(activeSession?.id);
        }}
        onLogout={() => {
          clearToken();
          setTokenState('');
          setSettingsOpen(false);
        }}
      />
    </div>
  );
}
