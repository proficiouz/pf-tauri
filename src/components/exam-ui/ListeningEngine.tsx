import { useEffect, useId, useRef, useState } from "react";
import { useBlobMedia } from "@/lib/media";
import { getVolume, setVolume, VOLUME_EVENT } from "@/lib/volume";
import { fmtCountdown } from "./model";

const REVIEW_SEC = 120;
const RATES = [0.75, 1, 1.25] as const;
const PLAY_ERROR = "Audio failed to play. Check your device volume and connection, then try again.";

type Props = {
  /** Remote group audio URL (may include ?attemptId= for replay counting). */
  src: string | null;
  title: string;
  /** Timed exam: play once, no pause/seek, then a 2:00 review countdown. */
  strict: boolean;
  onEnded?: () => void;
  onReviewComplete?: () => void;
  /** Part label from the runner (e.g. "Part 1"). Optional: omitted by current callers. */
  label?: string;
  /** Eyebrow skill label; defaults to "Listening". */
  skillLabel?: string;
  /**
   * Per-section question numbers for this part (q.number, 1-40 within the
   * listening section). Used only for the "Questions X–Y" badge — never
   * derived cumulatively across sections. Optional: omitted by current callers.
   */
  questionNumbers?: number[];
  /** Fallback badge count when numbers are unavailable. */
  questionCount?: number;
  /** Show the volume slider. Defaults to true (matches strict-mode behaviour today). */
  showVolume?: boolean;
};

function fmtTime(sec: number): string {
  return Number.isFinite(sec) && sec > 0 ? fmtCountdown(sec * 1000) : "0:00";
}

/** Re-fetch the authenticated blob on retry without dropping ?attemptId= etc. */
function withRetry(url: string | null, key: number): string | null {
  if (!url || key === 0) return url;
  return `${url}${url.includes("?") ? "&" : "?"}proficioRetry=${key}`;
}

function rangeLabel(questionNumbers?: number[], questionCount?: number): string | null {
  const nums = (questionNumbers ?? []).filter((n) => Number.isFinite(n));
  if (nums.length > 0) {
    const lo = Math.min(...nums);
    const hi = Math.max(...nums);
    return lo === hi ? `Question ${lo}` : `Questions ${lo}–${hi}`;
  }
  if (questionCount != null && questionCount > 0) {
    return `${questionCount} question${questionCount === 1 ? "" : "s"}`;
  }
  return null;
}

