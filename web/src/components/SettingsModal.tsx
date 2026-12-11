import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { KITE_THEMES, type ThemeId } from '../themes';
import type { ApprovalMode, KiteSettings } from '../types';
import type { PaneViewMode } from './TerminalPane';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  themeId: ThemeId;
  onChangeTheme: (id: ThemeId) => void;
  fontSize: number;
  onChangeFontSize: (size: number) => void;
  defaultViewMode: PaneViewMode;
  onChangeDefaultViewMode: (mode: PaneViewMode) => void;
  settings: KiteSettings;
  tailscaleUser?: string | null;
  onUpdateApprovalMode: (mode: ApprovalMode) => Promise<void>;
  onEnablePush: () => Promise<string>;
  onTestPush: () => Promise<string>;
  onResetPush?: () => Promise<string>;
  onSimulateApproval: () => Promise<void>;
  onLogout: () => void;
}

const APPROVAL_MODES: { id: ApprovalMode; title: string; desc: string }[] = [
  {
    id: 'smart',
    title: '权限模式（默认）',
    desc: '沙箱外命令与高危命令推送至手机审批，常规写文件自动放行',
  },
  {
    id: 'always',
    title: '严格模式',
    desc: '所有命令执行与文件修改均在手机确认后执行',
  },
  {
    id: 'off',
    title: '仅完工通知',
    desc: '不拦截工具调用，仅在任务结束时推送通知',
  },
];

