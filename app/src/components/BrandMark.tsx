export interface BrandMarkProps {
  size?: number;
  showLabel?: boolean;
  label?: string;
  className?: string;
}

/**
 * Custom geometric desktop instrument mark: precision waveform bars framed
 * inside a subtly chamfered speech-insight emblem. Zero raw CJK fallback glyph.
 */
export function BrandMark({
  size = 24,
  showLabel = false,
  label = "实时会议话术助手",
  className = "",
}: BrandMarkProps) {
  return (
    <span className={`brand-mark-root ${className}`.trim()}>
      <svg
        className="brand-mark-svg"
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="8"
          fill="var(--accent)"
        />
        <rect
          x="1.5"
          y="1.5"
          width="29"
          height="29"
          rx="7.5"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="1"
        />
        {/* Precision acoustic waveform + subtle insight spark */}
        <rect x="7.5" y="13.5" width="2.6" height="5" rx="1.3" fill="var(--accent-ink)" opacity="0.82" />
        <rect x="12.2" y="9" width="2.6" height="14" rx="1.3" fill="var(--accent-ink)" />
        <rect x="16.9" y="11.2" width="2.6" height="9.6" rx="1.3" fill="var(--accent-ink)" opacity="0.92" />
        <rect x="21.6" y="14" width="2.6" height="4.8" rx="1.3" fill="var(--accent-ink)" opacity="0.78" />
        <circle cx="22.9" cy="10.2" r="1.5" fill="var(--accent-ink)" />
      </svg>
      {showLabel && <span className="brand-mark-text">{label}</span>}
    </span>
  );
}
