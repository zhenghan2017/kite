import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X, Trash2, Pencil, Check, ChevronRight } from 'lucide-react';
import type { KiteSession, PendingApproval, UsageInfo } from '../types';
import { getQuotaColor } from './UsageModal';

interface InboxDrawerProps {
  open: boolean;
  onClose: () => void;
  sessions: KiteSession[];
  activeSessionId: string | null;
  pendingApprovals: PendingApproval[];
  usage: UsageInfo | null;
  onOpenUsage: () => void;
  onSelectSession: (id: string) => void;
  onOpenNewSession: () => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
}

function formatRelative(ts: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
  return `${Math.floor(diff / 86400)}天前`;
}

export function InboxDrawer({
  open,
  onClose,
  sessions,
  activeSessionId,
  pendingApprovals,
  usage,
  onOpenUsage,
  onSelectSession,
  onOpenNewSession,
  onDeleteSession,
  onRenameSession,
}: InboxDrawerProps) {
  const [filter, setFilter] = useState<'all' | 'approval' | 'running'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null);
      setEditingId(null);
    }
  }, [open]);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const el = drawerPanelRef.current;
    if (!el) return;
    let startX = 0;
    let startY = 0;
    let lock: 'none' | 'horizontal' | 'vertical' = 'none';
    let lastOffset = 0;

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      lock = 'none';
      lastOffset = 0;
      setDragOffsetX(0);
    };
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1 || lock === 'vertical') return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (lock === 'none') {
        if (dx < -8 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          lock = 'horizontal';
        } else if (Math.abs(dy) > 8) {
          lock = 'vertical';
          return;
        } else {
          return;
        }
      }
      e.preventDefault();
      lastOffset = Math.min(0, dx);
      setDragOffsetX(lastOffset);
    };
    const onEnd = () => {
      const shouldClose = lock === 'horizontal' && lastOffset < -64;
      lock = 'none';
      lastOffset = 0;
      setDragOffsetX(0);
      if (shouldClose) onCloseRef.current();
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [open]);

  const filtered = useMemo(
    () =>
      sessions.filter((s) => {
        if (filter === 'approval') return s.status === 'waiting_approval' || Boolean(s.pendingApproval);
        if (filter === 'running') return s.status === 'running';
        return true;
      }),
    [sessions, filter]
  );

  // Group windows by tmux session name (`agy` first, then alphabetical)
  const grouped = useMemo(() => {
    const map = new Map<string, KiteSession[]>();
    for (const s of filtered) {
      const groupName = s.tmuxSession || 'tmux';
      const list = map.get(groupName) || [];
      list.push(s);
      map.set(groupName, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === 'agy' && b !== 'agy') return -1;
      if (b === 'agy' && a !== 'agy') return 1;
      return a.localeCompare(b);
    });
  }, [filtered]);

  const approvalCount = pendingApprovals.length;

  const content = (
    <div
      className="flex h-full flex-col border-r"
      style={{ backgroundColor: 'var(--kite-bg)', borderColor: 'var(--kite-border)' }}
    >
      {/* Clean iOS Navigation Header */}
      <div
        className="pt-safe flex items-center justify-between border-b px-4 pb-3"
        style={{ borderColor: 'var(--kite-border)' }}
      >
        <div>
          <h2 className="text-[17px] font-semibold tracking-tight">窗口</h2>
          <p className="text-[11px]" style={{ color: 'var(--kite-muted)' }}>
            {sessions.length} 个 tmux 窗口
            {approvalCount > 0 ? ` · ${approvalCount} 待审批` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenNewSession}
            className="flex h-8 w-8 items-center justify-center rounded-lg active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
            title="在 agy 会话新建窗口"
          >
            <Plus className="h-5 w-5 stroke-[2]" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg active:opacity-60 lg:hidden"
            style={{ color: 'var(--kite-muted)' }}
            title="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* iOS Segmented Control */}
      <div className="px-3 pt-3 pb-1">
        <div
          className="grid grid-cols-3 rounded-[9px] p-0.5"
          style={{ backgroundColor: 'var(--kite-surface)' }}
        >
          {[
            { id: 'all', label: `全部 (${sessions.length})` },
            { id: 'approval', label: approvalCount > 0 ? `待审批 (${approvalCount})` : '待审批' },
            { id: 'running', label: '运行中' },
          ].map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id as 'all' | 'approval' | 'running')}
                className="rounded-[7px] py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--kite-surface-2)' : 'transparent',
                  color:
                    tab.id === 'approval' && approvalCount > 0
                      ? 'var(--kite-warn)'
                      : active
                        ? 'var(--kite-text)'
                        : 'var(--kite-muted)',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inset Grouped Window List by tmux session */}
      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {grouped.length === 0 ? (
          <div
            className="mt-6 rounded-xl px-4 py-8 text-center"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            <p className="text-xs" style={{ color: 'var(--kite-muted)' }}>
              暂无符合条件的窗口
            </p>
            <button
              type="button"
              onClick={onOpenNewSession}
              className="mt-3 text-xs font-medium active:opacity-60"
              style={{ color: 'var(--kite-accent)' }}
            >
              在 agy 中新建窗口
            </button>
          </div>
        ) : (
          grouped.map(([sessionName, list]) => (
            <div key={sessionName} className="mt-4">
              {/* iOS Inset Grouped Section Header */}
              <div className="flex items-center justify-between px-3 pb-1.5">
                <span
                  className="font-mono text-[11px] font-medium tracking-wide"
                  style={{ color: 'var(--kite-muted)' }}
                >
                  {sessionName === 'acp' ? '原生流式 · ACP' : sessionName}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                  {list.length}
                </span>
              </div>

              {/* Inset Grouped Container */}
              <div
                className="overflow-hidden rounded-xl"
                style={{ backgroundColor: 'var(--kite-surface)' }}
              >
                {list.map((s, idx) => {
                  const isActive = s.id === activeSessionId;
                  const isApproval = s.status === 'waiting_approval' || Boolean(s.pendingApproval);
                  const isRunning = s.status === 'running';
                  const folder = s.cwd.split('/').filter(Boolean).pop() || s.cwd;
                  const cmdLabel = s.currentCommand || s.agentType;

                  return (
                    <div
                      key={s.id}
                      onClick={() => {
                        if (editingId === s.id || confirmDeleteId === s.id) return;
                        setConfirmDeleteId(null);
                        onSelectSession(s.id);
                        onClose();
                      }}
                      className="relative cursor-pointer transition-colors"
                      style={{
                        backgroundColor: isActive ? 'var(--kite-fill-selected)' : 'transparent',
                      }}
                    >
                      {/* Hairline inset separator */}
                      {idx > 0 && (
                        <div
                          className="ml-8 h-px"
                          style={{ backgroundColor: 'var(--kite-border)' }}
                        />
                      )}

                      <div className="flex items-start gap-2.5 px-3 py-2.5">
                        {/* Minimal status dot */}
                        <span
                          className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: isApproval
                              ? 'var(--kite-warn)'
                              : isRunning
                                ? 'var(--kite-green)'
                                : 'var(--kite-muted)',
                            opacity: isApproval || isRunning ? 1 : 0.45,
                          }}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            {editingId === s.id ? (
                              <div
                                className="flex flex-1 items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  value={editTitle}
                                  onChange={(e) => setEditTitle(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && editTitle.trim()) {
                                      onRenameSession(s.id, editTitle.trim());
                                      setEditingId(null);
                                    } else if (e.key === 'Escape') {
                                      setEditingId(null);
                                    }
                                  }}
                                  autoFocus
                                  className="w-full rounded-md border px-2 py-0.5 text-sm outline-none"
                                  style={{
                                    backgroundColor: 'var(--kite-bg)',
                                    borderColor: 'var(--kite-accent)',
                                    color: 'var(--kite-text)',
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (editTitle.trim()) onRenameSession(s.id, editTitle.trim());
                                    setEditingId(null);
                                  }}
                                  className="p-1"
                                  style={{ color: 'var(--kite-accent)' }}
                                >
                                  <Check className="h-4 w-4" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex min-w-0 items-baseline gap-1.5">
                                <span className="truncate text-[14px] font-medium leading-tight">
                                  {s.title}
                                </span>
                                {s.backend === 'acp' ? (
                                  <span
                                    className="shrink-0 rounded px-1 py-0.5 font-mono text-[9.5px] font-medium"
                                    style={{
                                      backgroundColor: 'var(--kite-accent-soft)',
                                      color: 'var(--kite-accent)',
                                    }}
                                  >
                                    ACP
                                  </span>
                                ) : (
                                  <span
                                    className="shrink-0 font-mono text-[11px]"
                                    style={{ color: 'var(--kite-muted)' }}
                                  >
                                    #{s.tmuxWindowIndex ?? 0}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* Quiet action buttons / Native inline delete confirmation */}
                            {editingId !== s.id && (
                              <div
                                className="flex shrink-0 items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {confirmDeleteId === s.id ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDeleteId(null);
                                        onDeleteSession(s.id);
                                      }}
                                      className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-white active:opacity-75"
                                      style={{ backgroundColor: 'var(--kite-danger)' }}
                                    >
                                      确认关闭
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="rounded-md px-1.5 py-0.5 text-[11px] active:opacity-60"
                                      style={{
                                        backgroundColor: 'var(--kite-surface-2)',
                                        color: 'var(--kite-muted)',
                                      }}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDeleteId(null);
                                        setEditingId(s.id);
                                        setEditTitle(s.title);
                                      }}
                                      className="rounded-md p-1 opacity-60 hover:opacity-100"
                                      style={{ color: 'var(--kite-muted)' }}
                                      title="重命名窗口"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(s.id)}
                                      className="rounded-md p-1 opacity-60 hover:opacity-100"
                                      style={{ color: 'var(--kite-danger)' }}
                                      title="关闭此窗口"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Subtitle: approval / summary or folder + command */}
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-[12px]">
                            <span
                              className="truncate"
                              style={{
                                color: isApproval ? 'var(--kite-warn)' : 'var(--kite-muted)',
                              }}
                            >
                              {s.lastSummary || `${folder} · ${cmdLabel}`}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
                              {Array.isArray(s.queuedMessages) && s.queuedMessages.length > 0 && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--kite-accent-soft)',
                                    color: 'var(--kite-accent)',
                                  }}
                                >
                                  队列 {s.queuedMessages.length}
                                </span>
                              )}
                              <span style={{ color: 'var(--kite-muted)' }}>
                                {formatRelative(s.lastActivityAt)}
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Compact Model Quota Overview + Bottom Action */}
      <div
        className="pb-safe border-t px-3 pt-2.5"
        style={{ borderColor: 'var(--kite-border)' }}
      >
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenUsage();
          }}
          className="mb-2.5 w-full rounded-xl px-3 py-2 text-left active:opacity-75"
          style={{ backgroundColor: 'var(--kite-surface)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium">模型额度</span>
            <ChevronRight className="h-3.5 w-3.5" style={{ color: 'var(--kite-muted)' }} />
          </div>
          {usage && usage.groups.length > 0 ? (
            <div className="mt-1.5 space-y-1.5">
              {usage.groups.slice(0, 2).map((g) => {
                const fiveH = g.buckets.find((b) => b.window === '5h');
                const weekly = g.buckets.find((b) => b.window === 'weekly');
                const shortName = g.name.toLowerCase().includes('gemini') ? 'Gemini' : 'Claude/GPT';
                const primaryPct = fiveH?.remainingPercent ?? weekly?.remainingPercent ?? 100;
                return (
                  <div key={g.name}>
                    <div className="flex items-center justify-between text-[11px]">
                      <span style={{ color: 'var(--kite-muted)' }}>{shortName}</span>
                      <span className="font-mono tabular-nums" style={{ color: 'var(--kite-text-secondary)' }}>
                        {fiveH ? `5h ${fiveH.remainingPercent}%` : ''}
                        {fiveH && weekly ? ' · ' : ''}
                        {weekly ? `周 ${weekly.remainingPercent}%` : ''}
                      </span>
                    </div>
                    <div
                      className="mt-1 h-[3px] w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--kite-surface-2)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(0, Math.min(100, primaryPct))}%`,
                          backgroundColor: getQuotaColor(primaryPct),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--kite-muted)' }}>
              点击查询账户剩余额度
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenNewSession}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-[14px] font-medium active:opacity-80"
          style={{
            backgroundColor: 'var(--kite-accent)',
            color: 'var(--kite-accent-fg)',
          }}
        >
          <Plus className="h-4 w-4 stroke-[2.2]" />
          新建窗口
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden h-full w-72 shrink-0 lg:block">{content}</aside>

      {/* Mobile slide-over drawer (swipe left to close) */}
      {open && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="animate-fade-in fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={onClose}
          />
          <div
            ref={drawerPanelRef}
            className="animate-slide-in-left relative z-10 h-full w-[84vw] max-w-xs shadow-xl"
            style={
              dragOffsetX !== 0
                ? { transform: `translate3d(${dragOffsetX}px, 0, 0)`, transition: 'none' }
                : undefined
            }
          >
            {content}
          </div>
        </div>
      )}
    </>
  );
}
