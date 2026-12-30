import {
  Mic2,
  Pencil,
  Split,
  UserRoundCheck,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { fixedMenuStyle } from "../constants";
import type { FixedMenuPosition } from "../constants";

export interface SpeakerMenuOption {
  id: string;
  name: string;
  isMe?: boolean;
  segmentCount?: number;
}

export interface SpeakerMenuProps {
  open: boolean;
  position: FixedMenuPosition;
  /**
   * "segment": actions for one segment/line (reassign single segment, split, learn voiceprint)
   * "speaker": actions for all utterances of this speaker (rename, mark as me, merge all)
   * "combined": right-click context menu exposing segment actions + speaker actions cleanly
   */
  scope: "segment" | "speaker" | "combined";
  speakerId: string;
  speakerName: string;
  isCurrentMe?: boolean;
  canMarkAsMe?: boolean;
  markAsMeDisabledReason?: string;
  /** Other speakers available as reassignment/merge targets. */
  otherSpeakers: SpeakerMenuOption[];
  /** Show "这是我（学习声纹）" item when offline mode or history clip is eligible. */
  showLearnVoiceprint?: boolean;
  canLearnVoiceprint?: boolean;
  learningVoiceprint?: boolean;
  learnVoiceprintHint?: string;
  onLearnVoiceprint?: () => void;
  onReassignSegment?: (targetSpeakerId: string) => void;
  onReassignSegmentToOther?: () => void;
  onSplitNewSpeaker?: () => void;
  onRenameSpeaker?: (nextName: string) => void;
  onMarkAsMe?: () => void;
  onMergeSpeaker?: (targetSpeakerId: string) => void;
  onMergeSpeakerToOther?: () => void;
  onClose: () => void;
}

export function SpeakerMenu({
  open,
  position,
  scope,
  speakerId,
  speakerName,
  isCurrentMe = false,
  canMarkAsMe = true,
  markAsMeDisabledReason,
  otherSpeakers,
  showLearnVoiceprint = false,
  canLearnVoiceprint = false,
  learningVoiceprint = false,
  learnVoiceprintHint,
  onLearnVoiceprint,
  onReassignSegment,
  onReassignSegmentToOther,
  onSplitNewSpeaker,
  onRenameSpeaker,
  onMarkAsMe,
  onMergeSpeaker,
  onMergeSpeakerToOther,
  onClose,
}: SpeakerMenuProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(speakerName);

  useEffect(() => {
    setRenaming(false);
    setDraftName(speakerName);
  }, [open, speakerId, speakerName]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const showSegmentSection = scope === "segment" || scope === "combined";
  const showSpeakerSection = scope === "speaker" || scope === "combined";
  const hasOtherNonMeTarget = otherSpeakers.some(
    (s) => s.id === "other" || s.name === "对方" || !s.isMe,
  );

  return (
    <>
      <div className="menu-backdrop" onClick={onClose} />
      <div
        className="speaker-menu"
        role="menu"
        aria-label="说话人操作菜单"
        style={fixedMenuStyle(position)}
      >
        {renaming && onRenameSpeaker ? (
          <form
            className="rename-form"
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = draftName.trim();
              if (trimmed) onRenameSpeaker(trimmed);
              onClose();
            }}
          >
            <input
              autoFocus
              aria-label="说话人名称"
              value={draftName}
              placeholder="如：客户-张总"
              onChange={(event) => setDraftName(event.target.value)}
            />
            <button className="button primary xs" type="submit">
              保存
            </button>
          </form>
        ) : (
          <>
            {showSegmentSection && (
              <>
                {showLearnVoiceprint && onLearnVoiceprint && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="accent-item"
                      disabled={!canLearnVoiceprint || learningVoiceprint}
                      title={learnVoiceprintHint}
                      onClick={() => {
                        onLearnVoiceprint();
                        onClose();
                      }}
                    >
                      <Mic2 size={14} />
                      <span>
                        {learningVoiceprint
                          ? "正在学习声纹…"
                          : canLearnVoiceprint
                            ? "这是我（学习声纹）"
                            : learnVoiceprintHint || "需 3 秒以上有效原话"}
                      </span>
                    </button>
                    <div className="menu-divider" />
                  </>
                )}

                {onReassignSegment && (
                  <>
                    <div className="menu-label">只改这一段的归属</div>
                    {otherSpeakers.map((target) => (
                      <button
                        key={`seg-${target.id}`}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onReassignSegment(target.id);
                          onClose();
                        }}
                      >
                        <Users size={13} />
                        <span>{target.isMe ? "我" : target.name}</span>
                      </button>
                    ))}
                    {!hasOtherNonMeTarget && onReassignSegmentToOther && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onReassignSegmentToOther();
                          onClose();
                        }}
                      >
                        <Users size={13} />
                        <span>对方</span>
                      </button>
                    )}
                  </>
                )}

                {onSplitNewSpeaker && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSplitNewSpeaker();
                      onClose();
                    }}
                  >
                    <Split size={13} />
                    <span>新建说话人（第三人）</span>
                  </button>
                )}
              </>
            )}

            {showSegmentSection && showSpeakerSection && (
              <div className="menu-divider" />
            )}

            {showSpeakerSection && (
              <>
                <div className="menu-label">
                  调整「{isCurrentMe ? "我" : speakerName}」的全部发言
                </div>
                {onRenameSpeaker && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDraftName(speakerName);
                      setRenaming(true);
                    }}
                  >
                    <Pencil size={13} />
                    <span>重命名说话人…</span>
                  </button>
                )}

                {onMarkAsMe && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isCurrentMe || !canMarkAsMe}
                    title={
                      isCurrentMe
                        ? "当前已标记为「我」"
                        : !canMarkAsMe
                          ? markAsMeDisabledReason ||
                            "拆分出来的说话人无法作为「我」，请在原始说话人上标记"
                          : undefined
                    }
                    onClick={() => {
                      onMarkAsMe();
                      onClose();
                    }}
                  >
                    <UserRoundCheck size={13} />
                    <span>{isCurrentMe ? "已标记为「我」" : "标记为「我」"}</span>
                  </button>
                )}

                {onMergeSpeaker && otherSpeakers.length > 0 && (
                  <>
                    <div className="menu-divider" />
                    <div className="menu-label">将该说话人全部发言改派给</div>
                    {otherSpeakers.map((target) => (
                      <button
                        key={`merge-${target.id}`}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onMergeSpeaker(target.id);
                          onClose();
                        }}
                      >
                        <span>{target.isMe ? "我" : target.name}</span>
                        {target.segmentCount !== undefined && (
                          <small>{target.segmentCount} 段</small>
                        )}
                      </button>
                    ))}
                  </>
                )}

                {onMergeSpeakerToOther && otherSpeakers.length === 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onMergeSpeakerToOther();
                      onClose();
                    }}
                  >
                    <span>全部改派给「对方」</span>
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
