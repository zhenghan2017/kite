interface ThinkingLoaderProps {
  compact?: boolean;
}

const SPOKES = Array.from({ length: 12 }, (_, i) => ({
  angle: i * 30,
  delay: `${-((12 - i) * 0.075).toFixed(3)}s`,
}));

/**
 * Classic single-line-height Apple-style 12-spoke activity spinner in theme accent color + "思考中…".
 */
export function ThinkingLoader({ compact = false }: ThinkingLoaderProps) {
  const size = compact ? 14 : 16;

  return (
    <div
      className={`inline-flex items-center select-none ${compact ? 'h-5 gap-1.5' : 'h-6 gap-2'}`}
      role="status"
      aria-label="思考中"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        className="shrink-0"
        style={{ color: 'var(--kite-accent)' }}
        aria-hidden="true"
      >
        {SPOKES.map((spoke) => (
          <rect
            key={spoke.angle}
            x="10.9"
            y="1.6"
            width="2.2"
            height="5.8"
            rx="1.1"
            fill="currentColor"
            transform={`rotate(${spoke.angle} 12 12)`}
            className="kite-spinner-spoke"
            style={{ animationDelay: spoke.delay }}
          />
        ))}
      </svg>
      <span
        className={compact ? 'text-[13px] leading-none' : 'text-[14px] leading-none'}
        style={{ color: 'var(--kite-text-secondary)' }}
      >
        思考中…
      </span>
    </div>
  );
}
