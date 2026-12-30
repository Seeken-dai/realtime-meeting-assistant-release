import { Check, Clock3, Play } from "lucide-react";
import { memo, useMemo } from "react";
import type { ReactNode } from "react";
import { normalizeEvidenceMarkers } from "../constants";

export interface MarkdownDocumentProps {
  source: string;
  /** Scroll & highlight the matching transcript segment WITHOUT forcing audio autoplay. */
  onLocateEvidence?: (transcriptId: string) => void;
  /** Optional explicit audio playback trigger beside an evidence chip. */
  onPlayEvidence?: (transcriptId: string) => void;
  /** Backward-compatible alias for onLocateEvidence. */
  onEvidenceClick?: (transcriptId: string) => void;
}

function renderMarkdownInline(
  text: string,
  onLocate?: (transcriptId: string) => void,
  onPlay?: (transcriptId: string) => void,
): ReactNode[] {
  const normalized = normalizeEvidenceMarkers(text);
  const evidencePattern =
    /(?:\[|［|【)证据\s+(?:id=([^\s\]］】]+)\s+t=([^\]］】]+)|(待确认))(?:\]|］|】)/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let nodeIndex = 0;

  const renderText = (value: string, keyPrefix: string) =>
    value
      .split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g)
      .filter(Boolean)
      .map((part, index) => {
        const key = `${keyPrefix}-text-${index}`;
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return <strong key={key}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return <code key={key}>{part.slice(1, -1)}</code>;
        }
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
          return <em key={key}>{part.slice(1, -1)}</em>;
        }
        return <span key={key}>{part}</span>;
      });

  while ((match = evidencePattern.exec(normalized))) {
    if (match.index > cursor) {
      nodes.push(
        ...renderText(
          normalized.slice(cursor, match.index),
          `inline-${nodeIndex++}`,
        ),
      );
    }
    const raw = match[0];
    const transcriptId = match[1] || "";
    const timestamp = match[2] || "";
    const pending = Boolean(match[3]) || raw.includes("待确认");
    const label = pending ? "证据待确认" : `原文 ${timestamp}`;
    const title = pending
      ? "这条内容暂时没有可定位的原文"
      : `定位到转写片段 ${transcriptId}（${timestamp}）`;
    const key = `inline-evidence-${nodeIndex++}`;

    if (!pending && (onLocate || onPlay)) {
      nodes.push(
        <span className="minutes-evidence-group" key={key}>
          {onLocate ? (
            <button
              type="button"
              className="minutes-evidence-chip actionable"
              title={title}
              onClick={() => onLocate(transcriptId)}
            >
              <Clock3 size={11} />
              <span>{label}</span>
            </button>
          ) : (
            <span className="minutes-evidence-chip" title={title}>
              <Clock3 size={11} />
              <span>{label}</span>
            </span>
          )}
          {onPlay && (
            <button
              type="button"
              className="minutes-evidence-play"
              aria-label={`播放 ${timestamp} 处录音`}
              title={`从 ${timestamp} 处播放录音`}
              onClick={() => onPlay(transcriptId)}
            >
              <Play size={10} />
            </button>
          )}
        </span>,
      );
    } else {
      nodes.push(
        <span
          className={`minutes-evidence-chip ${pending ? "pending" : ""}`}
          key={key}
          title={title}
        >
          <Clock3 size={11} />
          <span>{label}</span>
        </span>,
      );
    }
    cursor = match.index + raw.length;
  }

  if (cursor < normalized.length) {
    nodes.push(...renderText(normalized.slice(cursor), `inline-${nodeIndex}`));
  }
  return nodes.length ? nodes : renderText(normalized, "inline-empty");
}

/**
 * Safe text-based Markdown renderer (no raw HTML injection).
 * Clickable evidence chips locate & highlight without forcing audio autoplay;
 * a separate subtle Play button triggers audio playback when onPlayEvidence is supplied.
 */
