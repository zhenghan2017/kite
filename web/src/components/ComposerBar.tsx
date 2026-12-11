import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  ArrowUp,
  ArrowDown,
  Command,
  ChevronDown,
  Paperclip,
  Loader2,
  X,
  CornerDownLeft,
  Square,
  ListPlus,
  Pencil,
} from 'lucide-react';
import type { QueuedMessage } from '../types';

interface ComposerBarProps {
  sessionId: string | null;
  viewMode: 'terminal' | 'reader';
  isRunning?: boolean;
  disabled: boolean;
  navKeysSignal?: number;
  queuedMessages?: QueuedMessage[];
  onSendText: (text: string) => Promise<void>;
  onEnqueueText?: (text: string) => Promise<void>;
  onRemoveQueued?: (msgId: string) => Promise<void>;
  onSendQueuedNow?: (msgId: string) => Promise<void>;
  onClearQueue?: () => Promise<void>;
  onSendKey: (key: string) => Promise<void>;
  onUploadFile: (file: File) => Promise<string | null>;
  onOpenModelPicker: () => void;
  onOpenUsage: () => void;
  onOpenArtifacts: (initialTab?: 'all' | 'git') => void;
  onOpenResume: () => void;
  onError?: (msg: string) => void;
}

interface SlashCommandItem {
  cmd: string;
  label: string;
  desc: string;
  mode: 'send' | 'prefill' | 'usage' | 'artifacts' | 'diff' | 'resume' | 'model';
  interactiveTui?: boolean;
}

interface AttachmentChip {
  id: string;
  name: string;
  path: string;
  previewUrl: string | null;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { cmd: '/new', label: '新对话', desc: '在当前窗口开启全新对话', mode: 'send' },
  { cmd: '/resume', label: '恢复', desc: '浏览并恢复历史对话记录', mode: 'resume' },
  { cmd: '/rename', label: '重命名', desc: '输入新名称并同步 tmux 窗口名', mode: 'prefill' },
  { cmd: '/diff', label: '改动', desc: '查看工作区 Git Diff 代码改动', mode: 'diff' },
  { cmd: '/artifacts', label: '产物', desc: '查看本对话生成的图片、文档与文件', mode: 'artifacts' },
  { cmd: '/compact', label: '压缩', desc: '压缩上下文释放对话窗口', mode: 'send' },
  { cmd: '/plan', label: '规划', desc: '先规划分步方案再执行', mode: 'prefill' },
  { cmd: '/goal', label: '目标', desc: '长时自主执行直到目标完成', mode: 'prefill' },
  { cmd: '/boost', label: '增强', desc: '深度思考、多视角与严格验证', mode: 'prefill' },
  { cmd: '/grill-me', label: '追问', desc: '通过交互式追问对齐设计方案', mode: 'prefill' },
  { cmd: '/teamwork', label: '协作', desc: '多 Agent 协作完成复杂任务', mode: 'prefill' },
  { cmd: '/learn', label: '沉淀', desc: '将本次经验持久化为规则/技能', mode: 'prefill' },
  { cmd: '/schedule', label: '定时', desc: '创建定时或循环执行任务', mode: 'prefill' },
  { cmd: '/browser', label: '浏览器', desc: '搜索网页或操作浏览器任务', mode: 'prefill' },
  { cmd: '/model', label: '模型', desc: '打开模型与思考强度切换器', mode: 'model' },
  { cmd: '/usage', label: '额度', desc: '查询 5 小时与每周剩余额度', mode: 'usage' },
  { cmd: '/clear', label: '清屏', desc: '清空当前终端屏幕', mode: 'send' },
  { cmd: '/help', label: '帮助', desc: '查看 agy 内置命令说明', mode: 'send', interactiveTui: true },
];

const STRIP_PRIMARY_CMDS = new Set(['/new', '/resume', '/diff', '/artifacts']);
const INTERACTIVE_TUI_COMMANDS = new Set(['/resume', '/help', '/config', '/settings']);

