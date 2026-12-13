import { useId, type KeyboardEvent } from "react";
import BlobImage from "@/components/exam/BlobImage";
import SpeakingPane from "@/components/exam/SpeakingPane";
import { MultilevelRecorder, type MediaPhase } from '@/components/exam/multilevel-media';
import { post } from '@/lib/api';
import { uploadMockSpeaking } from '@/lib/mocks';
import { countWords } from "@/lib/exam-types";
import type { RunnerQuestion } from "@/lib/tests";
import type { UIQuestion } from "./model";

export interface WidgetProps {
  q: UIQuestion;
  value: string;
  onChange: (v: string, immediate?: boolean) => void;
  fontSize: number;
  /** Optional: set while submitting/locked. Callers that pass nothing keep current behaviour. */
  disabled?: boolean;
}

function Letters({ index }: { index: number }) {
  return <span className="exam-opt-letter">{String.fromCharCode(65 + index)}</span>;
}

function CheckMark() {
  return (
    <span className="exam-opt-check" aria-hidden="true">
      ✓
    </span>
  );
}

/**
 * Map a single keypress to an option index: `1`–`9` select options 1–9 and
 * `A`–`Z` select options A–Z (positional, matching the letter badges).
 * Returns null for any other key or an out-of-range position.
 */
export function choiceIndexFromKey(key: string, count: number): number | null {
  if (count <= 0) return null;
  if (/^[1-9]$/.test(key)) {
    const i = Number(key) - 1;
    return i < count ? i : null;
  }
  if (/^[a-zA-Z]$/.test(key)) {
    const i = key.toUpperCase().charCodeAt(0) - 65;
    return i < count ? i : null;
  }
  return null;
}

/** True when the event came from a text-entry control that owns its keys. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target.tagName === "INPUT") {
    const type = (target.getAttribute("type") ?? "text").toLowerCase();
    return type !== "radio" && type !== "checkbox";
  }
  return false;
}

/**
 * Shared container-scoped keyboard support for choice widgets. Only runs
 * from the widget container's own onKeyDown (never a document listener) and
 * never hijacks text entry or browser/OS shortcuts.
 */
function handleChoiceKeyDown(
  e: KeyboardEvent,
  count: number,
  disabled: boolean | undefined,
  apply: (index: number) => void,
) {
  if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
  if (isTextEntryTarget(e.target)) return;
  const index = choiceIndexFromKey(e.key, count);
  if (index == null) return;
  e.preventDefault();
  apply(index);
}

/** Single-choice radio list (multiple_choice with options). Value = full option text. */
export function RadioWidget({ q, value, onChange, fontSize, disabled }: WidgetProps) {
  const name = useId();
  const options = q.options ?? [];
  return (
    <div
      role="radiogroup"
      aria-label={`Question ${q.number}: choose one answer. Press the letter or number of an option to select it.`}
      className="exam-opts exam-choicegroup"
      style={{ fontSize }}
      tabIndex={disabled || options.length === 0 ? -1 : 0}
      onKeyDown={(e) =>
        handleChoiceKeyDown(e, options.length, disabled, (i) => {
          const o = options[i];
          if (o !== undefined) onChange(o, true);
        })
      }
    >
      {options.map((o, i) => (
        <label key={i} className={`exam-opt${value === o ? " exam-opt-on" : ""}`}>
          <input
            type="radio"
            role="radio"
            aria-checked={value === o}
            name={name}
            checked={value === o}
            onChange={() => onChange(o, true)}
            disabled={disabled}
            className="exam-radio"
          />
          <Letters index={i} />
          <span className="exam-opt-text">{o}</span>
          {value === o && <CheckMark />}
        </label>
      ))}
    </div>
  );
}

