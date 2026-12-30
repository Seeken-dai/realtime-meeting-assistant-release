import { Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PLAYBACK_BOOST_OPTIONS } from "../constants";

export type PlaybackBoostValue = 1 | 2.5 | 4;

export interface AudioSeekRequest {
  seconds: number;
  token: number;
  /** Defaults to true for explicit play-from-segment clicks; pass false to seek silently. */
  autoPlay?: boolean;
}

export interface BoostedMeetingAudioProps {
  src: string;
  seekRequest?: AudioSeekRequest | null;
  /** Controlled playback boost level (persisted in PersistedState.playbackBoost). */
  boost?: PlaybackBoostValue;
  defaultBoost?: PlaybackBoostValue;
  onBoostChange?: (next: PlaybackBoostValue) => void;
  onTimeChange: (seconds: number) => void;
  onPlayingChange: (playing: boolean) => void;
}

function normalizeBoost(value: number): PlaybackBoostValue {
  if (value === 2.5 || value === 4) return value;
  return 1;
}

/**
 * Single-row inline meeting audio player with Web Audio GainNode + DynamicsCompressor
 * boost for quiet far-field recordings. Never wraps boost selector onto a second line.
 */
export function BoostedMeetingAudio({
  src,
  seekRequest,
  boost: controlledBoost,
  defaultBoost = 1,
  onBoostChange,
  onTimeChange,
  onPlayingChange,
}: BoostedMeetingAudioProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const graphRef = useRef<{ ctx: AudioContext; gain: GainNode } | null>(null);
  const wiredRef = useRef(false);
  const [uncontrolledBoost, setUncontrolledBoost] =
    useState<PlaybackBoostValue>(defaultBoost);

  const boost = controlledBoost ?? uncontrolledBoost;
  const boostRef = useRef<PlaybackBoostValue>(boost);
  boostRef.current = boost;

  useEffect(() => {
    if (graphRef.current) {
      graphRef.current.gain.gain.value = boost;
    }
  }, [boost]);

  useEffect(() => {
    return () => {
      const graph = graphRef.current;
      graphRef.current = null;
      wiredRef.current = false;
      if (graph) void graph.ctx.close();
    };
  }, [src]);

  function ensurePlaybackGraph() {
    const el = audioRef.current;
    if (!el) return;
    const activeBoost = boostRef.current;
    if (wiredRef.current) {
      void graphRef.current?.ctx.resume();
      if (graphRef.current) graphRef.current.gain.gain.value = activeBoost;
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    gain.gain.value = activeBoost;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 12;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;
    source.connect(gain);
    gain.connect(compressor);
    compressor.connect(ctx.destination);
    graphRef.current = { ctx, gain };
    wiredRef.current = true;
    void ctx.resume();
  }

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !seekRequest) return;
    const applySeek = () => {
      el.currentTime = Math.max(
        0,
        Math.min(
          Number.isFinite(el.duration) ? el.duration : seekRequest.seconds,
          seekRequest.seconds,
        ),
      );
      if (seekRequest.autoPlay !== false) {
        ensurePlaybackGraph();
        void el.play().catch(() => undefined);
      }
    };
    if (el.readyState >= 1) {
      applySeek();
      return;
    }
    el.addEventListener("loadedmetadata", applySeek, { once: true });
    return () => el.removeEventListener("loadedmetadata", applySeek);
  }, [seekRequest]);

  function handleBoostSelect(nextRaw: number) {
    const next = normalizeBoost(nextRaw);
    if (controlledBoost === undefined) {
      setUncontrolledBoost(next);
    }
    onBoostChange?.(next);
  }

  return (
    <div className="audio-player">
      <audio
        ref={audioRef}
        controls
        src={src}
        preload="metadata"
        onPlay={() => {
          ensurePlaybackGraph();
          onPlayingChange(true);
        }}
        onPause={() => onPlayingChange(false)}
        onEnded={() => {
          onPlayingChange(false);
          onTimeChange(-1);
        }}
        onTimeUpdate={(event) => onTimeChange(event.currentTarget.currentTime)}
        onSeeked={(event) => onTimeChange(event.currentTarget.currentTime)}
      />
      <label
        className="audio-boost"
        title="仅放大本机回放音量，不会改写原始录音文件"
      >
        <Volume2 size={14} />
        <select
          value={boost}
          onChange={(event) => handleBoostSelect(Number(event.target.value))}
          aria-label="回放音量增强"
        >
          {PLAYBACK_BOOST_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
