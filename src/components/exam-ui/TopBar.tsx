export type SaveState = "saved" | "saving" | "offline";

type Props = {
  candidateName: string | null;
  sectionTitle: string;
  partLabel: string;
  /** Milliseconds left (server-corrected), or null when untimed. */
  remainingMs: number | null;
  timeUp: boolean;
  volumeVisible: boolean;
  volume: number;
  onVolume: (v: number) => void;
  fontSize: number;
  onFontSize: (px: number) => void;
  dark: boolean;
  onToggleDark: () => void;
  saveState: SaveState;
  onHelp: () => void;
  onExit: () => void;
  back?: { label: string; onClick: () => void } | null;
  /** Answered count within the current section (per-section numbering). */
  sectionAnswered?: number;
  /** Total questions within the current section. */
  sectionTotal?: number;
  /** Keyboard-shortcuts popover visibility (owned by ExamRunner). */
  shortcutsOpen?: boolean;
  onToggleShortcuts?: () => void;
};

/** Tabular countdown: mm:ss, or hh:mm:ss once an hour remains. */
export function formatExamCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${String(h).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Thin IELTS-style top bar: candidate left, prominent countdown center-right,
 * section progress + autosave status, controls, and a shortcuts popover.
 * The popover is rendered here but its open state is owned by ExamRunner so
 * the global keyboard handler can close it with Escape.
 */
export default function TopBar(p: Props) {
  const remaining = p.remainingMs;
  const underFiveMin = remaining != null && remaining < 5 * 60_000;
  const underOneMin = remaining != null && remaining < 60_000;
  const underTenSec = remaining != null && remaining > 0 && remaining <= 10_000;
  const timerClass = [
    "exam-timer",
    underFiveMin ? "exam-timer-warning" : "",
    underOneMin ? "exam-timer-urgent" : "",
    underTenSec ? "exam-timer-pulse" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const showProgress = p.sectionTotal != null && p.sectionTotal > 0 && p.sectionAnswered != null;
  const pct = showProgress
    ? Math.min(100, Math.max(0, Math.round(((p.sectionAnswered ?? 0) / (p.sectionTotal ?? 1)) * 100)))
    : 0;
  const shortcutsOpen = !!p.shortcutsOpen;
  return (
    <header className="exam-topbar">
      {p.back && (
        <button type="button" onClick={p.back.onClick} className="exam-btn-ghost" title={p.back.label}>
          ← {p.back.label}
        </button>
      )}
      <div className="exam-topbar-id">
        <span className="exam-topbar-name">{p.candidateName ?? "Candidate"}</span>
        <span className="exam-topbar-section">
          {p.sectionTitle} · {p.partLabel}
        </span>
      </div>

      <div className="exam-topbar-mid">
        <span className={timerClass} role="timer" aria-live="off" aria-label="Time remaining">
          {remaining == null ? "No limit" : p.timeUp ? "Time up" : formatExamCountdown(remaining)}
        </span>
        {showProgress && (
          <span className="exam-progress" aria-label={`Answered ${p.sectionAnswered} of ${p.sectionTotal} questions in this section`}>
            <span
              className="exam-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={p.sectionTotal}
              aria-valuenow={p.sectionAnswered}
              aria-label="Section progress"
            >
              <span className="exam-progress-fill" style={{ width: `${pct}%` }} />
            </span>
            <span className="exam-progress-text tabular-nums">
              {p.sectionAnswered}/{p.sectionTotal} answered
            </span>
          </span>
        )}
        <span className={`exam-savestate exam-savestate-${p.saveState}`} role="status">
          {p.saveState === "saved" ? "Saved ✓" : p.saveState === "saving" ? "Saving…" : "Offline"}
        </span>
      </div>

      <div className="exam-topbar-controls">
        {p.volumeVisible && (
          <label className="exam-control" title="Volume">
            <span aria-hidden="true">🔊</span>
            <input
              type="range"
              min={0}
              max={100}
              value={p.volume}
              onChange={(e) => p.onVolume(Number(e.target.value))}
              aria-label="Volume"
              className="exam-range-sm"
            />
          </label>
        )}
        <label className="exam-control" title="Text size">
          <span aria-hidden="true" className="exam-aa">A</span>
          <input
            type="range"
            min={14}
            max={20}
            step={1}
            value={p.fontSize}
            onChange={(e) => p.onFontSize(Number(e.target.value))}
            aria-label="Text size"
            className="exam-range-sm"
          />
        </label>
        <button
          type="button"
          onClick={p.onToggleDark}
          aria-pressed={p.dark}
          title={p.dark ? "Light theme" : "Dark theme"}
          className="exam-btn-ghost"
        >
          {p.dark ? "☀" : "◐"}
        </button>
        <div className="exam-shortcuts-wrap">
          <button
            type="button"
            onClick={() => {
              if (p.onToggleShortcuts) p.onToggleShortcuts();
              else p.onHelp();
            }}
            aria-haspopup="dialog"
            aria-expanded={shortcutsOpen}
            title="Keyboard shortcuts"
            aria-label="Keyboard shortcuts"
            className="exam-btn-ghost"
          >
            ?
          </button>
          {shortcutsOpen && (
            <div className="exam-shortcuts-pop" role="dialog" aria-label="Keyboard shortcuts">
              <h3>Keyboard shortcuts</h3>
              <ul>
                <li>
                  <kbd>Alt</kbd>+<kbd>←</kbd> or <kbd>Ctrl</kbd>+<kbd>←</kbd> Previous question
                </li>
                <li>
                  <kbd>Alt</kbd>+<kbd>→</kbd> or <kbd>Ctrl</kbd>+<kbd>→</kbd> Next question
                </li>
                <li>
                  <kbd>f</kbd> Flag current question for review
                </li>
                <li>
                  <kbd>Esc</kbd> Close this panel
                </li>
              </ul>
              <button
                type="button"
                className="exam-btn-ghost exam-btn-xs exam-shortcuts-help"
                onClick={() => p.onHelp()}
              >
                Exam help
              </button>
            </div>
          )}
        </div>
        <button type="button" onClick={p.onExit} className="exam-btn-ghost" title="Exit exam">
          Exit
        </button>
      </div>
    </header>
  );
}