/** Multi-select checkboxes (backend scores the exact set). Value = comma-joined full option texts, in option order. */
export function CheckWidget({ q, value, onChange, fontSize, disabled }: WidgetProps) {
  const options = q.options ?? [];
  const selected = value ? value.split(",").map((v) => v.trim()).filter(Boolean) : [];
  function toggle(opt: string) {
    const next = selected.includes(opt) ? selected.filter((v) => v !== opt) : [...selected, opt];
    next.sort((a, b) => (q.options ?? []).indexOf(a) - (q.options ?? []).indexOf(b));
    onChange(next.join(","), true);
  }
  return (
    <div
      role="group"
      aria-label={`Question ${q.number}: choose one or more answers. Press the letter or number of an option to select or clear it.`}
      className="exam-opts exam-choicegroup"
      style={{ fontSize }}
      tabIndex={disabled || options.length === 0 ? -1 : 0}
      onKeyDown={(e) =>
        handleChoiceKeyDown(e, options.length, disabled, (i) => {
          const o = options[i];
          if (o !== undefined) toggle(o);
        })
      }
    >
      <p className="exam-chooseline" aria-live="polite">
        {selected.length} selected
      </p>
      {options.map((o, i) => (
        <label key={i} className={`exam-opt${selected.includes(o) ? " exam-opt-on" : ""}`}>
          <input
            type="checkbox"
            role="checkbox"
            aria-checked={selected.includes(o)}
            checked={selected.includes(o)}
            onChange={() => toggle(o)}
            disabled={disabled}
            className="exam-check"
          />
          <Letters index={i} />
          <span className="exam-opt-text">{o}</span>
          {selected.includes(o) && <CheckMark />}
        </label>
      ))}
    </div>
  );
}

function TriState({
  q,
  value,
  onChange,
  fontSize,
  disabled,
  choices,
}: WidgetProps & { choices: [string, string, string] }) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={`Question ${q.number}: choose ${choices.join(", ")}. Press 1, 2 or 3 (or A, B or C) to select.`}
      className="exam-tri exam-choicegroup"
      style={{ fontSize }}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={(e) =>
        handleChoiceKeyDown(e, choices.length, disabled, (i) => {
          const c = choices[i];
          if (c !== undefined) onChange(c, true);
        })
      }
    >
      {choices.map((c) => (
        <label key={c} className={`exam-tri-opt${value === c ? " exam-opt-on" : ""}`}>
          <input
            type="radio"
            role="radio"
            aria-checked={value === c}
            name={name}
            checked={value === c}
            onChange={() => onChange(c, true)}
            disabled={disabled}
            className="exam-radio"
          />
          <span>{c}</span>
          {value === c && <CheckMark />}
        </label>
      ))}
    </div>
  );
}

export function TfngWidget(p: WidgetProps) {
  return <TriState {...p} choices={["TRUE", "FALSE", "NOT GIVEN"]} />;
}

export function YnngWidget(p: WidgetProps) {
  return <TriState {...p} choices={["YES", "NO", "NOT GIVEN"]} />;
}

/** Matching dropdown; options taken by sibling questions are disabled. Value = full option text. */
export function MatchingWidget({
  q,
  value,
  onChange,
  fontSize,
  disabled,
  taken,
}: WidgetProps & { taken: string[] }) {
  const options = q.options ?? [];
  const selectedIndex = options.indexOf(value);
  return (
    <div className="exam-matching">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value, true)}
        disabled={disabled}
        aria-label={`Answer for question ${q.number}`}
        className="exam-select"
        style={{ fontSize }}
      >
        <option value="">— Choose —</option>
        {options.map((o, i) => (
          <option key={i} value={o} disabled={taken.includes(o) && value !== o}>
            {String.fromCharCode(65 + i)}. {o}
          </option>
        ))}
      </select>
      {selectedIndex >= 0 && (
        <p className="exam-matching-selected" aria-live="polite">
          Selected: {String.fromCharCode(65 + selectedIndex)}. {value}
        </p>
      )}
    </div>
  );
}

