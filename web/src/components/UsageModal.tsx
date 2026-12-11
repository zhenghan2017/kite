import { RefreshCw } from 'lucide-react';
import type { UsageInfo } from '../types';

interface UsageModalProps {
  open: boolean;
  onClose: () => void;
  usage: UsageInfo | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export function getQuotaColor(percent: number): string {
  if (percent <= 15) return 'var(--kite-danger)';
  if (percent <= 40) return 'var(--kite-warn)';
  return 'var(--kite-green)';
}

function formatResetTime(iso: string | null): string {
  if (!iso) return '满额可用';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = date.getTime() - Date.now();
  const timeStr = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  let relative = '';
  if (diffMs > 0) {
    const mins = Math.round(diffMs / 60000);
    if (mins < 60) relative = ` · ${mins} 分钟后重置`;
    else if (mins < 1440) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      relative = m > 0 ? ` · ${h} 小时 ${m} 分后重置` : ` · ${h} 小时后重置`;
    } else {
      const d = Math.floor(mins / 1440);
      const h = Math.floor((mins % 1440) / 60);
      relative = h > 0 ? ` · ${d} 天 ${h} 小时后重置` : ` · ${d} 天后重置`;
    }
  }

  if (isToday) return `今日 ${timeStr}${relative}`;
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${monthDay} ${timeStr}${relative}`;
}

function formatWindowLabel(window: string, fallback: string): string {
  if (window === '5h') return '5 小时额度';
  if (window === 'weekly') return '每周额度';
  return fallback;
}

function formatModelsList(desc: string): string {
  return desc.replace(/^Models within this group:\s*/i, '包含模型：');
}

export function UsageModal({
  open,
  onClose,
  usage,
  loading,
  error,
  onRefresh,
}: UsageModalProps) {
  if (!open) return null;

  const updatedText = usage?.fetchedAt
    ? new Date(usage.fetchedAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className="pb-safe relative z-10 flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl"
        style={{ backgroundColor: 'var(--kite-bg)' }}
      >
        {/* iOS Sheet Header */}
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="flex items-center gap-1 text-[14px] active:opacity-60 disabled:opacity-40"
            style={{ color: 'var(--kite-accent)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <h3 className="text-[15px] font-semibold">模型额度</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-12 text-right text-[15px] font-semibold active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            完成
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-4 pb-6 pt-4">
          {error && (
            <div
              className="mb-4 rounded-xl px-4 py-3 text-[13px]"
              style={{
                backgroundColor: 'var(--kite-danger-soft)',
                color: 'var(--kite-danger)',
              }}
            >
              {error}
            </div>
          )}

          {!usage && loading ? (
            <div
              className="rounded-xl px-4 py-10 text-center text-[13px]"
              style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
            >
              正在查询 Antigravity 账户额度...
            </div>
          ) : !usage || usage.groups.length === 0 ? (
            <div
              className="rounded-xl px-4 py-8 text-center"
              style={{ backgroundColor: 'var(--kite-surface)' }}
            >
              <p className="text-[13px]" style={{ color: 'var(--kite-muted)' }}>
                暂无额度数据
              </p>
              <button
                type="button"
                onClick={onRefresh}
                className="mt-3 text-[13px] font-medium"
                style={{ color: 'var(--kite-accent)' }}
              >
                重新查询
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {usage.groups.map((group) => (
                <div key={group.name}>
                  <div
                    className="px-3 pb-1.5 text-[12px] font-medium"
                    style={{ color: 'var(--kite-muted)' }}
                  >
                    {group.name}
                  </div>
                  <div
                    className="overflow-hidden rounded-xl"
                    style={{ backgroundColor: 'var(--kite-surface)' }}
                  >
                    {group.buckets.map((bucket, idx) => {
                      const pct = Math.max(0, Math.min(100, bucket.remainingPercent));
                      const barColor = getQuotaColor(pct);
                      return (
                        <div key={bucket.id || idx}>
                          {idx > 0 && (
                            <div
                              className="ml-4 h-px"
                              style={{ backgroundColor: 'var(--kite-border)' }}
                            />
                          )}
                          <div className="px-4 py-3">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-[14px] font-medium">
                                {formatWindowLabel(bucket.window, bucket.name)}
                              </span>
                              <span
                                className="font-mono text-[15px] font-semibold tabular-nums"
                                style={{ color: barColor }}
                              >
                                {pct}%
                              </span>
                            </div>

                            {/* Crisp iOS-style thin progress bar */}
                            <div
                              className="mt-2 h-[5px] w-full overflow-hidden rounded-full"
                              style={{ backgroundColor: 'var(--kite-surface-2)' }}
                            >
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: barColor,
                                }}
                              />
                            </div>

                            <div
                              className="mt-1.5 text-[11px]"
                              style={{ color: 'var(--kite-muted)' }}
                            >
                              {formatResetTime(bucket.resetTime)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {group.description && (
                    <p
                      className="mt-1.5 px-3 text-[11px] leading-relaxed"
                      style={{ color: 'var(--kite-muted)' }}
                    >
                      {formatModelsList(group.description)}
                    </p>
                  )}
                </div>
              ))}

              {updatedText && (
                <p className="px-3 text-center text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                  更新于 {updatedText} · 数据来自 <span className="font-mono">agy usage</span>
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
