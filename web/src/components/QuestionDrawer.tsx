import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Circle, HelpCircle, Send, Square, CheckSquare } from 'lucide-react';
import type { AskQuestionItem, PendingQuestion } from '../types';

interface QuestionDrawerProps {
  question: PendingQuestion;
  onSubmit: (formattedAnswer: string) => Promise<void>;
  onError?: (msg: string) => void;
}

function parseOptionLabel(raw: string): { label: string; recommended: boolean } {
  const recRe = /^\s*\(Recommended\)\s*/i;
  if (recRe.test(raw)) {
    return { label: raw.replace(recRe, '').trim(), recommended: true };
  }
  return { label: raw.trim(), recommended: false };
}

interface AnswerDraft {
  selected: string[];
  useCustom: boolean;
  customText: string;
}

export function QuestionDrawer({ question, onSubmit, onError }: QuestionDrawerProps) {
  const items = question.questions || [];
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, AnswerDraft>>({});

  useEffect(() => {
    setCollapsed(false);
    setBusy(false);
    setDrafts({});
  }, [question.id]);

  const hasAnyRecommended = useMemo(
    () => items.some((q) => q.options.some((opt) => parseOptionLabel(opt).recommended)),
    [items]
  );

  const getDraft = (idx: number): AnswerDraft =>
    drafts[idx] || { selected: [], useCustom: false, customText: '' };

  const getQuestionAnswerText = (idx: number, item: AskQuestionItem): string => {
    const d = getDraft(idx);
    if (item.isMultiSelect) {
      const parts = [...d.selected];
      if (d.useCustom && d.customText.trim()) parts.push(d.customText.trim());
      return parts.join('；');
    }
    if (d.useCustom) return d.customText.trim();
    return d.selected[0] || '';
  };

  const answeredCount = items.filter((item, idx) => Boolean(getQuestionAnswerText(idx, item))).length;
  const allAnswered = items.length > 0 && answeredCount === items.length;

  const handleToggleOption = (idx: number, item: AskQuestionItem, optionRaw: string) => {
    const { label } = parseOptionLabel(optionRaw);
    setDrafts((prev) => {
      const cur = prev[idx] || { selected: [], useCustom: false, customText: '' };
      if (item.isMultiSelect) {
        const exists = cur.selected.includes(label);
        return {
          ...prev,
          [idx]: {
            ...cur,
            selected: exists
              ? cur.selected.filter((x) => x !== label)
              : [...cur.selected, label],
          },
        };
      }
      return {
        ...prev,
        [idx]: {
          ...cur,
          selected: [label],
          useCustom: false,
        },
      };
    });
  };

  const handleToggleCustom = (idx: number, item: AskQuestionItem) => {
    setDrafts((prev) => {
      const cur = prev[idx] || { selected: [], useCustom: false, customText: '' };
      if (item.isMultiSelect) {
        return {
          ...prev,
          [idx]: { ...cur, useCustom: !cur.useCustom },
        };
      }
      return {
        ...prev,
        [idx]: {
          ...cur,
          selected: [],
          useCustom: true,
        },
      };
    });
  };

  const handleSelectAllRecommended = () => {
    const next: Record<number, AnswerDraft> = {};
    items.forEach((item, idx) => {
      const rec = item.options.find((o) => parseOptionLabel(o).recommended) || item.options[0];
      if (rec) {
        next[idx] = {
          selected: [parseOptionLabel(rec).label],
          useCustom: false,
          customText: '',
        };
      }
    });
    setDrafts(next);
  };

  const handleSubmit = async () => {
    if (busy || !allAnswered) return;
    const formatted =
      items.length === 1
        ? getQuestionAnswerText(0, items[0])
        : items
            .map((item, idx) => `${idx + 1}. ${getQuestionAnswerText(idx, item)}`)
            .join('\n');

    setBusy(true);
    try {
      await onSubmit(formatted);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '提交回答失败');
    } finally {
      setBusy(false);
    }
  };

  if (items.length === 0) return null;

  return (
    <div
      className="mx-3 mb-2 overflow-hidden rounded-xl border"
      style={{
        backgroundColor: 'var(--kite-surface)',
        borderColor: 'var(--kite-border-strong)',
      }}
    >
      {/* Accent top bar */}
      <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--kite-accent)' }} />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left active:opacity-70"
        >
          <HelpCircle
            className="h-4 w-4 shrink-0"
            style={{ color: 'var(--kite-accent)' }}
          />
          <span className="truncate text-[13px] font-semibold">
            {items.length === 1 ? '等待你的选择' : `等待回答（${answeredCount}/${items.length}）`}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {!collapsed && items.length > 1 && hasAnyRecommended && (
            <button
              type="button"
              onClick={handleSelectAllRecommended}
              className="rounded-lg px-2 py-1 text-[11px] font-medium active:opacity-70"
              style={{
                backgroundColor: 'var(--kite-accent-soft)',
                color: 'var(--kite-accent)',
              }}
            >
              全选推荐
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="flex h-7 w-7 items-center justify-center rounded-lg active:opacity-60"
            style={{ color: 'var(--kite-muted)' }}
            title={collapsed ? '展开选项' : '收起选项'}
          >
            {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div
          className="border-t px-3 pb-3 pt-2.5"
          style={{ borderColor: 'var(--kite-border)' }}
        >
          <div className="max-h-[46vh] space-y-4 overflow-y-auto pr-0.5">
            {items.map((item, idx) => {
              const d = getDraft(idx);
              return (
                <div key={idx} className="space-y-2">
                  <div className="flex items-baseline gap-1.5 text-[13px] font-medium leading-snug">
                    {items.length > 1 && (
                      <span
                        className="font-mono text-[11.5px]"
                        style={{ color: 'var(--kite-accent)' }}
                      >
                        {idx + 1}.
                      </span>
                    )}
                    <span>{item.question}</span>
                    {item.isMultiSelect && (
                      <span
                        className="shrink-0 text-[11px] font-normal"
                        style={{ color: 'var(--kite-muted)' }}
                      >
                        （可多选）
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {item.options.map((rawOpt, optIdx) => {
                      const { label, recommended } = parseOptionLabel(rawOpt);
                      const isSelected = d.selected.includes(label);
                      return (
                        <button
                          key={optIdx}
                          type="button"
                          onClick={() => handleToggleOption(idx, item, rawOpt)}
                          className="flex w-full items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left text-[12.5px] leading-snug transition-colors active:opacity-75"
                          style={{
                            backgroundColor: isSelected
                              ? 'var(--kite-accent-soft)'
                              : 'var(--kite-bg)',
                            borderColor: isSelected
                              ? 'var(--kite-accent)'
                              : 'var(--kite-border)',
                            color: 'var(--kite-text)',
                          }}
                        >
                          <span className="mt-0.5 shrink-0">
                            {item.isMultiSelect ? (
                              isSelected ? (
                                <CheckSquare
                                  className="h-3.5 w-3.5"
                                  style={{ color: 'var(--kite-accent)' }}
                                />
                              ) : (
                                <Square
                                  className="h-3.5 w-3.5 opacity-55"
                                  style={{ color: 'var(--kite-muted)' }}
                                />
                              )
                            ) : isSelected ? (
                              <span
                                className="flex h-3.5 w-3.5 items-center justify-center rounded-full"
                                style={{ backgroundColor: 'var(--kite-accent)', color: '#fff' }}
                              >
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              </span>
                            ) : (
                              <Circle
                                className="h-3.5 w-3.5 opacity-55"
                                style={{ color: 'var(--kite-muted)' }}
                              />
                            )}
                          </span>
                          <span className="min-w-0 flex-1 break-words">{label}</span>
                          {recommended && (
                            <span
                              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                backgroundColor: 'rgba(48, 209, 88, 0.14)',
                                color: 'var(--kite-green)',
                              }}
                            >
                              推荐
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {/* Custom / Other input option */}
                    <div
                      className="rounded-lg border px-2.5 py-1.5"
                      style={{
                        backgroundColor: d.useCustom ? 'var(--kite-accent-soft)' : 'var(--kite-bg)',
                        borderColor: d.useCustom ? 'var(--kite-accent)' : 'var(--kite-border)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleCustom(idx, item)}
                        className="flex w-full items-center gap-2.5 py-0.5 text-left text-[12.5px]"
                        style={{ color: 'var(--kite-text-secondary)' }}
                      >
                        <span className="shrink-0">
                          {item.isMultiSelect ? (
                            d.useCustom ? (
                              <CheckSquare
                                className="h-3.5 w-3.5"
                                style={{ color: 'var(--kite-accent)' }}
                              />
                            ) : (
                              <Square
                                className="h-3.5 w-3.5 opacity-55"
                                style={{ color: 'var(--kite-muted)' }}
                              />
                            )
                          ) : d.useCustom ? (
                            <span
                              className="flex h-3.5 w-3.5 items-center justify-center rounded-full"
                              style={{ backgroundColor: 'var(--kite-accent)', color: '#fff' }}
                            >
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          ) : (
                            <Circle
                              className="h-3.5 w-3.5 opacity-55"
                              style={{ color: 'var(--kite-muted)' }}
                            />
                          )}
                        </span>
                        <span>其他（自定义输入）</span>
                      </button>
                      {d.useCustom && (
                        <input
                          type="text"
                          value={d.customText}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [idx]: {
                                ...getDraft(idx),
                                useCustom: true,
                                customText: e.target.value,
                              },
                            }))
                          }
                          placeholder="输入你的回答..."
                          autoFocus
                          className="mt-1.5 w-full rounded-md border px-2 py-1.5 text-[12.5px] outline-none"
                          style={{
                            backgroundColor: 'var(--kite-surface)',
                            borderColor: 'var(--kite-border)',
                            color: 'var(--kite-text)',
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-[11px]" style={{ color: 'var(--kite-muted)' }}>
              {allAnswered ? '已就绪，点击提交给 Agent' : '完成选择后提交，也可直接在下方打字回复'}
            </span>
            <button
              type="button"
              disabled={busy || !allAnswered}
              onClick={handleSubmit}
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium active:opacity-75 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--kite-accent)',
                color: 'var(--kite-accent-fg)',
              }}
            >
              <Send className="h-3.5 w-3.5" />
              <span>{busy ? '提交中…' : '提交回答'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
