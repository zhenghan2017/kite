import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  FileCode,
  FileText,
  Film,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Music,
  RefreshCw,
  Share,
} from 'lucide-react';
import { api, buildArtifactRawUrl } from '../api';
import type {
  ArtifactCategory,
  ArtifactKind,
  GitStatusResponse,
  SessionArtifact,
} from '../types';
import { MarkdownView } from './MarkdownView';

export type ArtifactsTab = 'all' | 'media' | 'docs' | 'git';

interface ArtifactsModalProps {
  open: boolean;
  onClose: () => void;
  sessionId: string | null;
  sessionTitle?: string;
  artifacts: SessionArtifact[];
  loading: boolean;
  error: string | null;
  initialTab?: ArtifactsTab;
  initialArtifact?: SessionArtifact | null;
  onRefresh: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

const CATEGORY_LABELS: Record<ArtifactCategory, string> = {
  artifact: '对话产物',
  file: '生成与修改的文件',
  upload: '已上传素材',
  scratch: '临时脚本与草稿',
};

function KindIcon({ kind }: { kind: ArtifactKind }) {
  const cls = 'h-4 w-4 shrink-0';
  const style = { color: 'var(--kite-muted)' };
  switch (kind) {
    case 'image':
      return <ImageIcon className={cls} style={{ color: 'var(--kite-accent)' }} />;
    case 'video':
      return <Film className={cls} style={{ color: 'var(--kite-accent)' }} />;
    case 'audio':
      return <Music className={cls} style={{ color: 'var(--kite-accent)' }} />;
    case 'markdown':
    case 'pdf':
      return <FileText className={cls} style={style} />;
    case 'text':
      return <FileCode className={cls} style={style} />;
    default:
      return <FileIcon className={cls} style={style} />;
  }
}

function statusBadgeStyle(status: string): { bg: string; color: string; label: string } {
  if (status === 'A' || status === '?') {
    return { bg: 'rgba(48, 209, 88, 0.16)', color: 'var(--kite-green)', label: status };
  }
  if (status === 'D') {
    return { bg: 'var(--kite-danger-soft)', color: 'var(--kite-danger)', label: 'D' };
  }
  if (status === 'R') {
    return { bg: 'var(--kite-accent-soft)', color: 'var(--kite-accent)', label: 'R' };
  }
  return { bg: 'var(--kite-warn-soft)', color: 'var(--kite-warn)', label: 'M' };
}

function DiffLinesView({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return (
      <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
        （二进制文件或无可展示的文本差异）
      </div>
    );
  }
  const lines = diff.split('\n');
  return (
    <pre
      className="overflow-x-auto p-2.5 font-mono text-[11.5px] leading-[1.55] select-text"
      style={{ backgroundColor: 'var(--kite-terminal)' }}
    >
      {lines.map((line, i) => {
        const isMeta =
          line.startsWith('diff --git') ||
          line.startsWith('index ') ||
          line.startsWith('---') ||
          line.startsWith('+++');
        const isHunk = line.startsWith('@@');
        const isAdd = !isMeta && line.startsWith('+');
        const isDel = !isMeta && line.startsWith('-');
        return (
          <div
            key={i}
            className="whitespace-pre px-1.5"
            style={{
              backgroundColor: isAdd
                ? 'rgba(48, 209, 88, 0.14)'
                : isDel
                  ? 'rgba(255, 69, 58, 0.14)'
                  : isHunk
                    ? 'rgba(10, 132, 255, 0.12)'
                    : 'transparent',
              color: isAdd
                ? 'var(--kite-green)'
                : isDel
                  ? 'var(--kite-danger)'
                  : isHunk
                    ? 'var(--kite-accent)'
                    : isMeta
                      ? 'var(--kite-muted)'
                      : 'var(--kite-text-secondary)',
            }}
          >
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

/** Crisp mobile image viewer: native-width scrolling for tall images + true layout-width zoom */
function ZoomableImageStage({
  src,
  alt,
  hasPrev,
  hasNext,
  positionLabel,
  onPrev,
  onNext,
}: {
  src: string;
  alt: string;
  hasPrev: boolean;
  hasNext: boolean;
  positionLabel: string | null;
  onPrev: () => void;
  onNext: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null);
  const [fitMode, setFitMode] = useState<'width' | 'contain'>('contain');
  const [pinching, setPinching] = useState(false);
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const lastTapRef = useRef(0);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartScaleRef = useRef(1);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setScale(1);
    setNatSize(null);
    setFitMode('contain');
    if (scrollBoxRef.current) {
      scrollBoxRef.current.scrollTo({ top: 0, left: 0 });
    }
  }, [src]);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    if (w > 0 && h > 0) {
      setNatSize({ w, h });
      // Auto-switch tall screenshots / long articles to crisp full-width vertical scroll mode
      if (h / w > 1.55) {
        setFitMode('width');
      }
    }
  };

  const getTouchDist = (t1: React.Touch, t2: React.Touch) =>
    Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      pinchStartDistRef.current = getTouchDist(e.touches[0], e.touches[1]);
      pinchStartScaleRef.current = scale;
      swipeStartRef.current = null;
      setPinching(true);
      return;
    }
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      if (now - lastTapRef.current < 280) {
        lastTapRef.current = 0;
        setScale((prev) => (prev > 1.05 ? 1 : 2));
        return;
      }
      lastTapRef.current = now;
      if (scale <= 1.05) {
        swipeStartRef.current = { x: t.clientX, y: t.clientY };
      } else {
        swipeStartRef.current = null;
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current) {
      e.preventDefault();
      const dist = getTouchDist(e.touches[0], e.touches[1]);
      const next = Math.max(1, Math.min(5, pinchStartScaleRef.current * (dist / pinchStartDistRef.current)));
      setScale(next);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchStartDistRef.current = null;
      setPinching(false);
    }
    if (swipeStartRef.current && e.changedTouches.length === 1 && scale <= 1.05) {
      const t = e.changedTouches[0];
      const dx = t.clientX - swipeStartRef.current.x;
      const dy = t.clientY - swipeStartRef.current.y;
      const threshold = fitMode === 'width' ? 68 : 48;
      const ratio = fitMode === 'width' ? 1.8 : 1.3;
      if (Math.abs(dx) > threshold && Math.abs(dx) > Math.abs(dy) * ratio) {
        if (dx < 0 && hasNext) onNext();
        else if (dx > 0 && hasPrev) onPrev();
      }
    }
    swipeStartRef.current = null;
  };

  const useLayoutWidth = fitMode === 'width' || scale > 1.05;

  return (
    <div className="flex flex-col items-center">
      <div
        className="relative w-full overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--kite-terminal)',
          borderColor: 'var(--kite-border)',
        }}
      >
        {/* Top-right compact fit/zoom controls */}
        <div className="absolute right-2 top-2 z-10 flex items-center gap-1.5">
          {scale > 1.05 && (
            <button
              type="button"
              onClick={() => setScale(1)}
              className="rounded-full bg-black/65 px-2.5 py-1 font-mono text-[11px] text-white backdrop-blur-sm active:opacity-70"
            >
              1×
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setScale(1);
              setFitMode((m) => (m === 'width' ? 'contain' : 'width'));
              scrollBoxRef.current?.scrollTo({ top: 0, left: 0 });
            }}
            className="rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm active:opacity-70"
          >
            {fitMode === 'width' ? '适应整图' : '适应宽度'}
          </button>
        </div>

        {/* Scrollable crisp viewport: uses real layout width instead of GPU transform scale to avoid WebKit blur */}
        <div
          ref={scrollBoxRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className={
            useLayoutWidth
              ? 'max-h-[75vh] w-full overflow-auto'
              : 'flex min-h-[240px] max-h-[72vh] w-full items-center justify-center overflow-hidden p-2'
          }
          style={{
            touchAction: pinching ? 'none' : 'pan-x pan-y',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={handleImageLoad}
            className={
              useLayoutWidth
                ? 'block h-auto select-none'
                : 'max-h-[70vh] w-auto max-w-full rounded-lg object-contain select-none'
            }
            style={
              useLayoutWidth
                ? {
                    width: `${Math.round(scale * 100)}%`,
                    maxWidth: 'none',
                  }
                : undefined
            }
          />
        </div>

        {hasPrev && (
          <button
            type="button"
            onClick={onPrev}
            className="absolute left-2 top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm active:opacity-70"
            aria-label="上一张"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}

        {hasNext && (
          <button
            type="button"
            onClick={onNext}
            className="absolute right-2 top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm active:opacity-70"
            aria-label="下一张"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        )}

        {(positionLabel || scale > 1.05 || natSize) && (
          <div className="pointer-events-none absolute bottom-2 right-2 z-10 flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-0.5 font-mono text-[11px] text-white backdrop-blur-sm">
            {scale > 1.05 && <span>{scale.toFixed(1)}×</span>}
            {natSize && <span className="opacity-75">{natSize.w}×{natSize.h}</span>}
            {positionLabel && <span>{positionLabel}</span>}
          </div>
        )}
      </div>
      <p className="mt-2 text-center text-[11px]" style={{ color: 'var(--kite-muted)' }}>
        {fitMode === 'width' ? '上下滑动原分辨率浏览 · ' : ''}双指或双击缩放
        {hasPrev || hasNext ? ' · 左右滑动切换' : ''}
      </p>
    </div>
  );
}

export function ArtifactsModal({
  open,
  onClose,
  sessionId,
  sessionTitle,
  artifacts,
  loading,
  error,
  initialTab = 'all',
  initialArtifact = null,
  onRefresh,
}: ArtifactsModalProps) {
  const [filter, setFilter] = useState<ArtifactsTab>(initialTab);
  const [selected, setSelected] = useState<SessionArtifact | null>(null);
  const [textContent, setTextContent] = useState<string>('');
  const [textTruncated, setTextTruncated] = useState(false);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [rawMarkdown, setRawMarkdown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveHint, setSaveHint] = useState<string | null>(null);

  // Git Diff state
  const [gitData, setGitData] = useState<GitStatusResponse | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});

  const loadGitDiff = useCallback(async (sid: string) => {
    setGitLoading(true);
    setGitError(null);
    try {
      const res = await api.getGitDiff(sid);
      setGitData(res);
      // Auto-expand the first 3 changed files for immediate visibility
      const initExpanded: Record<string, boolean> = {};
      for (const f of (res.files || []).slice(0, 3)) {
        initExpanded[f.path] = true;
      }
      setExpandedDiffs(initExpanded);
    } catch (err) {
      setGitError(err instanceof Error ? err.message : '读取 Git 改动失败');
    } finally {
      setGitLoading(false);
    }
  }, []);

  // Sync initial tab / artifact whenever modal opens
  useEffect(() => {
    if (open) {
      setFilter(initialTab);
      setSelected(initialArtifact || null);
      setSaveHint(null);
      setCopied(false);
    } else {
      setSelected(null);
      setCopied(false);
      setSaveHint(null);
    }
  }, [open, sessionId, initialTab, initialArtifact]);

  useEffect(() => {
    setSaveHint(null);
  }, [selected?.id]);

  // Load git diff when entering git tab
  useEffect(() => {
    if (open && sessionId && filter === 'git') {
      loadGitDiff(sessionId);
    }
  }, [open, sessionId, filter, loadGitDiff]);

  // Load text content when selecting a text/markdown artifact
  useEffect(() => {
    if (!selected || !sessionId) return;
    if (selected.kind !== 'markdown' && selected.kind !== 'text') {
      setTextContent('');
      setTextError(null);
      return;
    }
    let cancelled = false;
    setTextLoading(true);
    setTextError(null);
    setRawMarkdown(false);
    api
      .getArtifactText(sessionId, selected.id)
      .then((res) => {
        if (cancelled) return;
        setTextContent(res.content);
        setTextTruncated(res.truncated);
      })
      .catch((err) => {
        if (cancelled) return;
        setTextError(err instanceof Error ? err.message : '读取文件内容失败');
      })
      .finally(() => {
        if (!cancelled) setTextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, sessionId]);

  const visibleArtifacts = useMemo(
    () => artifacts.filter((a) => !a.committed),
    [artifacts]
  );

  const filtered = useMemo(() => {
    return visibleArtifacts.filter((a) => {
      if (filter === 'media') return a.kind === 'image' || a.kind === 'video' || a.kind === 'audio';
      if (filter === 'docs') return a.kind === 'markdown' || a.kind === 'text' || a.kind === 'pdf';
      return true;
    });
  }, [visibleArtifacts, filter]);

  const allImages = useMemo(
    () => visibleArtifacts.filter((a) => a.kind === 'image'),
    [visibleArtifacts]
  );

  const mediaImages = useMemo(
    () => filtered.filter((a) => a.kind === 'image' && a.category !== 'scratch'),
    [filtered]
  );

  const groupedList = useMemo(() => {
    const order: ArtifactCategory[] = ['artifact', 'file', 'upload', 'scratch'];
    const map = new Map<ArtifactCategory, SessionArtifact[]>();
    for (const a of filtered) {
      if (a.kind === 'image' && a.category !== 'scratch') continue;
      const list = map.get(a.category) || [];
      list.push(a);
      map.set(a.category, list);
    }
    return order.filter((k) => map.has(k)).map((k) => [k, map.get(k)!] as const);
  }, [filtered]);

  if (!open || !sessionId) return null;

  const selectedImgIdx =
    selected && selected.kind === 'image'
      ? allImages.findIndex((i) => i.id === selected.id)
      : -1;

  const handleCopyText = async () => {
    if (!textContent) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard denial
    }
  };

  const selectedRawUrl = selected ? buildArtifactRawUrl(sessionId, selected.id, false) : '';

  const handleSaveOrShare = async () => {
    if (!selected || saving) return;
    setSaving(true);
    setSaveHint(null);
    try {
      const res = await fetch(selectedRawUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], selected.name, {
        type: blob.type || 'application/octet-stream',
      });

      const nav = navigator as Navigator & {
        canShare?: (data: { files?: File[] }) => boolean;
      };
      if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [file] }))) {
        try {
          await nav.share({ files: [file], title: selected.name });
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }

      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = selected.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
      setSaveHint(selected.kind === 'image' ? '已触发下载；iPhone 上也可直接长按图片存储' : '已开始下载');
    } catch {
      setSaveHint(selected.kind === 'image' ? '请直接长按上方图片选择「存储图像」' : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshAll = () => {
    onRefresh();
    if (filter === 'git' && sessionId) {
      loadGitDiff(sessionId);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className="pb-safe relative z-10 flex h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl"
        style={{ backgroundColor: 'var(--kite-bg)' }}
      >
        {/* iOS Sheet Navigation Header */}
        <div
          className="flex items-center justify-between gap-2 border-b px-4 py-3"
          style={{
            backgroundColor: 'var(--kite-surface)',
            borderColor: 'var(--kite-border)',
          }}
        >
          {selected ? (
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="flex shrink-0 items-center gap-0.5 text-[15px] active:opacity-60"
              style={{ color: 'var(--kite-accent)' }}
            >
              <ChevronLeft className="h-4 w-4" />
              返回
            </button>
          ) : (
            <button
              type="button"
              disabled={loading || gitLoading}
              onClick={handleRefreshAll}
              className="flex shrink-0 items-center gap-1 text-[14px] active:opacity-60 disabled:opacity-40"
              style={{ color: 'var(--kite-accent)' }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading || gitLoading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          )}

          <div className="min-w-0 text-center">
            <h3 className="truncate text-[15px] font-semibold">
              {selected ? selected.name : filter === 'git' ? '代码改动' : '对话产物'}
            </h3>
            {!selected && sessionTitle && (
              <div className="truncate text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                {sessionTitle} · {visibleArtifacts.length} 项产物
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-12 shrink-0 text-right text-[15px] font-semibold active:opacity-60"
            style={{ color: 'var(--kite-accent)' }}
          >
            完成
          </button>
        </div>

        {/* DETAIL PREVIEW VIEW */}
        {selected ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 overflow-y-auto px-4 pb-6 pt-4">
              {/* Image Viewer with Pinch/Double-Tap Zoom & Swipe Navigation */}
              {selected.kind === 'image' && (
                <ZoomableImageStage
                  src={selectedRawUrl}
                  alt={selected.name}
                  hasPrev={selectedImgIdx > 0}
                  hasNext={selectedImgIdx >= 0 && selectedImgIdx < allImages.length - 1}
                  positionLabel={
                    allImages.length > 1 && selectedImgIdx >= 0
                      ? `${selectedImgIdx + 1} / ${allImages.length}`
                      : null
                  }
                  onPrev={() => {
                    if (selectedImgIdx > 0) setSelected(allImages[selectedImgIdx - 1]);
                  }}
                  onNext={() => {
                    if (selectedImgIdx >= 0 && selectedImgIdx < allImages.length - 1) {
                      setSelected(allImages[selectedImgIdx + 1]);
                    }
                  }}
                />
              )}

              {/* Video Viewer */}
              {selected.kind === 'video' && (
                <video
                  controls
                  playsInline
                  src={selectedRawUrl}
                  className="max-h-[62vh] w-full rounded-xl bg-black"
                />
              )}

              {/* Audio Player */}
              {selected.kind === 'audio' && (
                <div
                  className="rounded-xl p-4"
                  style={{ backgroundColor: 'var(--kite-surface)' }}
                >
                  <div className="mb-3 text-[13px] font-medium">{selected.name}</div>
                  <audio controls src={selectedRawUrl} className="w-full" />
                </div>
              )}

              {/* PDF Preview */}
              {selected.kind === 'pdf' && (
                <div className="space-y-3">
                  <iframe
                    src={selectedRawUrl}
                    title={selected.name}
                    className="h-[58vh] w-full rounded-xl border bg-white"
                    style={{ borderColor: 'var(--kite-border)' }}
                  />
                </div>
              )}

              {/* Markdown / Code / Text Viewer */}
              {(selected.kind === 'markdown' || selected.kind === 'text') && (
                <div>
                  {selected.kind === 'markdown' && (
                    <div className="mb-3 flex justify-end">
                      <button
                        type="button"
                        onClick={() => setRawMarkdown((v) => !v)}
                        className="rounded-lg px-2.5 py-1 text-[12px] font-medium"
                        style={{
                          backgroundColor: 'var(--kite-surface)',
                          color: 'var(--kite-accent)',
                        }}
                      >
                        {rawMarkdown ? '切换排版视图' : '查看 Markdown 源码'}
                      </button>
                    </div>
                  )}

                  {textLoading ? (
                    <div
                      className="rounded-xl py-10 text-center text-[13px]"
                      style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
                    >
                      正在读取内容...
                    </div>
                  ) : textError ? (
                    <div
                      className="rounded-xl px-4 py-3 text-[13px]"
                      style={{
                        backgroundColor: 'var(--kite-danger-soft)',
                        color: 'var(--kite-danger)',
                      }}
                    >
                      {textError}
                    </div>
                  ) : selected.kind === 'markdown' && !rawMarkdown ? (
                    <div
                      className="rounded-xl p-4"
                      style={{ backgroundColor: 'var(--kite-surface)' }}
                    >
                      <MarkdownView
                        content={textContent}
                        sessionId={sessionId}
                        artifacts={artifacts}
                        onSelectArtifact={(a) => setSelected(a)}
                      />
                    </div>
                  ) : (
                    <pre
                      className="overflow-x-auto rounded-xl border p-3.5 font-mono text-[12px] leading-relaxed select-text"
                      style={{
                        backgroundColor: 'var(--kite-terminal)',
                        borderColor: 'var(--kite-border)',
                        color: 'var(--kite-text)',
                      }}
                    >
                      <code>{textContent}</code>
                    </pre>
                  )}

                  {textTruncated && (
                    <p className="mt-2 text-center text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                      文件超过 512 KB，预览已截断，请点击下方下载查看完整文件。
                    </p>
                  )}
                </div>
              )}

              {/* Unsupported binary file fallback */}
              {selected.kind === 'other' && (
                <div
                  className="rounded-xl px-4 py-8 text-center"
                  style={{ backgroundColor: 'var(--kite-surface)' }}
                >
                  <FileIcon className="mx-auto h-8 w-8" style={{ color: 'var(--kite-muted)' }} />
                  <p className="mt-2 text-[14px] font-medium">{selected.name}</p>
                  <p className="mt-1 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                    此文件类型暂不支持内嵌预览，可直接保存查看。
                  </p>
                </div>
              )}

              {saveHint && (
                <div
                  className="mt-3 rounded-xl px-4 py-2 text-center text-[12px]"
                  style={{
                    backgroundColor: 'var(--kite-surface)',
                    color: 'var(--kite-text-secondary)',
                  }}
                >
                  {saveHint}
                </div>
              )}

              {/* Metadata inset card */}
              <div
                className="mt-4 rounded-xl px-4 py-2.5 text-[12px]"
                style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
              >
                <div className="truncate font-mono">{selected.displayPath}</div>
                <div className="mt-0.5">
                  {formatBytes(selected.size)} · {formatTime(selected.mtimeMs)}
                </div>
              </div>
            </div>

            {/* Bottom Action Bar */}
            <div
              className="flex items-center gap-2 border-t px-4 py-2.5"
              style={{
                backgroundColor: 'var(--kite-surface)',
                borderColor: 'var(--kite-border)',
              }}
            >
              {(selected.kind === 'markdown' || selected.kind === 'text') && (
                <button
                  type="button"
                  onClick={handleCopyText}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-medium active:opacity-75"
                  style={{
                    backgroundColor: 'var(--kite-surface-2)',
                    color: 'var(--kite-text)',
                  }}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? '已复制' : '复制全文'}
                </button>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={handleSaveOrShare}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-semibold active:opacity-80 disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--kite-accent)',
                  color: 'var(--kite-accent-fg)',
                }}
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : selected.kind === 'image' ? (
                  <Share className="h-4 w-4" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {saving ? '准备中...' : selected.kind === 'image' ? '存储 / 分享图片' : '保存 / 分享文件'}
              </button>
            </div>
          </div>
        ) : (
          /* LIST, GALLERY & GIT DIFF VIEW */
          <div className="flex-1 overflow-y-auto px-4 pb-6 pt-3">
            {/* 4-way iOS Segmented Control */}
            <div
              className="mb-4 grid grid-cols-4 rounded-[9px] p-0.5"
              style={{ backgroundColor: 'var(--kite-surface)' }}
            >
              {[
                { id: 'all', label: `全部 (${visibleArtifacts.length})` },
                { id: 'media', label: '图片' },
                { id: 'docs', label: '文档' },
                { id: 'git', label: '改动' },
              ].map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id as ArtifactsTab)}
                    className="rounded-[7px] py-1.5 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--kite-surface-2)' : 'transparent',
                      color: active ? 'var(--kite-text)' : 'var(--kite-muted)',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* GIT DIFF TAB */}
            {filter === 'git' ? (
              <div>
                {gitError && (
                  <div
                    className="mb-4 rounded-xl px-4 py-3 text-[13px]"
                    style={{
                      backgroundColor: 'var(--kite-danger-soft)',
                      color: 'var(--kite-danger)',
                    }}
                  >
                    {gitError}
                  </div>
                )}

                {gitLoading && !gitData ? (
                  <div
                    className="rounded-xl py-10 text-center text-[13px]"
                    style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
                  >
                    正在读取工作区 Git 改动...
                  </div>
                ) : !gitData || !gitData.isRepo ? (
                  <div
                    className="rounded-xl px-4 py-10 text-center"
                    style={{ backgroundColor: 'var(--kite-surface)' }}
                  >
                    <p className="text-[14px] font-medium">当前目录不是 Git 仓库</p>
                    <p className="mt-1 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                      在 Git 项目目录中运行时，可在这里实时查看红绿行级代码 Diff。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* Branch & Totals Summary */}
                    <div
                      className="flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-[12px]"
                      style={{ backgroundColor: 'var(--kite-surface)' }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <GitBranch className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--kite-accent)' }} />
                        <span className="truncate font-mono font-medium">{gitData.branch}</span>
                        <span className="truncate font-mono text-[11px]" style={{ color: 'var(--kite-muted)' }}>
                          {gitData.repoRoot}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] font-semibold">
                        <span style={{ color: 'var(--kite-green)' }}>+{gitData.totalAdditions}</span>
                        <span style={{ color: 'var(--kite-danger)' }}>-{gitData.totalDeletions}</span>
                      </div>
                    </div>

                    {gitData.files.length === 0 ? (
                      <div
                        className="rounded-xl px-4 py-8 text-center text-[13px]"
                        style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
                      >
                        工作区干净，暂无未提交改动
                      </div>
                    ) : (
                      gitData.files.map((file) => {
                        const isOpen = Boolean(expandedDiffs[file.path]);
                        const badge = statusBadgeStyle(file.status);
                        return (
                          <div
                            key={file.path}
                            className="overflow-hidden rounded-xl border"
                            style={{
                              backgroundColor: 'var(--kite-surface)',
                              borderColor: 'var(--kite-border)',
                            }}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDiffs((prev) => ({
                                  ...prev,
                                  [file.path]: !prev[file.path],
                                }))
                              }
                              className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left active:opacity-70"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded font-mono text-[10px] font-bold"
                                  style={{ backgroundColor: badge.bg, color: badge.color }}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate font-mono text-[12.5px] font-medium">
                                  {file.path}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="font-mono text-[11px]">
                                  <span style={{ color: 'var(--kite-green)' }}>+{file.additions}</span>{' '}
                                  <span style={{ color: 'var(--kite-danger)' }}>-{file.deletions}</span>
                                </span>
                                {isOpen ? (
                                  <ChevronDown className="h-4 w-4" style={{ color: 'var(--kite-muted)' }} />
                                ) : (
                                  <ChevronRight className="h-4 w-4" style={{ color: 'var(--kite-muted)' }} />
                                )}
                              </div>
                            </button>
                            {isOpen && (
                              <div className="border-t" style={{ borderColor: 'var(--kite-border)' }}>
                                <DiffLinesView diff={file.diff} />
                                {file.truncated && (
                                  <div
                                    className="px-3 py-1.5 text-[11px]"
                                    style={{ color: 'var(--kite-muted)' }}
                                  >
                                    Diff 内容较长，已截断展示前 120 KB。
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* ARTIFACTS & MEDIA LIST */
              <>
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

                {loading && visibleArtifacts.length === 0 ? (
                  <div
                    className="rounded-xl py-10 text-center text-[13px]"
                    style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
                  >
                    正在扫描对话产物...
                  </div>
                ) : filtered.length === 0 ? (
                  <div
                    className="rounded-xl px-4 py-10 text-center"
                    style={{ backgroundColor: 'var(--kite-surface)' }}
                  >
                    <p className="text-[14px] font-medium">暂无对话产物</p>
                    <p className="mt-1 text-[12px]" style={{ color: 'var(--kite-muted)' }}>
                      当 Agent 生成图片、Markdown 文档或修改代码文件后，会自动出现在这里。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Visual Image Gallery Grid */}
                    {mediaImages.length > 0 && (
                      <div>
                        <div
                          className="px-3 pb-1.5 text-[12px] font-medium"
                          style={{ color: 'var(--kite-muted)' }}
                        >
                          图片预览
                        </div>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                          {mediaImages.map((img) => (
                            <button
                              key={img.id}
                              type="button"
                              onClick={() => setSelected(img)}
                              className="group overflow-hidden rounded-xl border text-left active:opacity-80"
                              style={{
                                backgroundColor: 'var(--kite-surface)',
                                borderColor: 'var(--kite-border)',
                              }}
                            >
                              <div
                                className="aspect-square w-full overflow-hidden"
                                style={{ backgroundColor: 'var(--kite-terminal)' }}
                              >
                                <img
                                  src={buildArtifactRawUrl(sessionId, img.id)}
                                  alt={img.name}
                                  loading="lazy"
                                  className="h-full w-full object-cover"
                                />
                              </div>
                              <div className="px-2.5 py-2">
                                <div className="truncate text-[12px] font-medium">{img.name}</div>
                                <div
                                  className="mt-0.5 flex items-center justify-between text-[10px]"
                                  style={{ color: 'var(--kite-muted)' }}
                                >
                                  <span>{formatBytes(img.size)}</span>
                                  <span>{formatTime(img.mtimeMs)}</span>
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Inset Grouped File Sections */}
                    {groupedList.map(([cat, list]) => (
                      <div key={cat}>
                        <div
                          className="px-3 pb-1.5 text-[12px] font-medium"
                          style={{ color: 'var(--kite-muted)' }}
                        >
                          {CATEGORY_LABELS[cat]}
                        </div>
                        <div
                          className="overflow-hidden rounded-xl"
                          style={{ backgroundColor: 'var(--kite-surface)' }}
                        >
                          {list.map((item, idx) => (
                            <div key={item.id}>
                              {idx > 0 && (
                                <div
                                  className="ml-10 h-px"
                                  style={{ backgroundColor: 'var(--kite-border)' }}
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => setSelected(item)}
                                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left active:opacity-65"
                              >
                                <KindIcon kind={item.kind} />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-[14px] font-medium">{item.name}</div>
                                  <div
                                    className="mt-0.5 truncate text-[11px]"
                                    style={{ color: 'var(--kite-muted)' }}
                                  >
                                    {formatBytes(item.size)} · {formatTime(item.mtimeMs)} ·{' '}
                                    <span className="font-mono">{item.displayPath}</span>
                                  </div>
                                </div>
                                <ChevronRight
                                  className="h-4 w-4 shrink-0"
                                  style={{ color: 'var(--kite-muted)' }}
                                />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