/** Short completion input with live word-limit hint. Value = raw typed text (never blocked at the limit). */
export function ShortWidget({ q, value, onChange, fontSize, disabled }: WidgetProps) {
  const words = countWords(value);
  const limit = q.wordLimit;
  const over = limit != null && words > limit;
  const atLimit = limit != null && words === limit && words > 0;
  return (
    <div className="exam-short">
      {limit != null && (
        <p
          className={`exam-limit${over ? " exam-limit-over" : atLimit ? " exam-limit-warn" : ""}`}
        >
          <span>
            No more than {limit} word{limit === 1 ? "" : "s"}
          </span>
          <span className="exam-wordcount" role="status" aria-live="polite">
            {words} / {limit} words
          </span>
          {over && (
            <span className="exam-limit-note">Over the limit — this answer may not be marked</span>
          )}
          {atLimit && <span className="exam-limit-note">At the limit</span>}
        </p>
      )}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        inputMode="text"
        spellCheck={false}
        placeholder="Type your answer"
        aria-label={`Answer for question ${q.number}`}
        aria-invalid={over || undefined}
        className={`exam-input${over ? " exam-input-over" : atLimit ? " exam-input-warn" : ""}`}
        style={{ fontSize }}
      />
    </div>
  );
}

/** Essay editor with live word count and minimum hint. */
export function EssayWidget({
  q,
  value,
  onChange,
  fontSize,
  disabled,
  minWords,
}: WidgetProps & { minWords: number | null }) {
  const words = countWords(value);
  const low = minWords != null && words < minWords;
  return (
    <div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        rows={10}
        placeholder="Write your answer here…"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        inputMode="text"
        aria-label={`Answer for question ${q.number}`}
        className="exam-essay"
        style={{ fontSize }}
      />
      <p className={`exam-count${low ? " exam-count-low" : ""}`} role="status" aria-live="polite">
        {words} words{q.guidance?.wordMax ? ` / guidance ${minWords}–${q.guidance.wordMax}` : minWords != null ? ` / ${minWords}+ needed` : ''}
      </p>
    </div>
  );
}

export interface SpeakingWidgetProps extends WidgetProps {
  onBlob?: (qid: string, blob: Blob) => void;
  uploadNote?: string | null;
}

/** Speaking keeps the existing recorder flow (timers + upload). */
export function SpeakingWidget({ q, value, onChange, fontSize, disabled, onBlob, uploadNote }: SpeakingWidgetProps) {
  const wq: RunnerQuestion = {
    id: q.id,
    section: "speaking",
    type: "speaking_prompt",
    prompt: q.prompt,
    options: null,
    maxScore: q.points,
  };
  return (
    <div className="exam-speaking">
      {q.guidance && q.recordingContext ? <MultilevelRecorder
        attemptId={q.recordingContext.attemptId} questionId={q.id} timed={q.recordingContext.timed} initialHasAudio={q.recordingContext.hasAudio}
        startPhase={() => post<MediaPhase>(`/mock/attempts/${q.recordingContext!.attemptId}/speaking/${q.id}/start`, {})}
        upload={(blob) => uploadMockSpeaking(q.recordingContext!.attemptId, q.id, blob)}
      /> : <SpeakingPane
        q={wq}
        num={q.number}
        fontSize={fontSize}
        onBlob={onBlob ? (blob) => onBlob(q.id, blob) : undefined}
        uploadNote={uploadNote}
      />}
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        rows={3}
        placeholder="Notes (optional — teachers grade the recording)…"
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        aria-label={`Notes for question ${q.number}`}
        className="exam-notearea"
        style={{ fontSize }}
      />
    </div>
  );
}

/** Map labelling diagram (rendered once per group by QuestionGroup). */
export function MapDiagram({ imageUrl }: { imageUrl: string | null }) {
  if (!imageUrl) return null;
  return (
    <div className="exam-mapimg">
      <BlobImage src={imageUrl} alt="Labelled diagram" className="exam-mapimg-el" />
    </div>
  );
}
