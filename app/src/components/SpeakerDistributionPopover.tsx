import { useState } from "react";
import type { FocusEvent } from "react";
import { formatSpeakerDuration, speakerColor } from "../constants";
import type { buildSpeakerDistribution } from "../timeline";

export interface SpeakerDistributionPopoverProps {
  count: number;
  distribution: ReturnType<typeof buildSpeakerDistribution>;
}

export function SpeakerDistributionPopover({
  count,
  distribution,
}: SpeakerDistributionPopoverProps) {
  const [open, setOpen] = useState(false);

  const closeOnBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setOpen(false);
    }
  };

  return (
    <div
      className="speaker-summary-anchor"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={closeOnBlur}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="speaker-summary-trigger"
        aria-label={`${count} 位说话人，查看发言分布`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <strong>{count}</strong>
        <span>位说话人</span>
      </button>

      {open && (
        <div
          className="speaker-distribution-popover"
          role="dialog"
          aria-label="说话人分布"
        >
          <header>
            <div>
              <strong>说话人发言分布</strong>
              <small>按有效发言时长计算</small>
            </div>
            <span>{formatSpeakerDuration(distribution.totalMs)}</span>
          </header>

          {distribution.rows.length === 0 ? (
            <div className="speaker-distribution-empty">
              <span>暂无可用的发言时间数据</span>
              <small>具备录音时间轴后将自动展示发言分布。</small>
            </div>
          ) : (
            <div className="speaker-distribution-list">
              {distribution.rows.map((row) => {
                const color = speakerColor(row.key, row.name === "我");
                const duration = Math.max(distribution.recordingDurationMs, 1);
                return (
                  <div className="speaker-distribution-row" key={row.key}>
                    <div className="speaker-distribution-meta">
                      <span
                        className="speaker-distribution-swatch"
                        style={{ background: color }}
                      />
                      <strong title={row.name}>{row.name}</strong>
                      <span>{formatSpeakerDuration(row.durationMs)}</span>
                      <em>{row.percentage.toFixed(1)}%</em>
                    </div>
                    <div
                      className="speaker-distribution-timeline"
                      aria-label={`${row.name} 在整场录音中的发言时间轴`}
                    >
                      {row.segments.map((segment, index) => (
                        <i
                          key={`${row.key}-${segment.startMs}-${index}`}
                          style={{
                            left: `${Math.max(
                              0,
                              (segment.startMs / duration) * 100,
                            )}%`,
                            width: `${Math.max(
                              0.8,
                              ((segment.endMs - segment.startMs) / duration) *
                                100,
                            )}%`,
                            background: color,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {distribution.approximate && (
            <p className="speaker-distribution-note">部分发言时长为估算值</p>
          )}
        </div>
      )}
    </div>
  );
}