const LOCAL_SLASH_CMD_RE =
  /^\/(resume|model|effort|new|clear|help|rename|config|settings|usage|artifacts|diff)\b/i;

function draftKey(sid: string | null) {
  return sid ? `kite_draft_${sid}` : '';
}

export function ComposerBar({
  sessionId,
  viewMode,
  isRunning = false,
  disabled,
  navKeysSignal = 0,
  queuedMessages = [],
  onSendText,
  onEnqueueText,
  onRemoveQueued,
  onSendQueuedNow,
  onClearQueue,
  onSendKey,
  onUploadFile,
  onOpenModelPicker,
  onOpenUsage,
  onOpenArtifacts,
  onOpenResume,
  onError,
}: ComposerBarProps) {
  const [text, setText] = useState<string>(() => {
    const k = draftKey(sessionId);
    return k ? localStorage.getItem(k) || '' : '';
  });
  const [attachments, setAttachments] = useState<AttachmentChip[]>([]);
  const [showCommands, setShowCommands] = useState(true);
  const [showNavKeys, setShowNavKeys] = useState(false);
  const [cmdMenuManual, setCmdMenuManual] = useState(false);
  const [slashMenuDismissed, setSlashMenuDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cmdMenuRef = useRef<HTMLDivElement | null>(null);
  const cmdToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevSessionRef = useRef<string | null>(sessionId);
  const isMobileTouch = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(pointer: coarse)').matches ||
      /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    );
  }, []);

  // Sync textarea auto-height whenever text updates programmatically (draft restore, queue edit, etc.)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`;
  }, [text]);

  // Persist current session draft to localStorage so toggling views/modals never loses user input
  useEffect(() => {
    const k = draftKey(sessionId);
    if (!k) return;
    if (text) localStorage.setItem(k, text);
    else localStorage.removeItem(k);
  }, [sessionId, text]);

  // Restore saved draft & reset contextual nav keys / attachments when switching sessions
  useEffect(() => {
    if (prevSessionRef.current !== sessionId) {
      prevSessionRef.current = sessionId;
      const k = draftKey(sessionId);
      setText(k ? localStorage.getItem(k) || '' : '');
    }
    setShowNavKeys(false);
    setAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
  }, [sessionId]);

  // Auto-hide TUI nav keys whenever leaving live terminal view
  useEffect(() => {
    if (viewMode === 'reader') {
      setShowNavKeys(false);
    }
  }, [viewMode]);

  // Allow parent (e.g. "terminal /resume" fallback) to reveal nav keys on demand
  useEffect(() => {
    if (navKeysSignal > 0) {
      setShowNavKeys(true);
    }
  }, [navKeysSignal]);

  const slashQuery = useMemo(() => {
    const t = text.trimStart();
    if (!t.startsWith('/') || t.includes(' ')) return null;
    return t.toLowerCase();
  }, [text]);

  const showCmdMenu = !disabled && (cmdMenuManual || (slashQuery !== null && !slashMenuDismissed));

  // Dismiss slash command popover automatically when tapping anywhere outside
  useEffect(() => {
    if (!showCmdMenu) return;
    const handleOutside = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (cmdMenuRef.current?.contains(target)) return;
      if (cmdToggleBtnRef.current?.contains(target)) return;
      if (slashQuery !== null && textareaRef.current?.contains(target)) return;
      setCmdMenuManual(false);
      setSlashMenuDismissed(true);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
    };
  }, [showCmdMenu, slashQuery]);

  const filteredCommands = useMemo(() => {
    if (!slashQuery || slashQuery === '/') return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (c) =>
        c.cmd.toLowerCase().includes(slashQuery) ||
        c.label.toLowerCase().includes(slashQuery.slice(1))
    );
  }, [slashQuery]);

  const safeSendKey = async (key: string, closeNavAfter = false) => {
    if (disabled) return;
    try {
      await onSendKey(key);
      if (closeNavAfter) setShowNavKeys(false);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '发送按键失败');
    }
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || disabled || sending) return;

    if (attachments.length === 0) {
      if (trimmed === '/usage') {
        setText('');
        setCmdMenuManual(false);
        onOpenUsage();
        return;
      }
      if (trimmed === '/artifacts' || trimmed === '/files') {
        setText('');
        setCmdMenuManual(false);
        onOpenArtifacts('all');
        return;
      }
      if (trimmed === '/diff' || trimmed === '/git') {
        setText('');
        setCmdMenuManual(false);
        onOpenArtifacts('git');
        return;
      }
      if (trimmed === '/resume') {
        setText('');
        setCmdMenuManual(false);
        onOpenResume();
        return;
      }
      if (trimmed === '/model' || trimmed === '/effort') {
        setText('');
        setCmdMenuManual(false);
        onOpenModelPicker();
        return;
      }
    }

    const attachmentPaths = attachments.map((a) => a.path).join(' ');
    const finalPayload =
      trimmed && attachmentPaths
        ? `${trimmed}\n${attachmentPaths}`
        : trimmed || attachmentPaths;

    const shouldQueue =
      isRunning && Boolean(onEnqueueText) && !LOCAL_SLASH_CMD_RE.test(trimmed);

    setSending(true);
    try {
      if (shouldQueue && onEnqueueText) {
        await onEnqueueText(finalPayload);
      } else {
        await onSendText(finalPayload);
        const firstWord = trimmed.split(/\s+/)[0]?.toLowerCase() || '';
        setShowNavKeys(INTERACTIVE_TUI_COMMANDS.has(firstWord));
      }
      setText('');
      setAttachments((prev) => {
        for (const item of prev) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        return [];
      });
      setCmdMenuManual(false);
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : shouldQueue ? '加入队列失败' : '发送消息失败');
    } finally {
      setSending(false);
    }
  };

  const clearIfSlashDraft = () => {
    if (text.trimStart().startsWith('/')) {
      setText('');
    }
  };

  const handleSelectCommand = async (item: SlashCommandItem) => {
    setCmdMenuManual(false);
    if (item.mode === 'model') {
      clearIfSlashDraft();
      onOpenModelPicker();
      return;
    }
    if (item.mode === 'usage') {
      clearIfSlashDraft();
      onOpenUsage();
      return;
    }
    if (item.mode === 'artifacts') {
      clearIfSlashDraft();
      onOpenArtifacts('all');
      return;
    }
    if (item.mode === 'diff') {
      clearIfSlashDraft();
      onOpenArtifacts('git');
      return;
    }
    if (item.mode === 'resume') {
      clearIfSlashDraft();
      onOpenResume();
      return;
    }
    if (item.mode === 'prefill') {
      setText(`${item.cmd} `);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    setSending(true);
    try {
      clearIfSlashDraft();
      await onSendText(item.cmd);
      setShowNavKeys(Boolean(item.interactiveTui));
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '执行指令失败');
    } finally {
      setSending(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    if (fileList.length === 0) return;
    e.target.value = '';
    setUploading(true);
    try {
      const results = await Promise.all(
        fileList.map(async (file) => {
          const savedPath = await onUploadFile(file);
          if (!savedPath) return null;
          const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
          return {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: file.name,
            path: savedPath,
            previewUrl,
          } as AttachmentChip;
        })
      );
      const valid = results.filter((r): r is AttachmentChip => r !== null);
      if (valid.length > 0) {
        setAttachments((prev) => [...prev, ...valid]);
        textareaRef.current?.focus();
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '上传文件失败');
    } finally {
      setUploading(false);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  };

  const stripCommands = useMemo(
    () => SLASH_COMMANDS.filter((c) => STRIP_PRIMARY_CMDS.has(c.cmd)),
    []
  );

  const hasDraft = Boolean(text.trim()) || attachments.length > 0;
  const canSend = !disabled && hasDraft && !sending;
  const showStopButton = !disabled && isRunning && !hasDraft && !sending;
  const willQueueOnSend = isRunning && hasDraft && !LOCAL_SLASH_CMD_RE.test(text.trim());

  const handleEditQueued = async (item: QueuedMessage) => {
    try {
      await onRemoveQueued?.(item.id);
      setText((prev) => (prev.trim() ? `${prev}\n${item.text}` : item.text));
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, 108)}px`;
        }
      });
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '编辑队列项失败');
    }
  };

  return (
    <div
      className="pb-safe-tight relative border-t px-2.5 pt-1.5"
      style={{
        backgroundColor: 'var(--kite-bg)',
        borderColor: 'var(--kite-border)',
      }}
    >
      {/* Floating iOS Inset Grouped Slash Command Sheet */}
      {showCmdMenu && filteredCommands.length > 0 && (
        <div
          ref={cmdMenuRef}
          data-no-swipe="true"
          className="absolute bottom-full left-2.5 right-2.5 z-30 mb-2 max-h-72 overflow-y-auto rounded-xl border shadow-xl backdrop-blur-md"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border-strong)',
          }}
        >
          {filteredCommands.map((item, idx) => (
            <div key={item.cmd}>
              {idx > 0 && (
                <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
              )}
              <button
                type="button"
                disabled={sending}
                onClick={() => handleSelectCommand(item)}
                className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left active:opacity-65"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="font-mono text-[13px] font-semibold"
                      style={{ color: 'var(--kite-accent)' }}
                    >
                      {item.cmd}
                    </span>
                    <span className="text-[13px] font-medium">{item.label}</span>
                  </div>
                  <div
                    className="mt-0.5 truncate text-[11px]"
                    style={{ color: 'var(--kite-muted)' }}
                  >
                    {item.desc}
                  </div>
                </div>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Follow-up Message Queue Stack */}
      {queuedMessages.length > 0 && !disabled && (
        <div
          data-no-swipe="true"
          className="mb-1.5 overflow-hidden rounded-xl border"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border-strong)',
          }}
        >
          <div
            className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
            style={{ borderColor: 'var(--kite-border)', color: 'var(--kite-muted)' }}
          >
            <span className="font-medium">
              待发送队列 · {queuedMessages.length}
              {!isRunning ? '（已暂停，可点箭头发送）' : ''}
            </span>
            {queuedMessages.length > 1 && onClearQueue && (
              <button
                type="button"
                onClick={() => onClearQueue().catch((e) => onError?.(e?.message || '清空失败'))}
                className="active:opacity-60"
                style={{ color: 'var(--kite-danger)' }}
              >
                清空
              </button>
            )}
          </div>
          <div className="max-h-36 overflow-y-auto">
            {queuedMessages.map((item, idx) => (
              <div key={item.id}>
                {idx > 0 && (
                  <div className="ml-3 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                )}
                <div className="flex items-center gap-2 px-3 py-2">
                  <span
                    className="shrink-0 font-mono text-[11px]"
                    style={{ color: 'var(--kite-accent)' }}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className="line-clamp-2 min-w-0 flex-1 break-words text-[12.5px] leading-snug"
                    style={{ color: 'var(--kite-text)' }}
                  >
                    {item.text}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {onSendQueuedNow && (
                      <button
                        type="button"
                        onClick={() =>
                          onSendQueuedNow(item.id).catch((e) =>
                            onError?.(e?.message || '立即发送失败')
                          )
                        }
                        className="flex h-6 w-6 items-center justify-center rounded-md active:opacity-60"
                        style={{ color: 'var(--kite-accent)' }}
                        title="立即发送"
                      >
                        <ArrowUp className="h-3.5 w-3.5 stroke-[2.4]" />
                      </button>
                    )}
                    {onRemoveQueued && (
                      <button
                        type="button"
                        onClick={() => handleEditQueued(item)}
                        className="flex h-6 w-6 items-center justify-center rounded-md active:opacity-60"
                        style={{ color: 'var(--kite-muted)' }}
                        title="放回输入框编辑"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}
                    {onRemoveQueued && (
                      <button
                        type="button"
                        onClick={() =>
                          onRemoveQueued(item.id).catch((e) =>
                            onError?.(e?.message || '移除失败')
                          )
                        }
                        className="flex h-6 w-6 items-center justify-center rounded-md active:opacity-60"
                        style={{ color: 'var(--kite-muted)' }}
                        title="移除"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Contextual On-Demand TUI Navigation Strip (appears only for /model, /resume, ask_question, etc.) */}
      {showNavKeys && !disabled && (
        <div
          className="mb-1.5 flex items-center justify-between gap-1.5 rounded-xl border px-2 py-1.5"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border-strong)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => safeSendKey('Up')}
              className="flex h-7 w-9 items-center justify-center rounded-lg active:opacity-60"
              style={{ backgroundColor: 'var(--kite-surface-2)', color: 'var(--kite-text)' }}
              title="向上移动 (↑)"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => safeSendKey('Down')}
              className="flex h-7 w-9 items-center justify-center rounded-lg active:opacity-60"
              style={{ backgroundColor: 'var(--kite-surface-2)', color: 'var(--kite-text)' }}
              title="向下移动 (↓)"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => safeSendKey('Space')}
              className="flex h-7 items-center justify-center rounded-lg px-2.5 text-[12px] font-medium active:opacity-60"
              style={{ backgroundColor: 'var(--kite-surface-2)', color: 'var(--kite-text)' }}
              title="空格勾选 (Space)"
            >
              空格
            </button>
            <button
              type="button"
              onClick={() => safeSendKey('Enter')}
              className="flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold active:opacity-75"
              style={{ backgroundColor: 'var(--kite-accent)', color: 'var(--kite-accent-fg)' }}
              title="确认选中项 (Enter)"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
              确认
            </button>
            <button
              type="button"
              onClick={() => safeSendKey('Escape', true)}
              className="flex h-7 items-center justify-center rounded-lg px-2.5 font-mono text-[12px] font-medium active:opacity-60"
              style={{ backgroundColor: 'var(--kite-surface-2)', color: 'var(--kite-muted)' }}
              title="取消选单 (Esc)"
            >
              Esc
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowNavKeys(false)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg active:opacity-60"
            style={{ color: 'var(--kite-muted)' }}
            title="收起选单键"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Clean Command-First Horizontal Strip */}
      {showCommands && (
        <div
          data-no-swipe="true"
          className="no-scrollbar mb-1.5 flex items-center gap-1.5 overflow-x-auto"
        >
          <button
            ref={cmdToggleBtnRef}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (showCmdMenu) {
                setCmdMenuManual(false);
                setSlashMenuDismissed(true);
              } else {
                setSlashMenuDismissed(false);
                setCmdMenuManual(true);
              }
            }}
            className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] font-semibold active:opacity-60 disabled:opacity-35"
            style={{
              backgroundColor: showCmdMenu ? 'var(--kite-accent)' : 'var(--kite-accent-soft)',
              color: showCmdMenu ? 'var(--kite-accent-fg)' : 'var(--kite-accent)',
            }}
            title="展开全部指令说明"
          >
            / 全部
          </button>

          {stripCommands.map((item) => (
            <button
              key={item.cmd}
              type="button"
              disabled={disabled || sending}
              onClick={() => handleSelectCommand(item)}
              className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] font-medium active:opacity-60 disabled:opacity-35"
              style={{
                backgroundColor: 'var(--kite-surface)',
                color: 'var(--kite-text)',
              }}
              title={`${item.cmd} · ${item.desc}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {/* Uploaded Attachment Chips */}
      {attachments.length > 0 && (
        <div
          data-no-swipe="true"
          className="no-scrollbar mb-1.5 flex items-center gap-1.5 overflow-x-auto"
        >
          {attachments.map((att) => (
            <div
              key={att.id}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border py-1 pl-1.5 pr-1 text-[11px]"
              style={{
                backgroundColor: 'var(--kite-surface)',
                borderColor: 'var(--kite-border-strong)',
              }}
            >
              {att.previewUrl ? (
                <img
                  src={att.previewUrl}
                  alt={att.name}
                  className="h-5 w-5 rounded object-cover"
                />
              ) : (
                <Paperclip className="h-3.5 w-3.5" style={{ color: 'var(--kite-muted)' }} />
              )}
              <span className="max-w-[130px] truncate">{att.name}</span>
              <button
                type="button"
                onClick={() => removeAttachment(att.id)}
                className="flex h-4 w-4 items-center justify-center rounded-full active:opacity-60"
                style={{ color: 'var(--kite-muted)' }}
                aria-label="移除附件"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Minimal iOS input bar */}
      <div className="flex items-end gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFileChange}
        />
        <button
          type="button"
          disabled={disabled || uploading}
          onClick={() => fileInputRef.current?.click()}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:opacity-60 disabled:opacity-35"
          style={{ color: 'var(--kite-muted)' }}
          title="上传一张或多张图片/文件"
        >
          {uploading ? (
            <Loader2 className="h-[18px] w-[18px] animate-spin" />
          ) : text || attachments.length > 0 ? (
            <Paperclip className="h-[18px] w-[18px]" />
          ) : (
            <Plus className="h-5 w-5" />
          )}
        </button>

        <div
          className="flex min-w-0 flex-1 items-end rounded-[20px] border py-1 pl-3.5 pr-1.5"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            disabled={disabled}
            value={text}
            enterKeyHint={isMobileTouch ? 'enter' : 'send'}
            onChange={(e) => {
              setText(e.target.value);
              setSlashMenuDismissed(false);
              if (cmdMenuManual && !e.target.value.startsWith('/')) {
                setCmdMenuManual(false);
              }
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 108)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && showCmdMenu) {
                e.preventDefault();
                setCmdMenuManual(false);
                setSlashMenuDismissed(true);
                return;
              }
              // On mobile / iOS soft keyboards, Return inserts a newline (send via the ↑ button);
              // on desktop physical keyboards, Enter sends and Shift+Enter inserts a newline.
              if (!isMobileTouch && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={
              disabled
                ? '未选择窗口'
                : attachments.length > 0
                  ? isRunning
                    ? '补充说明（将自动加入队列）'
                    : '补充说明（可直接发送附件）'
                  : isRunning
                    ? '运行中，发送将自动加入队列'
                    : '输入指令或 / 检索命令'
            }
            className="max-h-28 flex-1 resize-none bg-transparent py-1 text-[15px] leading-snug outline-none placeholder:text-[var(--kite-muted)]"
            style={{ color: 'var(--kite-text)' }}
          />

          <button
            type="button"
            onClick={() => setShowCommands((v) => !v)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full active:opacity-60"
            style={{ color: showCommands ? 'var(--kite-text)' : 'var(--kite-muted)' }}
            title={showCommands ? '收起指令栏' : '展开指令栏'}
          >
            {showCommands ? <ChevronDown className="h-4 w-4" /> : <Command className="h-3.5 w-3.5" />}
          </button>

          {showStopButton ? (
            <button
              type="button"
              onClick={() => safeSendKey('C-c', true)}
              className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-opacity active:opacity-75"
              style={{
                backgroundColor: 'var(--kite-text)',
                color: 'var(--kite-bg)',
              }}
              title="停止当前生成 (Ctrl+C)"
            >
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!canSend}
              onClick={handleSend}
              className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-opacity active:opacity-75 disabled:opacity-30"
              style={{
                backgroundColor: canSend ? 'var(--kite-accent)' : 'var(--kite-surface-2)',
                color: canSend ? 'var(--kite-accent-fg)' : 'var(--kite-muted)',
              }}
              title={willQueueOnSend ? '加入待发送队列' : '发送'}
            >
              {willQueueOnSend ? (
                <ListPlus className="h-3.5 w-3.5 stroke-[2.3]" />
              ) : (
                <ArrowUp className="h-4 w-4 stroke-[2.5]" />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
