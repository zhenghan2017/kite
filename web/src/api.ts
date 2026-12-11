import type {
  ApprovalMode,
  ApprovalScope,
  AuthStatusResponse,
  BootstrapResponse,
  GitStatusResponse,
  KiteSession,
  KiteSettings,
  ModelsInfo,
  QueuedMessage,
  SavedConversation,
  SessionArtifact,
  UsageInfo,
} from './types';

const TOKEN_STORAGE_KEY = 'kite_auth_token';

export function initTokenFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('token');
  const hasBust = params.has('_r');
  if (urlToken) {
    localStorage.setItem(TOKEN_STORAGE_KEY, urlToken);
    params.delete('token');
  }
  if (hasBust) {
    params.delete('_r');
  }
  if (urlToken || hasBust) {
    const cleanQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);
  }
  return urlToken || localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function getToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
}

export function clearToken() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function buildWsUrl(pathname: string, params: Record<string, string | number> = {}): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}${pathname}`);
  const tok = getToken();
  if (tok) url.searchParams.set('token', tok);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  const tok = getToken();
  if (tok) headers.set('x-kite-token', tok);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    throw new Error('UNAUTHORIZED');
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function buildArtifactRawUrl(
  sessionId: string,
  artifactId: string,
  download = false
): string {
  const params = new URLSearchParams();
  const tok = getToken();
  if (tok) params.set('token', tok);
  if (download) params.set('download', '1');
  const qs = params.toString();
  return `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifactId)}/raw${qs ? `?${qs}` : ''}`;
}

export const api = {
  authStatus: () => request<AuthStatusResponse>('/api/auth/status'),
  bootstrap: () => request<BootstrapResponse>('/api/bootstrap'),
  createSession: (body: {
    title?: string;
    cwd?: string;
    agentType: string;
    customCommand?: string;
    skipPermissions?: boolean;
    resumeConversationId?: string;
    backend?: 'acp' | 'tmux';
  }) => request<{ session: KiteSession }>('/api/sessions', { method: 'POST', body: JSON.stringify(body) }),
  handoffTerminal: (sessionId: string) =>
    request<{ session: KiteSession }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/handoff-terminal`,
      { method: 'POST' }
    ),
  getConversations: (limit = 40) =>
    request<{ ok: boolean; conversations: SavedConversation[] }>(`/api/conversations?limit=${limit}`),
  getGitDiff: (sessionId: string) =>
    request<GitStatusResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git`),
  renameSession: (id: string, title: string) =>
    request<{ session: KiteSession }>(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  sendInput: (id: string, body: { text?: string; key?: string; pressEnter?: boolean }) =>
    request<{ ok: boolean }>(`/api/sessions/${id}/input`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  enqueueMessage: (id: string, text: string) =>
    request<{ ok: boolean; item: QueuedMessage; queue: QueuedMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/queue`,
      { method: 'POST', body: JSON.stringify({ text }) }
    ),
  removeQueuedMessage: (id: string, msgId: string) =>
    request<{ ok: boolean; queue: QueuedMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(msgId)}`,
      { method: 'DELETE' }
    ),
  sendQueuedNow: (id: string, msgId: string) =>
    request<{ ok: boolean; queue: QueuedMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(msgId)}/send-now`,
      { method: 'POST' }
    ),
  clearQueue: (id: string) =>
    request<{ ok: boolean; queue: QueuedMessage[] }>(
      `/api/sessions/${encodeURIComponent(id)}/queue`,
      { method: 'DELETE' }
    ),
  uploadFile: (id: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ ok: boolean; path: string; filename: string }>(`/api/sessions/${id}/upload`, {
      method: 'POST',
      body: fd,
    });
  },
  resolveApproval: (
    approvalId: string,
    decision: 'allow' | 'deny' | 'ask',
    scope: ApprovalScope = 'once',
    reason = ''
  ) =>
    request<{ ok: boolean }>(`/api/approvals/${approvalId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision, scope, reason }),
    }),
  simulateApproval: (sessionId?: string) =>
    request<{ ok: boolean }>('/api/approvals/simulate', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  updateSettings: (patch: { approvalMode?: ApprovalMode }) =>
    request<{ ok: boolean; settings: KiteSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  subscribePush: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean; subscriptionCount: number }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription }),
    }),
  unsubscribePush: (endpoint: string) =>
    request<{ ok: boolean; subscriptionCount: number }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
  resetPushSubscriptions: () =>
    request<{ ok: boolean; subscriptionCount: number }>('/api/push/reset', {
      method: 'POST',
    }),
  testPush: () =>
    request<{ ok: boolean; sent: number; failed: number; errors?: string[] }>('/api/push/test', {
      method: 'POST',
    }),
  getUsage: (refresh = false) =>
    request<{ ok: boolean; usage: UsageInfo }>(`/api/usage${refresh ? '?refresh=1' : ''}`),
  getModels: (refresh = false) =>
    request<{ ok: boolean; models: ModelsInfo }>(`/api/models${refresh ? '?refresh=1' : ''}`),
  setSessionModel: (sessionId: string, modelId: string) =>
    request<{ ok: boolean; model: string; session: KiteSession }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/model`,
      { method: 'POST', body: JSON.stringify({ modelId }) }
    ),
  setSessionMode: (sessionId: string, modeId: string) =>
    request<{ ok: boolean; mode: string; session: KiteSession }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/mode`,
      { method: 'POST', body: JSON.stringify({ modeId }) }
    ),
  getTurns: (sessionId: string) =>
    request<{
      turns: import('./types').WindowTurn[];
      scrollInfo: import('./types').ScrollInfo;
      totalLines: number;
      source: 'acp' | 'transcript' | 'tmux';
      liveState?: {
        turnActive: boolean;
        liveText: string;
        liveThought?: string;
        liveStep: string;
        toolCalls: import('./types').LiveToolCall[];
        steps?: import('./types').TodoStep[];
        timeline?: import('./types').ProcessTimelineItem[];
        usage: { used: number; size: number } | null;
      } | null;
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/turns`),
  getArtifacts: (sessionId: string) =>
    request<{ ok: boolean; artifacts: SessionArtifact[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`
    ),
  getArtifactText: (sessionId: string, artifactId: string) =>
    request<{
      ok: boolean;
      id: string;
      name: string;
      kind: string;
      ext: string;
      size: number;
      truncated: boolean;
      content: string;
    }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifactId)}/text`
    ),
};

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function isIOSDevice(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function isStandalonePwa(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

/**
 * Silently re-registers an already-granted PushSubscription with the server on app launch
 * so iOS notifications keep working seamlessly after server restarts or config refreshes.
 */
export async function syncExistingWebPush(vapidPublicKey: string): Promise<boolean> {
  if (!vapidPublicKey) return false;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
      });
    }
    await api.subscribePush(sub.toJSON());
    return true;
  } catch {
    return false;
  }
}

