export interface BrandMarkProps {
  size?: number;
  className?: string;
  title?: string;
}

/** Inline horizon/finder mark; no external image asset is loaded. */
export function BrandMark({ size = 36, className = '', title }: BrandMarkProps) {
  const labelled = typeof title === 'string' && title.length > 0;
  return (
    <svg
      className={['brand-mark', className].filter(Boolean).join(' ')}
      viewBox="0 0 48 48"
      width={size}
      height={size}
      role={labelled ? 'img' : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : true}
      focusable="false"
    >
      <rect
        x="3.5"
        y="3.5"
        width="41"
        height="41"
        rx="13"
        fill="var(--surface)"
        stroke="var(--hairline-strong)"
      />
      <path
        d="M10.5 30.5h27"
        stroke="var(--paper)"
        strokeOpacity="0.72"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path d="M15.5 30.5a8.5 8.5 0 0 1 17 0Z" fill="var(--accent)" />
      <path
        d="M10 12.5V9.5h3M38 12.5V9.5h-3M10 35.5v3h3M38 35.5v3h-3"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
