import { Loader2 } from 'lucide-react';

interface ThinkingLoaderProps {
  compact?: boolean;
  label?: string;
}

/**
 * Unified accent-colored circular spinner matching TodoChecklistBlock & ProcessTimeline.
 */
export function ThinkingLoader({ compact = false, label = '思考中…' }: ThinkingLoaderProps) {
  return (
    <div
      className={`inline-flex items-center select-none ${compact ? 'h-5 gap-1.5' : 'h-6 gap-2'}`}
      role="status"
      aria-label={label}
    >
      <Loader2
        className="h-3.5 w-3.5 shrink-0 animate-spin"
        style={{ color: 'var(--kite-accent)' }}
        aria-hidden="true"
      />
      <span
        className={compact ? 'text-[12.5px] font-medium leading-none' : 'text-[13px] font-medium leading-none'}
        style={{ color: 'var(--kite-text-secondary)' }}
      >
        {label}
      </span>
    </div>
  );
}
