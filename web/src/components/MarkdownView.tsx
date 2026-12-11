import { useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { buildArtifactRawUrl } from '../api';
import type { SessionArtifact } from '../types';

function allowFileUrlTransform(url: string): string {
  if (/^file:\/\//i.test(url)) return url;
  return defaultUrlTransform(url);
}

export function isLocalFileHref(href: string): boolean {
  return /^(file:\/\/|\/|~\/|\.\.?\/)/i.test(href.trim());
}

export function matchArtifactByHref(
  rawSrc: string,
  artifacts: SessionArtifact[]
): SessionArtifact | null {
  if (!rawSrc || artifacts.length === 0) return null;
  let cleaned = rawSrc.trim().replace(/^file:\/\//i, '').split('#')[0].split('?')[0];
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // keep raw path if malformed percent-encoding
  }
  const normalized = cleaned.replace(/\\/g, '/');
  const base = normalized.split('/').pop() || '';

  // 1. Exact path or ~/suffix match (highest precision when multiple files share a basename)
  for (const a of artifacts) {
    const dp = (a.displayPath || '').replace(/\\/g, '/');
    if (!dp) continue;
    if (normalized === dp) return a;
    if (dp.startsWith('~/') && normalized.endsWith(dp.slice(1))) return a;
    if (normalized.startsWith('~/') && dp.endsWith(normalized.slice(1))) return a;
  }

  // 2. Relative path suffix match (e.g. "../../assets/kite/kite-ui-main.png" -> "/assets/kite/kite-ui-main.png")
  const relTail = normalized.replace(/^(\.\.?\/)+/, '');
  if (relTail.includes('/')) {
    for (const a of artifacts) {
      const dp = (a.displayPath || '').replace(/\\/g, '/');
      if (dp.endsWith(`/${relTail}`) || dp === relTail) return a;
    }
  }

  // 3. Basename match
  for (const a of artifacts) {
    if (a.name === base || normalized.endsWith(`/${a.name}`)) {
      return a;
    }
  }
  return null;
}

interface MarkdownViewProps {
  content: string;
  sessionId?: string | null;
  artifacts?: SessionArtifact[];
  onSelectArtifact?: (artifact: SessionArtifact) => void;
  onOpenLocalHref?: (href: string) => void | Promise<void>;
}

function CodeBlock({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const rawCode = String(children ?? '').replace(/\n$/, '');
  const lang = (className || '').replace(/^language-/, '');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="my-3.5 overflow-hidden rounded-2xl border"
      style={{
        backgroundColor: 'var(--kite-terminal)',
        borderColor: 'var(--kite-border)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3.5 py-2 text-[11px]"
        style={{
          borderColor: 'var(--kite-border)',
          color: 'var(--kite-muted)',
        }}
      >
        <span className="font-mono lowercase tracking-wide">{lang || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 active:opacity-60"
          style={{ color: copied ? 'var(--kite-green)' : 'var(--kite-muted)' }}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-[1.6]">
        <code style={{ color: 'var(--kite-text)' }}>{rawCode}</code>
      </pre>
    </div>
  );
}

export function MarkdownView({
  content,
  sessionId,
  artifacts = [],
  onSelectArtifact,
  onOpenLocalHref,
}: MarkdownViewProps) {
  const artifactMatcher = useMemo(() => {
    return (rawSrc: string): SessionArtifact | null => matchArtifactByHref(rawSrc, artifacts);
  }, [artifacts]);

  return (
    <div
      className="kite-md select-text space-y-3.5 text-[15.5px] leading-[1.72] tracking-[-0.005em]"
      style={{ color: 'var(--kite-text)' }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={allowFileUrlTransform}
        components={{
          h1: ({ children }) => (
            <h1
              className="pt-2 text-[19px] font-semibold leading-snug tracking-tight"
              style={{ color: 'var(--kite-text)' }}
            >
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2
              className="pt-2 text-[17px] font-semibold leading-snug tracking-tight"
              style={{ color: 'var(--kite-text)' }}
            >
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3
              className="pt-1.5 text-[15.5px] font-semibold leading-snug"
              style={{ color: 'var(--kite-text)' }}
            >
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4
              className="pt-1 text-[15px] font-semibold leading-snug"
              style={{ color: 'var(--kite-text)' }}
            >
              {children}
            </h4>
          ),
          p: ({ children }) => (
            <p className="break-words opacity-[0.92]">{children}</p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold opacity-100" style={{ color: 'var(--kite-text)' }}>
              {children}
            </strong>
          ),
          ul: ({ children }) => (
            <ul className="list-disc space-y-1.5 pl-5 opacity-[0.92]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1.5 pl-5 opacity-[0.92]">{children}</ol>
          ),
          li: ({ children }) => <li className="break-words pl-0.5">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote
              className="my-2 border-l-2 pl-3.5 py-0.5 text-[14.5px] leading-relaxed"
              style={{
                borderColor: 'var(--kite-border-strong)',
                color: 'var(--kite-text-secondary)',
              }}
            >
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr
              className="my-5 border-0 border-t"
              style={{ borderColor: 'var(--kite-border)' }}
            />
          ),
          table: ({ children }) => (
            <div
              className="my-3.5 overflow-x-auto rounded-2xl border"
              style={{
                borderColor: 'var(--kite-border)',
                backgroundColor: 'var(--kite-surface)',
              }}
            >
              <table className="w-full border-collapse text-left text-[13px] leading-relaxed">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead style={{ backgroundColor: 'var(--kite-surface-2)' }}>{children}</thead>
          ),
          th: ({ children }) => (
            <th
              className="border-b px-3.5 py-2.5 font-semibold whitespace-nowrap"
              style={{ borderColor: 'var(--kite-border)', color: 'var(--kite-text)' }}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              className="border-b px-3.5 py-2.5 align-top"
              style={{ borderColor: 'var(--kite-border)', color: 'var(--kite-text-secondary)' }}
            >
              {children}
            </td>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className) || String(children ?? '').includes('\n');
            if (isBlock) {
              return <CodeBlock className={className}>{children}</CodeBlock>;
            }
            return (
              <code
                {...props}
                className="rounded-md px-1.5 py-[2px] font-mono text-[13px]"
                style={{
                  backgroundColor: 'var(--kite-surface)',
                  color: 'var(--kite-text)',
                }}
              >
                {children}
              </code>
            );
          },
          a: ({ href, children }) => {
            const matched = href ? artifactMatcher(href) : null;
            if (matched && onSelectArtifact) {
              return (
                <button
                  type="button"
                  onClick={() => onSelectArtifact(matched)}
                  className="inline cursor-pointer underline decoration-current/45 underline-offset-2 active:opacity-65"
                  style={{ color: 'var(--kite-accent)' }}
                >
                  {children}
                </button>
              );
            }
            if (href && isLocalFileHref(href) && onOpenLocalHref) {
              return (
                <button
                  type="button"
                  onClick={() => void onOpenLocalHref(href)}
                  className="inline cursor-pointer underline decoration-current/45 underline-offset-2 active:opacity-65"
                  style={{ color: 'var(--kite-accent)' }}
                >
                  {children}
                </button>
              );
            }
            if (href && /^https?:\/\//i.test(href)) {
              return (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className="underline decoration-current/40 underline-offset-2"
                  style={{ color: 'var(--kite-accent)' }}
                >
                  {children}
                </a>
              );
            }
            return (
              <span className="font-mono text-[13.5px]" style={{ color: 'var(--kite-accent)' }}>
                {children}
              </span>
            );
          },
          img: ({ src, alt }) => {
            const matched = src ? artifactMatcher(src) : null;
            const resolvedSrc =
              matched && sessionId
                ? buildArtifactRawUrl(sessionId, matched.id)
                : src && /^https?:\/\//i.test(src)
                  ? src
                  : null;
            if (!resolvedSrc) {
              return (
                <span
                  className="inline-block rounded-lg px-2 py-1 font-mono text-[11px]"
                  style={{ backgroundColor: 'var(--kite-surface)', color: 'var(--kite-muted)' }}
                >
                  [图片: {alt || src}]
                </span>
              );
            }
            return (
              <button
                type="button"
                onClick={() => matched && onSelectArtifact?.(matched)}
                className="my-2.5 block max-w-full overflow-hidden rounded-2xl border text-left active:opacity-80"
                style={{ borderColor: 'var(--kite-border)' }}
              >
                <img
                  src={resolvedSrc}
                  alt={alt || ''}
                  loading="lazy"
                  className="max-h-72 w-auto max-w-full object-contain"
                />
              </button>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