/** Decorative equalizer; the container always occupies space so nothing shifts. */
function Equalizer({ active }: { active: boolean }) {
  return (
    <span className="lst-eq" data-active={active} aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

/**
 * Listening audio engine. Strict mode mirrors the real computer-delivered
 * IELTS test (play once, volume only, read-only progress, review countdown,
 * auto-advance hook); practice mode adds pause/seek/replay/playback-rate.
 * Audio still loads via authenticated blob URLs (useBlobMedia).
 */
export default function ListeningEngine({
  src,
  title,
  strict,
  onEnded,
  onReviewComplete,
  label,
  skillLabel,
  questionNumbers,
  questionCount,
  showVolume = true,
}: Props) {
  const noteId = useId();
  const [retryKey, setRetryKey] = useState(0);
  const media = useBlobMedia(withRetry(src, retryKey));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [started, setStarted] = useState(false);
  const [ended, setEnded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [reviewLeft, setReviewLeft] = useState<number | null>(null);
  const [vol, setVol] = useState(() => getVolume());
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const [playError, setPlayError] = useState<string | null>(null);
  const doneRef = useRef(false);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const onReviewRef = useRef(onReviewComplete);
  onReviewRef.current = onReviewComplete;

  useEffect(() => {
    setStarted(false);
    setEnded(false);
    setPlaying(false);
    setReviewLeft(null);
    setCurrentTime(0);
    setDuration(0);
    setRate(1);
    setPlayError(null);
    setRetryKey(0);
    doneRef.current = false;
  }, [src]);

  useEffect(() => {
    if (reviewLeft == null) return;
    if (reviewLeft <= 0) {
      if (!doneRef.current) {
        doneRef.current = true;
        onReviewRef.current?.();
      }
      return;
    }
    const id = window.setTimeout(() => setReviewLeft((v) => (v == null ? v : v - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [reviewLeft]);

  // Follow the shared TopBar volume slider as well as our own.
  useEffect(() => {
    const onVol = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      if (typeof detail === "number") setVol(detail);
    };
    window.addEventListener(VOLUME_EVENT, onVol);
    return () => window.removeEventListener(VOLUME_EVENT, onVol);
  }, []);

  function changeVol(v: number) {
    setVol(v);
    setVolume(v); // syncs the TopBar slider via VOLUME_EVENT
    if (audioRef.current) audioRef.current.volume = v / 100;
  }

  function applyRate(r: (typeof RATES)[number]) {
    setRate(r);
    if (audioRef.current) audioRef.current.playbackRate = r;
  }

  async function playOnce() {
    const el = audioRef.current;
    if (!el || started) return;
    setStarted(true);
    try {
      el.volume = getVolume() / 100;
      await el.play();
      setPlayError(null);
    } catch {
      // Playback never began, so a retry does not break the play-once rule.
      setStarted(false);
      setPlaying(false);
      setPlayError(PLAY_ERROR);
    }
  }

  async function togglePractice() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      try {
        if (ended) el.currentTime = 0;
        el.volume = getVolume() / 100;
        el.playbackRate = rate;
        await el.play();
        setPlayError(null);
      } catch {
        setPlaying(false);
        setPlayError(PLAY_ERROR);
      }
    } else {
      el.pause();
    }
  }

  function handleEnded() {
    setEnded(true);
    setPlaying(false);
    onEndedRef.current?.();
    if (strict) setReviewLeft(REVIEW_SEC);
  }

  function handlePlay() {
    setPlaying(true);
    setStarted(true);
    setEnded(false);
    setPlayError(null);
  }

  function handleLoadedMetadata() {
    const el = audioRef.current;
    if (!el) return;
    setDuration(Number.isFinite(el.duration) ? el.duration : 0);
    el.volume = getVolume() / 100;
    if (!strict) el.playbackRate = rate;
  }

  function handleElementError() {
    setPlaying(false);
    setPlayError(PLAY_ERROR);
  }

  function seek(v: number) {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = v;
    setCurrentTime(v);
  }

  function retryPlay() {
    setPlayError(null);
    if (strict) {
      void playOnce();
    } else {
      void togglePractice();
    }
  }

  const eyebrow = [skillLabel ?? "Listening", label].filter(Boolean).join(" · ");
  const showTitle = Boolean(title) && title !== label;
  const badge = rangeLabel(questionNumbers, questionCount);
  const progressValue = duration > 0 ? Math.min(currentTime, duration) : 0;

  const header = (
    <div className="lst-head">
      <div className="lst-head-main">
        <p className="lst-eyebrow">{eyebrow}</p>
        {showTitle && <p className="exam-audio-title lst-title">{title}</p>}
      </div>
      {badge && <span className="lst-badge">{badge}</span>}
      <span className="lst-status" role="status">
        <Equalizer active={playing} />
        {playing ? "Now playing" : ended ? "Finished" : ""}
      </span>
    </div>
  );

  const volumeControl = showVolume ? (
    <label className="exam-vol">
      🔊
      <input
        type="range"
        min={0}
        max={100}
        value={vol}
        onChange={(e) => changeVol(Number(e.target.value))}
        aria-label="Volume"
        aria-valuetext={`${vol}%`}
        className="exam-range-sm"
      />
    </label>
  ) : null;

  const playErrorBox = playError ? (
    <p className="exam-audio-error lst-error" role="alert">
      {playError}
      {(!strict || !started) && (
        <button type="button" className="lst-retry" onClick={retryPlay} aria-label="Retry playing the audio">
          Retry
        </button>
      )}
      {strict && started && (
        <span className="lst-error-note"> In the timed exam this recording cannot be played again.</span>
      )}
    </p>
  ) : null;

  if (!src) {
    return (
      <p className="exam-audio-empty">
        No audio attached to this part. Answer from the material below.
      </p>
    );
  }
  if (media.loading) {
    return (
      <p className="exam-audio-empty" role="status">
        Loading audio…
      </p>
    );
  }
  if (media.error || !media.url) {
    return (
      <div className="exam-audio-error lst-error" role="alert">
        <span>Audio failed to load: {media.error ?? "Unknown media error."}</span>
        <button
          type="button"
          className="lst-retry"
          onClick={() => setRetryKey((k) => k + 1)}
          aria-label="Retry loading the audio"
        >
          Retry loading audio
        </button>
      </div>
    );
  }

  if (!strict) {
    return (
      <div className="exam-audio lst-card">
        {header}
        {/* Hidden element driven by the custom controls below (practice mode). */}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- captions track below */}
        <audio
          ref={audioRef}
          src={media.url}
          preload="metadata"
          onEnded={handleEnded}
          onPlay={handlePlay}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onLoadedMetadata={handleLoadedMetadata}
          onError={handleElementError}
          className="lst-hidden-audio"
        >
          <track kind="captions" />
        </audio>
        <div className="exam-audio-row lst-controls">
          <button
            type="button"
            onClick={() => void togglePractice()}
            className="exam-btn-primary lst-play"
            aria-label={playing ? `Pause audio: ${title}` : ended ? `Replay audio: ${title}` : `Play audio: ${title}`}
            aria-pressed={playing}
          >
            {playing ? "⏸ Pause" : ended ? "▶ Play again" : "▶ Play"}
          </button>
          <div className="lst-progress-wrap">
            <input
              type="range"
              className="lst-range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={progressValue}
              disabled={!duration}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label={`Seek: ${title}`}
              aria-valuetext={`${fmtTime(currentTime)} of ${fmtTime(duration)}`}
            />
            <div className="lst-times" aria-hidden="true">
              <span>{fmtTime(currentTime)}</span>
              <span>{fmtTime(duration)}</span>
            </div>
          </div>
          {volumeControl}
          <div className="lst-rate" role="group" aria-label="Playback speed">
            {RATES.map((r) => (
              <button
                key={r}
                type="button"
                className="lst-rate-btn"
                aria-pressed={rate === r}
                aria-label={`Playback speed ${r} times`}
                onClick={() => applyRate(r)}
              >
                {r}×
              </button>
            ))}
          </div>
        </div>
        <p className="exam-audio-note">
          Practice mode: you can pause, seek and replay this recording, and change the playback speed.
        </p>
        <div className="lst-statusline">
          {playErrorBox}
          {ended && !playError && (
            <p className="exam-audio-note" role="status">
              Finished — press “Play again” to listen again.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="exam-audio exam-audio-strict lst-card">
      {/* Hidden element: no native controls means no pause/seek UI. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- captions track below */}
      <audio
        ref={audioRef}
        src={media.url}
        preload="auto"
        controlsList="nodownload noplaybackrate"
        onEnded={handleEnded}
        onPlay={handlePlay}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={handleLoadedMetadata}
        onError={handleElementError}
        onContextMenu={(e) => e.preventDefault()}
        className="lst-hidden-audio"
      >
        <track kind="captions" />
      </audio>
      {header}
      <div className="exam-audio-row lst-controls">
        <button
          type="button"
          onClick={() => void playOnce()}
          disabled={started}
          className="exam-btn-primary lst-play"
          aria-label={
            started
              ? ended
                ? "Audio already played once — replay is not available in the timed exam"
                : "Playing once — pause and replay are not available in the timed exam"
              : `Play audio once: ${title}`
          }
          aria-describedby={noteId}
        >
          {started ? (ended ? "Played once" : "Playing… (once only)") : "▶ Play audio (once only)"}
        </button>
        {volumeControl}
        <span className="exam-review lst-review-slot" aria-live="polite">
          {reviewLeft != null && reviewLeft > 0 ? `Review: ${fmtCountdown(reviewLeft * 1000)}` : ""}
        </span>
      </div>
      <div className="lst-progress-wrap">
        <progress
          className="lst-progress"
          value={progressValue}
          max={duration || 1}
          aria-label="Playback progress — read-only: in the real exam the audio plays once and cannot be paused or rewound"
        />
        <div className="lst-times" aria-hidden="true">
          <span>{fmtTime(currentTime)}</span>
          <span>{fmtTime(duration)}</span>
        </div>
      </div>
      <p className="exam-audio-note lst-lock" id={noteId}>
        🔒 In the real exam the audio plays once — pause, seek and replay are not available. You can adjust the
        volume at any time.
      </p>
      <div className="lst-statusline">
        {playErrorBox}
        {ended && !playError && (
          <p className="exam-audio-note" role="status">
            Played once — the timed recording cannot be played again. Use the review time to check your answers.
          </p>
        )}
      </div>
    </div>
  );
}
