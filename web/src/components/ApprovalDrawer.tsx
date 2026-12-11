import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ApprovalScope, PendingApproval } from '../types';

interface ApprovalDrawerProps {
  approval: PendingApproval;
  sessionTitle?: string;
  queueCount?: number;
  onResolve: (
    approvalId: string,
    decision: 'allow' | 'deny' | 'ask',
    scope?: ApprovalScope,
    reason?: string
  ) => Promise<void>;
  onError?: (msg: string) => void;
}

function formatCountdown(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function ApprovalDrawer({
  approval,
  sessionTitle,
  queueCount = 1,
  onResolve,
  onError,
}: ApprovalDrawerProps) {
  const [busy, setBusy] = useState(false);
  const [showDenyReason, setShowDenyReason] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [remainingMs, setRemainingMs] = useState(() =>
    Math.max(0, (approval.expiresAt || Date.now() + 260000) - Date.now())
  );

  useEffect(() => {
    setShowDenyReason(false);
    setDenyReason('');
    setExpanded(false);
    const update = () => {
      setRemainingMs(Math.max(0, (approval.expiresAt || Date.now()) - Date.now()));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [approval.id, approval.expiresAt]);

  const isBypass = Boolean(approval.args?.BypassSandbox);
  const cmdLine =
    typeof approval.args?.CommandLine === 'string'
      ? approval.args.CommandLine
      : typeof approval.args?.command === 'string'
        ? approval.args.command
        : null;
  const targetPath =
    typeof approval.args?.Path === 'string'
      ? approval.args.Path
      : typeof approval.args?.TargetFile === 'string'
        ? approval.args.TargetFile
        : null;

  const ruleLabel = approval.ruleLabel || approval.toolName;

  const handleAction = async (
    decision: 'allow' | 'deny' | 'ask',
    scope: ApprovalScope = 'once'
  ) => {
    setBusy(true);
    try {
      await onResolve(approval.id, decision, scope, decision === 'deny' ? denyReason.trim() : '');
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '提交审批失败，可能已超时');
    } finally {
      setBusy(false);
    }
  };

  const isUrgent = remainingMs <= 30000;

  return (
    <div
      className="mx-3 mb-2 overflow-hidden rounded-xl border"
      style={{
        backgroundColor: 'var(--kite-surface)',
        borderColor: 'var(--kite-border-strong)',
      }}
    >
      {/* Subtle amber accent bar */}
      <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--kite-warn)' }} />

      <div className="p-3">
        {/* Header row */}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: isUrgent ? 'var(--kite-danger)' : 'var(--kite-warn)' }}
              />
              <span className="text-[13px] font-semibold">需要审批</span>
              {queueCount > 1 && (
                <span
                  className="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    backgroundColor: 'var(--kite-warn-soft)',
                    color: 'var(--kite-warn)',
                  }}
                >
                  1 / {queueCount}
                </span>
              )}
              <span
                className="truncate font-mono text-[11px]"
                style={{ color: 'var(--kite-muted)' }}
              >
                {approval.toolName}
              </span>
              {isBypass && (
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--kite-danger-soft)',
                    color: 'var(--kite-danger)',
                  }}
                >
                  BypassSandbox
                </span>
              )}
            </div>
            <div
              className="mt-0.5 flex items-center gap-2 truncate pl-4 text-[11px]"
              style={{ color: isUrgent ? 'var(--kite-danger)' : 'var(--kite-muted)' }}
            >
              {sessionTitle && <span className="truncate">来自窗口：{sessionTitle}</span>}
              <span className="shrink-0 font-mono tabular-nums">
                {isUrgent ? `即将交回终端 ${formatCountdown(remainingMs)}` : `剩余 ${formatCountdown(remainingMs)}`}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg active:opacity-60"
            style={{ color: 'var(--kite-muted)' }}
            title="展开或收起参数"
          >
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
        </div>

        {/* Command / Args preview */}
        <div
          className="mt-2 overflow-x-auto rounded-lg px-2.5 py-2 font-mono text-[12px] leading-relaxed"
          style={{
            backgroundColor: 'var(--kite-terminal)',
            color: 'var(--kite-text)',
            maxHeight: expanded ? '200px' : '72px',
          }}
        >
          {cmdLine ? (
            <code className="whitespace-pre-wrap break-all">$ {cmdLine}</code>
          ) : targetPath ? (
            <code className="whitespace-pre-wrap break-all">{targetPath}</code>
          ) : (
            <code className="whitespace-pre-wrap break-all">{approval.summary}</code>
          )}
          {expanded && Object.keys(approval.args || {}).length > 0 && (
            <pre
              className="mt-2 border-t pt-2 text-[11px] opacity-80"
              style={{ borderColor: 'var(--kite-border)' }}
            >
              {JSON.stringify(approval.args, null, 2)}
            </pre>
          )}
        </div>

        {/* Optional deny reason */}
        {showDenyReason && (
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              value={denyReason}
              onChange={(e) => setDenyReason(e.target.value)}
              placeholder="拒绝原因（可选）"
              className="flex-1 rounded-lg border px-2.5 py-1.5 text-[13px] outline-none"
              style={{
                backgroundColor: 'var(--kite-terminal)',
                borderColor: 'var(--kite-border-strong)',
                color: 'var(--kite-text)',
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => handleAction('deny', 'once')}
              className="rounded-lg px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--kite-danger)' }}
            >
              确认
            </button>
          </div>
        )}

        {/* Primary allow buttons: explicit Single vs Conversation-Scoped Always Allow */}
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleAction('allow', 'once')}
            className="rounded-lg py-2 text-[13px] font-semibold active:opacity-80 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--kite-accent)',
              color: 'var(--kite-accent-fg)',
            }}
          >
            允许一次
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => handleAction('allow', 'rule')}
            className="truncate rounded-lg px-2 py-2 text-[13px] font-medium active:opacity-80 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--kite-accent-soft)',
              color: 'var(--kite-accent)',
            }}
            title={`本对话始终允许 ${ruleLabel}`}
          >
            本对话始终允许
          </button>
        </div>

        <div className="mt-1 truncate px-0.5 text-[11px]" style={{ color: 'var(--kite-muted)' }}>
          始终允许范围：<span className="font-mono">{ruleLabel}</span>
        </div>

        {/* Secondary actions: Deny / Hand back to terminal */}
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => (showDenyReason ? handleAction('deny', 'once') : setShowDenyReason(true))}
            className="rounded-lg py-1.5 text-[13px] font-medium active:opacity-80 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--kite-danger-soft)',
              color: 'var(--kite-danger)',
            }}
          >
            拒绝
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => handleAction('ask', 'once')}
            className="rounded-lg py-1.5 text-[13px] font-medium active:opacity-80 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--kite-surface-2)',
              color: 'var(--kite-text-secondary)',
            }}
          >
            交回终端
          </button>
        </div>
      </div>
    </div>
  );
}
