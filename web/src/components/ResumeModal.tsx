import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Terminal } from 'lucide-react';
import { api } from '../api';
import type { SavedConversation } from '../types';

interface ResumeModalProps {
  open: boolean;
  onClose: () => void;
  defaultCwd: string;
  onResumeInNewWindow: (conv: SavedConversation, cwd: string) => Promise<void>;
  onFallbackTerminalResume: () => void;
}

function formatRelative(ts: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
  return `${Math.floor(diff / 86400)}天前`;
}

export function ResumeModal({
  open,
  onClose,
  defaultCwd,
  onResumeInNewWindow,
  onFallbackTerminalResume,
}: ResumeModalProps) {
  const [conversations, setConversations] = useState<SavedConversation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [resumingId, setResumingId] = useState<string | null>(null);

  const loadList = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getConversations(50);
      setConversations(res.conversations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取历史对话失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setQuery('');
      loadList();
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.firstPrompt.toLowerCase().includes(q) ||
        c.lastPrompt.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
    );
  }, [conversations, query]);

  if (!open) return null;

  const handleResume = async (conv: SavedConversation) => {
    if (resumingId) return;
    setResumingId(conv.id);
    setError(null);
    try {
      await onResumeInNewWindow(conv, defaultCwd);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复对话失败');
    } finally {
      setResumingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className="pb-safe relative z-10 flex h-[84vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl"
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
            onClick={loadList}
            className="flex items-center gap-1 text-[14px] active:opacity-60 disabled:opacity-40"
            style={{ color: 'var(--kite-accent)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <h3 className="text-[15px] font-semibold">恢复历史对话</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-12 text-right text-[15px] font-semibold active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            完成
          </button>
        </div>

        {/* Search Field */}
        <div className="px-4 pt-3">
          <div
            className="flex items-center gap-2 rounded-xl px-3 py-2"
            style={{ backgroundColor: 'var(--kite-surface)' }}
          >
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--kite-muted)' }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索对话内容或 ID"
              className="w-full bg-transparent text-[14px] outline-none placeholder:text-[var(--kite-muted)]"
              style={{ color: 'var(--kite-text)' }}
            />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto px-4 pb-4 pt-3">
          {error && (
            <div
              className="mb-3 rounded-xl px-4 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--kite-danger-soft)',
                color: 'var(--kite-danger)',
              }}
            >
              {error}
            </div>
          )}

          {loading && conversations.length === 0 ? (
            <div
              className="rounded-xl py-10 text-center text-[13px]"
              style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
            >
              正在扫描本机 Antigravity 历史对话...
            </div>
          ) : filtered.length === 0 ? (
            <div
              className="rounded-xl px-4 py-10 text-center text-[13px]"
              style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
            >
              {query ? '未找到匹配的历史对话' : '暂无可恢复的历史对话'}
            </div>
          ) : (
            <div
              className="overflow-hidden rounded-xl"
              style={{ backgroundColor: 'var(--kite-surface)' }}
            >
              {filtered.map((conv, idx) => {
                const isBusy = resumingId === conv.id;
                return (
                  <div key={conv.id}>
                    {idx > 0 && (
                      <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                    )}
                    <button
                      type="button"
                      disabled={Boolean(resumingId)}
                      onClick={() => handleResume(conv)}
                      className="flex w-full flex-col gap-1 px-4 py-3 text-left active:opacity-65 disabled:opacity-50"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[14px] font-medium">
                          {isBusy ? '正在新建窗口恢复...' : conv.title}
                        </span>
                        <span
                          className="shrink-0 text-[11px]"
                          style={{ color: 'var(--kite-muted)' }}
                        >
                          {formatRelative(conv.updatedAt)}
                        </span>
                      </div>
                      {conv.lastPrompt && conv.lastPrompt !== conv.firstPrompt && (
                        <div
                          className="truncate text-[12px]"
                          style={{ color: 'var(--kite-text-secondary)' }}
                        >
                          最近：{conv.lastPrompt}
                        </div>
                      )}
                      <div
                        className="flex items-center gap-2 text-[11px]"
                        style={{ color: 'var(--kite-muted)' }}
                      >
                        <span>{conv.turnCount} 轮对话</span>
                        {conv.artifactCount > 0 && <span>· {conv.artifactCount} 项产物</span>}
                        <span className="truncate font-mono opacity-75">· {conv.id.slice(0, 8)}</span>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer fallback: open native CLI /resume inside current terminal */}
        <div
          className="border-t px-4 py-2.5"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          <button
            type="button"
            onClick={() => {
              onClose();
              onFallbackTerminalResume();
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-medium active:opacity-70"
            style={{
              backgroundColor: 'var(--kite-surface-2)',
              color: 'var(--kite-text-secondary)',
            }}
          >
            <Terminal className="h-3.5 w-3.5" />
            在当前终端使用原生 /resume（附选单方向键）
          </button>
        </div>
      </div>
    </div>
  );
}