export const MarkdownDocument = memo(function MarkdownDocument({
  source,
  onLocateEvidence,
  onPlayEvidence,
  onEvidenceClick,
}: MarkdownDocumentProps) {
  const locateHandler = onLocateEvidence ?? onEvidenceClick;

  const blocks = useMemo(() => {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    const built: ReactNode[] = [];
    const isBlockStart = (line: string, next = "") =>
      /^(#{1,6})\s+/.test(line) ||
      /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line) ||
      /^\s*[-*]\s+/.test(line) ||
      /^\s*\d+\.\s+/.test(line) ||
      /^\s*>\s?/.test(line) ||
      /^```/.test(line) ||
      (line.includes("|") && /^\s*\|?[\s:|-]+\|\s*$/.test(next));

    for (let index = 0; index < lines.length; ) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }

      if (line.startsWith("```")) {
        const code: string[] = [];
        index += 1;
        while (index < lines.length && !lines[index].startsWith("```")) {
          code.push(lines[index]);
          index += 1;
        }
        index += 1;
        built.push(
          <pre className="markdown-code-block" key={`code-${index}`}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = Math.min(4, heading[1].length);
        const content = renderMarkdownInline(
          heading[2],
          locateHandler,
          onPlayEvidence,
        );
        if (level === 1) built.push(<h1 key={`h-${index}`}>{content}</h1>);
        if (level === 2) built.push(<h2 key={`h-${index}`}>{content}</h2>);
        if (level === 3) built.push(<h3 key={`h-${index}`}>{content}</h3>);
        if (level === 4) built.push(<h4 key={`h-${index}`}>{content}</h4>);
        index += 1;
        continue;
      }

      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        built.push(<hr key={`hr-${index}`} />);
        index += 1;
        continue;
      }

      if (
        line.includes("|") &&
        index + 1 < lines.length &&
        /^\s*\|?[\s:|-]+\|\s*$/.test(lines[index + 1])
      ) {
        const cells = (value: string) =>
          value
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((cell) => cell.trim());
        const header = cells(line);
        const rows: string[][] = [];
        index += 2;
        while (index < lines.length && lines[index].includes("|")) {
          rows.push(cells(lines[index]));
          index += 1;
        }
        built.push(
          <div className="markdown-table-wrap" key={`table-${index}`}>
            <table>
              <thead>
                <tr>
                  {header.map((cell, cellIndex) => (
                    <th key={cellIndex}>
                      {renderMarkdownInline(cell, locateHandler, onPlayEvidence)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {header.map((_, cellIndex) => (
                      <td key={cellIndex}>
                        {renderMarkdownInline(
                          row[cellIndex] || "",
                          locateHandler,
                          onPlayEvidence,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      if (/^\s*[-*]\s+/.test(line)) {
        const items: Array<{ text: string; task: boolean; checked: boolean }> =
          [];
        while (index < lines.length) {
          const match = lines[index].match(/^\s*[-*]\s+(.+)$/);
          if (!match) break;
          const task = match[1].match(/^\[([ xX])\]\s*(.*)$/);
          items.push({
            text: task ? task[2] : match[1],
            task: Boolean(task),
            checked: task ? task[1].toLowerCase() === "x" : false,
          });
          index += 1;
        }
        built.push(
          <ul
            className={
              items.some((item) => item.task) ? "markdown-task-list" : ""
            }
            key={`ul-${index}`}
          >
            {items.map((item, itemIndex) => (
              <li key={itemIndex}>
                {item.task && (
                  <span
                    className={`markdown-checkbox ${
                      item.checked ? "checked" : ""
                    }`}
                    aria-hidden="true"
                  >
                    {item.checked && <Check size={10} />}
                  </span>
                )}
                <span>
                  {renderMarkdownInline(
                    item.text,
                    locateHandler,
                    onPlayEvidence,
                  )}
                </span>
              </li>
            ))}
          </ul>,
        );
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (index < lines.length) {
          const match = lines[index].match(/^\s*\d+\.\s+(.+)$/);
          if (!match) break;
          items.push(match[1]);
          index += 1;
        }
        built.push(
          <ol key={`ol-${index}`}>
            {items.map((item, itemIndex) => (
              <li key={itemIndex}>
                {renderMarkdownInline(item, locateHandler, onPlayEvidence)}
              </li>
            ))}
          </ol>,
        );
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quote: string[] = [];
        while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
          quote.push(lines[index].replace(/^\s*>\s?/, ""));
          index += 1;
        }
        built.push(
          <blockquote key={`quote-${index}`}>
            {renderMarkdownInline(
              quote.join(" "),
              locateHandler,
              onPlayEvidence,
            )}
          </blockquote>,
        );
        continue;
      }

      const paragraph = [line.trim()];
      index += 1;
      while (
        index < lines.length &&
        lines[index].trim() &&
        !isBlockStart(lines[index], lines[index + 1] || "")
      ) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      built.push(
        <p key={`p-${index}`}>
          {renderMarkdownInline(
            paragraph.join(" "),
            locateHandler,
            onPlayEvidence,
          )}
        </p>,
      );
    }

    return built;
  }, [source, locateHandler, onPlayEvidence]);

  return <div className="markdown-document">{blocks}</div>;
});