export async function clearKiteNotifications(opts?: {
  sessionId?: string | null;
  approvalId?: string | null;
  clearAll?: boolean;
}): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const payload = {
    sessionId: opts?.sessionId || null,
    approvalId: opts?.approvalId || null,
    clearAll: opts?.clearAll ?? true,
  };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;
    // Close directly from window context (instant) AND notify active SW
    if (typeof reg.getNotifications === 'function') {
      const list = await reg.getNotifications();
      for (const n of list) {
        const d = (n.data || {}) as Record<string, unknown>;
        const shouldClose =
          payload.clearAll ||
          (payload.approvalId && d.approvalId === payload.approvalId) ||
          (payload.sessionId && d.sessionId === payload.sessionId) ||
          d.type === 'done' ||
          d.type === 'info';
        if (shouldClose) n.close();
      }
    }
    reg.active?.postMessage({ type: 'KITE_CLEAR_NOTIFICATIONS', ...payload });
    const navWithBadge = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    if (typeof navWithBadge.clearAppBadge === 'function') {
      await navWithBadge.clearAppBadge().catch(() => {});
    }
  } catch {
    // ignore unsupported environments
  }
}

export async function enableWebPush(vapidPublicKey: string): Promise<{ ok: boolean; message: string }> {
  if (isIOSDevice() && !isStandalonePwa()) {
    return {
      ok: false,
      message:
        'iOS 系统要求必须先点击 Safari 底部「分享 → 添加到主屏幕」，再从桌面「Kite」图标打开才能开启系统通知。',
    };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return {
      ok: false,
      message:
        '当前浏览器不支持 Web Push。在 iPhone 上请先用 Safari 打开 HTTPS 链接并「添加到主屏幕」，再从桌面图标打开。',
    };
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, message: '通知权限被拒绝，请在 iPhone 设置 → 通知 → Kite 中开启。' };
  }

  const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  await navigator.serviceWorker.ready;

  // Unsubscribe stale subscription on both browser & server before creating a fresh one
  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    try {
      await api.unsubscribePush(existing.endpoint).catch(() => {});
      await existing.unsubscribe();
    } catch {
      // ignore
    }
  }

  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
  });
  await api.subscribePush(sub.toJSON());

  // Immediately verify end-to-end delivery with Apple APNs
  const testRes = await api.testPush();
  if (testRes.sent > 0) {
    return { ok: true, message: 'iOS 推送已开启，并已发送一条验证通知，请留意系统通知横幅。' };
  }
  const errDetail = testRes.errors?.[0] ? `（${testRes.errors[0]}）` : '';
  return {
    ok: false,
    message: `已保存订阅，但推送通道返回异常${errDetail}，请稍后重试。`,
  };
}
