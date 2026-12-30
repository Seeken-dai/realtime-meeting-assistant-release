import { useEffect, useState, useSyncExternalStore } from "react";
import { formatTimecode } from "../constants";

/**
 * Isolated external audio-level store so high-frequency mic level updates
 * only re-render level meter widgets, never the root meeting console or AskDock.
 */
export const audioLevelStore = {
  value: 0.06,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) {
    audioLevelStore.listeners.add(listener);
    return () => {
      audioLevelStore.listeners.delete(listener);
    };
  },
  get() {
    return audioLevelStore.value;
  },
  set(next: number) {
    if (next === audioLevelStore.value) return;
    audioLevelStore.value = next;
    for (const listener of audioLevelStore.listeners) listener();
  },
};

export function useAudioLevel(): number {
  return useSyncExternalStore(audioLevelStore.subscribe, audioLevelStore.get);
}

/** Pre-meeting / settings microphone test level bars. */
export function DeviceLevelBars() {
  const level = useAudioLevel();
  return (
    <div className="level-bars" aria-label="麦克风输入音量">
      {Array.from({ length: 20 }).map((_, index) => (
        <i key={index} className={index / 20 < level ? "on" : ""} />
      ))}
    </div>
  );
}

/** Live meeting transport compact audio meter. */
export function LiveMeter() {
  const level = useAudioLevel();
  return (
    <div className="live-meter" aria-hidden="true">
      {Array.from({ length: 12 }).map((_, index) => (
        <i
          key={index}
          className={index / 12 < level ? "on" : ""}
          style={{ height: `${7 + ((index * 7) % 13)}px` }}
        />
      ))}
    </div>
  );
}

export interface TimecodeProps {
  startedAt: number | null;
  endedAt?: number;
}

/** Tabular-nums meeting elapsed clock; keeps running when recording is paused. */
export function Timecode({ startedAt, endedAt }: TimecodeProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt || endedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, endedAt]);

  if (!startedAt) return <div className="timecode">--:--:--</div>;
  return (
    <div className="timecode">
      {formatTimecode((endedAt || now) - startedAt)}
    </div>
  );
}