export function SettingsModal({
  open,
  onClose,
  themeId,
  onChangeTheme,
  fontSize,
  onChangeFontSize,
  defaultViewMode,
  onChangeDefaultViewMode,
  settings,
  tailscaleUser,
  onUpdateApprovalMode,
  onEnablePush,
  onTestPush,
  onResetPush,
  onSimulateApproval,
  onLogout,
}: SettingsModalProps) {
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const el = panelRef.current;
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
        if (dx > 8 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          lock = 'horizontal';
        } else if (Math.abs(dy) > 8) {
          lock = 'vertical';
          return;
        } else {
          return;
        }
      }
      e.preventDefault();
      lastOffset = Math.max(0, dx);
      setDragOffsetX(lastOffset);
    };
    const onEnd = () => {
      const shouldClose = lock === 'horizontal' && lastOffset > 64;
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

  if (!open) return null;

  const runAction = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const msg = await fn();
      if (msg) setStatusMsg(msg);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end sm:items-center sm:justify-center">
      <div
        className="animate-fade-in fixed inset-0 bg-black/55 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className="animate-slide-in-right pb-safe relative z-10 flex h-full w-[88vw] max-w-md flex-col overflow-hidden border-l shadow-xl sm:h-auto sm:max-h-[88vh] sm:w-full sm:rounded-2xl sm:border"
        style={{
          backgroundColor: 'var(--kite-bg)',
          borderColor: 'var(--kite-border)',
          ...(dragOffsetX !== 0
            ? { transform: `translate3d(${dragOffsetX}px, 0, 0)`, transition: 'none' }
            : {}),
        }}
      >
        {/* iOS Sheet Header */}
        <div
          className="pt-safe flex items-center justify-between border-b px-4 pb-3 sm:pt-3"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          <span className="w-10" />
          <h3 className="text-[15px] font-semibold">设置</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-10 text-right text-[15px] font-semibold active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            完成
          </button>
        </div>

        {/* Inset Grouped Sections */}
        <div className="flex-1 overflow-y-auto px-4 pb-6 pt-4">
          {/* Section 1: Display */}
          <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
            显示
          </div>
          <div
            className="overflow-hidden rounded-xl"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            {/* Theme row */}
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-[14px]">外观</span>
              <div
                className="grid grid-cols-3 rounded-[8px] p-0.5"
                style={{ backgroundColor: 'var(--kite-bg)' }}
              >
                {(Object.keys(KITE_THEMES) as ThemeId[]).map((id) => {
                  const t = KITE_THEMES[id];
                  const active = themeId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onChangeTheme(id)}
                      className="rounded-[6px] px-3 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--kite-surface-2)' : 'transparent',
                        color: active ? 'var(--kite-text)' : 'var(--kite-muted)',
                      }}
                    >
                      {t.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />

            {/* Font size row */}
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-[14px]">终端字号</span>
              <div className="flex items-center gap-1">
                {[11, 12, 13, 14, 15].map((size) => {
                  const active = fontSize === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => onChangeFontSize(size)}
                      className="h-7 w-7 rounded-lg text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--kite-accent)' : 'var(--kite-bg)',
                        color: active ? 'var(--kite-accent-fg)' : 'var(--kite-text)',
                      }}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Default view mode row */}
            <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div>
                <div className="text-[14px]">默认视图</div>
                <div className="text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                  阅读模式自动关闭终端流，更省流量
                </div>
              </div>
              <div
                className="grid shrink-0 grid-cols-2 rounded-[8px] p-0.5"
                style={{ backgroundColor: 'var(--kite-bg)' }}
              >
                {[
                  { id: 'reader' as PaneViewMode, label: '阅读' },
                  { id: 'terminal' as PaneViewMode, label: '终端' },
                ].map((opt) => {
                  const active = defaultViewMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeDefaultViewMode(opt.id)}
                      className="rounded-[6px] px-3 py-1 text-xs font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--kite-surface-2)' : 'transparent',
                        color: active ? 'var(--kite-text)' : 'var(--kite-muted)',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Section 2: Approval Policy */}
          <div className="mt-5 px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
            审批策略
          </div>
          <div
            className="overflow-hidden rounded-xl"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            {APPROVAL_MODES.map((m, idx) => {
              const active = settings.approvalMode === m.id;
              return (
                <div key={m.id}>
                  {idx > 0 && (
                    <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runAction(() => onUpdateApprovalMode(m.id))}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:opacity-70"
                  >
                    <div className="min-w-0">
                      <div className="text-[14px]">{m.title}</div>
                      <div className="mt-0.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                        {m.desc}
                      </div>
                    </div>
                    {active && (
                      <Check
                        className="h-4 w-4 shrink-0 stroke-[2.5]"
                        style={{ color: 'var(--kite-accent)' }}
                      />
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Section 3: Push Notifications */}
          <div className="mt-5 px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
            推送通知
          </div>
          <div
            className="overflow-hidden rounded-xl"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            <div className="flex items-center justify-between px-4 py-2.5 text-[14px]">
              <span>订阅状态</span>
              <span
                className="text-[13px]"
                style={{
                  color: settings.pushEnabled ? 'var(--kite-green)' : 'var(--kite-muted)',
                }}
              >
                {settings.pushEnabled ? `已绑定 ${settings.subscriptionCount} 台设备` : '未开启'}
              </span>
            </div>

            <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />

            <button
              type="button"
              disabled={busy}
              onClick={() => runAction(onEnablePush)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[14px] active:opacity-60 disabled:opacity-40"
              style={{ color: 'var(--kite-accent)' }}
            >
              开启或刷新推送
            </button>

            <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />

            <button
              type="button"
              disabled={busy || !settings.pushEnabled}
              onClick={() => runAction(onTestPush)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[14px] active:opacity-60 disabled:opacity-40"
              style={{ color: 'var(--kite-accent)' }}
            >
              发送测试通知
            </button>

            <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(async () => {
                  await onSimulateApproval();
                  onClose();
                })
              }
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[14px] active:opacity-60 disabled:opacity-40"
              style={{ color: 'var(--kite-accent)' }}
            >
              触发模拟审批
            </button>

            {onResetPush && settings.subscriptionCount > 0 && (
              <>
                <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction(onResetPush)}
                  className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[14px] active:opacity-60 disabled:opacity-40"
                  style={{ color: 'var(--kite-danger)' }}
                >
                  清空全部设备推送订阅
                </button>
              </>
            )}
          </div>

          {statusMsg && (
            <div
              className="mt-3 rounded-xl px-4 py-2.5 text-[12px] leading-relaxed"
              style={{
                backgroundColor: 'var(--kite-surface)',
                color: 'var(--kite-text-secondary)',
              }}
            >
              {statusMsg}
            </div>
          )}

          {/* Section 4: Account / Token */}
          <div className="mt-6">
            {tailscaleUser && (
              <div
                className="mb-2.5 rounded-xl px-4 py-2.5 text-[12px]"
                style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
              >
                已通过 Tailscale 身份免密验证：<span className="font-mono">{tailscaleUser}</span>
              </div>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="w-full rounded-xl py-2.5 text-center text-[14px] font-medium active:opacity-60"
              style={{
                backgroundColor: 'var(--kite-surface)',
                color: 'var(--kite-danger)',
              }}
            >
              清除本地访问 Token
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
