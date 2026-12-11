import { useMemo, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { AgentExecutionMode, ModelsInfo } from '../types';

interface ModelPickerModalProps {
  open: boolean;
  onClose: () => void;
  modelsInfo: ModelsInfo | null;
  currentModelId: string | null;
  isAcp?: boolean;
  currentMode?: AgentExecutionMode;
  usageUsed?: number;
  usageSize?: number;
  loading: boolean;
  onRefresh: () => void;
  onSelectModel: (modelId: string) => Promise<void>;
  onSelectMode?: (modeId: AgentExecutionMode) => Promise<void>;
}

const MODE_OPTIONS: { id: AgentExecutionMode; label: string; desc: string }[] = [
  { id: 'default', label: '默认', desc: '按权限策略询问后执行编辑与命令' },
  { id: 'accept-edits', label: '自动改文件', desc: '工作区内文件修改免确认，命令仍按策略审批' },
  { id: 'auto', label: '自动', desc: '自动批准编辑和安全命令，不可逆操作前再确认' },
  { id: 'plan', label: '规划', desc: '先制定详细方案，经确认后再动手执行' },
];

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

const EFFORT_META: Record<string, { label: string; desc: string }> = {
  low: { label: 'Low', desc: '响应最快，适合日常问答与简单修改' },
  medium: { label: 'Medium', desc: '速度与推理深度均衡' },
  high: { label: 'High', desc: '深度推理，适合复杂编码与架构分析' },
  xhigh: { label: 'XHigh', desc: '最高思考强度，耗时较长但最严谨' },
  max: { label: 'Max', desc: '最大推理预算' },
  argon: { label: 'Argon', desc: '轻量编排' },
  carbon: { label: 'Carbon', desc: '标准编排' },
  neon: { label: 'Neon', desc: '旗舰编排' },
};

export function resolveModelDisplay(
  modelsInfo: ModelsInfo | null,
  currentModelId: string | null
): { family: string; effort: string; shortLabel: string; id: string | null } {
  if (modelsInfo && currentModelId) {
    const exact = modelsInfo.models.find((m) => m.id === currentModelId);
    if (exact) {
      const compactFamily = exact.family.replace(/^Gemini\s+/i, 'G').replace(/^Claude\s+/i, '');
      return {
        family: exact.family,
        effort: exact.effort,
        shortLabel:
          exact.effort && exact.effort !== 'Default'
            ? `${compactFamily} · ${exact.effort}`
            : compactFamily,
        id: exact.id,
      };
    }
  }
  if (modelsInfo?.defaultModelLabel) {
    const byLabel = modelsInfo.models.find((m) => m.label === modelsInfo.defaultModelLabel);
    if (byLabel) {
      const compactFamily = byLabel.family.replace(/^Gemini\s+/i, 'G').replace(/^Claude\s+/i, '');
      return {
        family: byLabel.family,
        effort: byLabel.effort,
        shortLabel:
          byLabel.effort && byLabel.effort !== 'Default'
            ? `${compactFamily} · ${byLabel.effort}`
            : compactFamily,
        id: byLabel.id,
      };
    }
  }
  return { family: '选择模型', effort: '', shortLabel: '模型', id: currentModelId };
}

export function ModelPickerModal({
  open,
  onClose,
  modelsInfo,
  currentModelId,
  isAcp = false,
  currentMode = 'default',
  usageUsed = 0,
  usageSize = 0,
  loading,
  onRefresh,
  onSelectModel,
  onSelectMode,
}: ModelPickerModalProps) {
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [applyingMode, setApplyingMode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resolved = useMemo(
    () => resolveModelDisplay(modelsInfo, currentModelId),
    [modelsInfo, currentModelId]
  );

  const activeFamily = useMemo(() => {
    if (!modelsInfo || modelsInfo.families.length === 0) return null;
    return (
      modelsInfo.families.find((f) => f.family === resolved.family) || modelsInfo.families[0]
    );
  }, [modelsInfo, resolved.family]);

  if (!open) return null;

  const handlePick = async (modelId: string) => {
    if (applyingId) return;
    setApplyingId(modelId);
    setError(null);
    try {
      await onSelectModel(modelId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换模型失败');
    } finally {
      setApplyingId(null);
    }
  };

  const handleSelectFamily = (familyName: string) => {
    const fam = modelsInfo?.families.find((f) => f.family === familyName);
    if (!fam || fam.options.length === 0) return;
    // Try preserving current effort level when switching model family; else prefer High -> Medium -> first
    const sameEffort = fam.options.find(
      (o) => o.effort.toLowerCase() === resolved.effort.toLowerCase()
    );
    const preferred =
      sameEffort ||
      fam.options.find((o) => o.effort.toLowerCase() === 'high') ||
      fam.options.find((o) => o.effort.toLowerCase() === 'medium') ||
      fam.options[0];
    if (preferred) {
      handlePick(preferred.id);
    }
  };

  const handlePickMode = async (modeId: AgentExecutionMode) => {
    if (!onSelectMode || applyingMode || modeId === currentMode) return;
    setApplyingMode(modeId);
    setError(null);
    try {
      await onSelectMode(modeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换执行模式失败');
    } finally {
      setApplyingMode(null);
    }
  };

  const activeEffortKey = resolved.effort.toLowerCase();
  const activeEffortDesc = EFFORT_META[activeEffortKey]?.desc || '';
  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === currentMode) || MODE_OPTIONS[0];
  const usagePct = usageSize > 0 ? Math.min(100, (usageUsed / usageSize) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="animate-fade-in fixed inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className="pb-safe relative z-10 flex max-h-[84vh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl"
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
          <h3 className="text-[15px] font-semibold">模型与思考强度</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-12 text-right text-[15px] font-semibold active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            完成
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-4">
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

          {!modelsInfo && loading ? (
            <div
              className="rounded-xl py-10 text-center text-[13px]"
              style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
            >
              正在加载可用模型...
            </div>
          ) : !modelsInfo || modelsInfo.families.length === 0 ? (
            <div
              className="rounded-xl px-4 py-8 text-center text-[13px]"
              style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
            >
              暂无可用模型，请点击左上角刷新
            </div>
          ) : (
            <div className="space-y-5">
              {/* Section 1: Reasoning Effort Segmented Control for active family */}
              {activeFamily && activeFamily.options.length > 1 && (
                <div>
                  <div className="flex items-baseline justify-between px-3 pb-1.5">
                    <span className="text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                      思考强度 · {activeFamily.family}
                    </span>
                    {applyingId && (
                      <span className="text-[11px]" style={{ color: 'var(--kite-accent)' }}>
                        切换中…
                      </span>
                    )}
                  </div>
                  <div
                    className="rounded-xl p-1"
                    style={{ backgroundColor: 'var(--kite-surface)' }}
                  >
                    <div
                      className="grid gap-1"
                      style={{
                        gridTemplateColumns: `repeat(${activeFamily.options.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {activeFamily.options.map((opt) => {
                        const selected = opt.id === resolved.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={Boolean(applyingId)}
                            onClick={() => handlePick(opt.id)}
                            className="rounded-[9px] py-2 text-[13px] font-medium transition-colors active:opacity-70"
                            style={{
                              backgroundColor: selected ? 'var(--kite-accent)' : 'transparent',
                              color: selected ? 'var(--kite-accent-fg)' : 'var(--kite-text-secondary)',
                            }}
                          >
                            {EFFORT_META[opt.effort.toLowerCase()]?.label || opt.effort}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {activeEffortDesc && (
                    <p className="mt-1.5 px-3 text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                      {activeEffortDesc}
                    </p>
                  )}
                </div>
              )}

              {/* Section 1.5: Execution Mode (ACP native sessions) */}
              {isAcp && onSelectMode && (
                <div>
                  <div className="flex items-baseline justify-between px-3 pb-1.5">
                    <span className="text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                      执行模式
                    </span>
                    {applyingMode && (
                      <span className="text-[11px]" style={{ color: 'var(--kite-accent)' }}>
                        切换中…
                      </span>
                    )}
                  </div>
                  <div
                    className="rounded-xl p-1"
                    style={{ backgroundColor: 'var(--kite-surface)' }}
                  >
                    <div className="grid grid-cols-4 gap-1">
                      {MODE_OPTIONS.map((m) => {
                        const selected = m.id === currentMode;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={Boolean(applyingMode)}
                            onClick={() => handlePickMode(m.id)}
                            className="rounded-[9px] py-2 text-[12px] font-medium transition-colors active:opacity-70"
                            style={{
                              backgroundColor: selected ? 'var(--kite-accent)' : 'transparent',
                              color: selected ? 'var(--kite-accent-fg)' : 'var(--kite-text-secondary)',
                            }}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p className="mt-1.5 px-3 text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                    {activeModeMeta.desc}
                  </p>
                </div>
              )}

              {/* Context window usage meter (ACP native sessions) */}
              {isAcp && usageSize > 0 && (
                <div
                  className="rounded-xl px-4 py-3"
                  style={{ backgroundColor: 'var(--kite-surface)' }}
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span style={{ color: 'var(--kite-muted)' }}>上下文窗口</span>
                    <span className="font-mono text-[12px]" style={{ color: 'var(--kite-text-secondary)' }}>
                      {formatTokenCount(usageUsed)} / {formatTokenCount(usageSize)} ({usagePct.toFixed(1)}%)
                    </span>
                  </div>
                  <div
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--kite-surface-2)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(1, usagePct)}%`,
                        backgroundColor:
                          usagePct > 80
                            ? 'var(--kite-danger)'
                            : usagePct > 60
                              ? 'var(--kite-warn)'
                              : 'var(--kite-accent)',
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Section 2: Model Families */}
              <div>
                <div className="px-3 pb-1.5 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                  选择模型
                </div>
                <div
                  className="overflow-hidden rounded-xl"
                  style={{ backgroundColor: 'var(--kite-surface)' }}
                >
                  {modelsInfo.families.map((fam, idx) => {
                    const isCurrent = fam.family === activeFamily?.family;
                    const effortsSummary = fam.options.map((o) => o.effort).join(' / ');
                    return (
                      <div key={fam.family}>
                        {idx > 0 && (
                          <div className="ml-4 h-px" style={{ backgroundColor: 'var(--kite-border)' }} />
                        )}
                        <button
                          type="button"
                          disabled={Boolean(applyingId)}
                          onClick={() => handleSelectFamily(fam.family)}
                          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left active:opacity-65 disabled:opacity-50"
                        >
                          <div className="min-w-0">
                            <div className="text-[14px] font-medium">{fam.family}</div>
                            <div
                              className="mt-0.5 truncate font-mono text-[11px]"
                              style={{ color: 'var(--kite-muted)' }}
                            >
                              {effortsSummary}
                            </div>
                          </div>
                          {isCurrent && (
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
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
