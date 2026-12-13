import { useEffect, useRef } from "react";
import { widgetFor } from "./model";
import type { UIKind, UIQuestion, UIPart } from "./model";
import {
  CheckWidget,
  EssayWidget,
  MapDiagram,
  MatchingWidget,
  RadioWidget,
  ShortWidget,
  SpeakingWidget,
  TfngWidget,
  YnngWidget,
} from "./widgets";

export interface QuestionGroupProps {
  part: UIPart;
  answers: Record<string, string>;
  flags: Record<string, boolean>;
  uploadNotes?: Record<string, string>;
  fontSize: number;
  onAnswer: (qid: string, value: string, immediate?: boolean) => void;
  onToggleFlag: (qid: string) => void;
  onSpeakBlob?: (qid: string, blob: Blob) => void;
  /** Render only these questions (gapped docs render the rest inline). */
  only?: UIQuestion[];
  /**
   * Per-section number of the current question (navigation state owned by
   * ExamRunner, wired in integration). When supplied, that card is
   * emphasised and scrolled into its local container when it changes.
   */
  currentNumber?: number;
  /** Disable all widgets (while submitting). */
  disabled?: boolean;
}

function essayMin(prompt: string, instructions: string | null): number {
  return /task\s*2/i.test(`${prompt} ${instructions ?? ""}`) ? 250 : 150;
}

/** IELTS task-type sublabels, shown only when the whole group shares one kind. */
const KIND_LABELS: Record<UIKind, string> = {
  single_choice: "Multiple choice — choose the correct answer",
  multi_select: "Multiple choice — choose all that apply",
  tfng: "True / False / Not Given",
  ynng: "Yes / No / Not Given",
  matching: "Matching — choose the correct option for each item",
  matching_headings: "Matching headings — choose a heading for each paragraph",
  map_label: "Diagram labelling — choose a label for each item",
  completion: "Completion — complete each item",
  short_answer: "Short-answer questions",
  essay: "Extended writing",
  speaking: "Speaking",
};

/** Same spreadsheet-style lettering the matching dropdown uses (0→A, 26→AA). */
function optionLetter(i: number): string {
  let s = "";
  let n = i;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/**
 * Scroll a question card into view inside its nearest scrollable ancestor
 * only (the runner's pane / single-column scroller). Deliberately NOT
 * Element.scrollIntoView: that would also scroll the window and fight the
 * runner's own shell scrolling. No-op when the card is already fully visible.
 */
function scrollCardIntoContainer(el: HTMLElement) {
  try {
    let node: HTMLElement | null = el.parentElement;
    while (node) {
      const oy = window.getComputedStyle(node).overflowY;
      if ((oy === "auto" || oy === "scroll") && node.scrollHeight > node.clientHeight) break;
      node = node.parentElement;
    }
    if (!node) {
      el.scrollIntoView({ block: "nearest" });
      return;
    }
    const c = node.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top >= c.top && r.bottom <= c.bottom) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const top = node.scrollTop + (r.top - c.top) - 12;
    if (typeof node.scrollTo === "function") node.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
    else node.scrollTop = top;
  } catch {
    /* best-effort comfort scroll */
  }
}

/**
 * One IELTS question group: "Questions X–Y" header, the group instructions
 * verbatim, then one widget per question with a flag toggle.
 */
export default function QuestionGroup(p: QuestionGroupProps) {
  const list = p.only ?? p.part.questions;
  const cardRefs = useRef(new Map<string, HTMLElement | null>());
  const prevCurrentRef = useRef<number | undefined>(undefined);

  // When the runner's current question changes, bring that card into view
  // inside this group's own scroll container (skip the first render — the
  // runner handles mount/jump scrolling itself). Cards are keyed by
  // question id; matched via data-qnumber (per-section display number).
  useEffect(() => {
    const cur = p.currentNumber;
    const prev = prevCurrentRef.current;
    prevCurrentRef.current = cur;
    if (cur == null || prev === undefined || prev === cur) return;
    const el = [...cardRefs.current.values()].find((e) => e?.dataset.qnumber === String(cur));
    if (el) scrollCardIntoContainer(el);
  }, [p.currentNumber]);

  if (list.length === 0) return null;
  const first = list[0].number;
  const last = list[list.length - 1].number;
  const showMap = list.some((q) => q.kind === "map_label") && p.part.imageUrl;

  // Options already taken by sibling matching/map questions (greyed out).
  const takenBy = new Map<string, string[]>();
  for (const q of list) {
    if (q.kind === "matching" || q.kind === "matching_headings" || q.kind === "map_label") {
      takenBy.set(
        q.id,
        list
          .filter((o) => o.id !== q.id && (o.kind === q.kind || (o.kind === "map_label" && q.kind === "map_label")))
          .map((o) => p.answers[o.id] ?? "")
          .filter(Boolean),
      );
    }
  }

  // Uniform-kind sublabel + uniform word limit (group-level hints).
  const uniformKind: UIKind | null = list.every((q) => q.kind === list[0].kind) ? list[0].kind : null;
  const kindLabel = uniformKind ? KIND_LABELS[uniformKind] : null;
  const uniformLimit =
    list.every((q) => q.wordLimit != null && q.wordLimit === list[0].wordLimit) ? list[0].wordLimit : null;

  // Matching reference panel: shown ONCE at group top when every rendered
  // question is matching/matching-headings, all share the identical options
  // list (so the dropdown letters in MatchingWidget line up 1:1), and the
  // options are a real heading/feature list rather than bare paragraph
  // letters ("A", "B", … matching-information), which need no panel.
  const allHeadings = list.every((q) => q.kind === "matching_headings");
  const matchingFamily = list.every((q) => q.kind === "matching" || q.kind === "matching_headings");
  let refOptions: string[] | null = null;
  if (matchingFamily) {
    const firstOpts = list[0].options;
    if (
      firstOpts &&
      firstOpts.length > 0 &&
      list.every(
        (q) => q.options && q.options.length === firstOpts.length && q.options.every((o, idx) => o === firstOpts[idx]),
      ) &&
      firstOpts.some((o) => o.trim().length > 2)
    ) {
      refOptions = firstOpts;
    }
  }
  const usedBy = new Map<string, number>();
  if (refOptions) {
    for (const q of list) {
      const v = p.answers[q.id];
      if (v && refOptions.includes(v) && !usedBy.has(v)) usedBy.set(v, q.number);
    }
  }

  return (
    <section aria-label={`Questions ${first} to ${last}`} className="exam-group">
      <header className="exam-group-head">
        <h3 className="exam-group-title">
          Questions {first}{first !== last ? `–${last}` : ""}
        </h3>
        {kindLabel && <p className="exam-group-kind">{kindLabel}</p>}
        {p.part.instructions && <p className="exam-group-instr">{p.part.instructions}</p>}
        {uniformLimit != null && (
          <p className="exam-group-limit">
            Word limit: no more than {uniformLimit} word{uniformLimit === 1 ? "" : "s"}
          </p>
        )}
      </header>

      {refOptions && (
        <div className="exam-refpanel" aria-label={allHeadings ? "List of headings" : "Options list"}>
          <p className="exam-refpanel-title">
            {allHeadings ? "List of headings" : "Options list"}
            <span className="exam-refpanel-note"> — choose one for each question; some may not be used</span>
          </p>
          <ul className="exam-refpanel-list">
            {refOptions.map((o, i) => {
              const usedIn = usedBy.get(o);
              return (
                <li key={i} className={`exam-refpanel-item${usedIn != null ? " exam-refpanel-item-used" : ""}`}>
                  <span className="exam-refpanel-letter" aria-hidden="true">
                    {optionLetter(i)}
                  </span>
                  <span>
                    {o}
                    {usedIn != null && <span className="exam-refpanel-used"> · used in Q{usedIn}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {showMap && <MapDiagram imageUrl={p.part.imageUrl} />}

      <ol className="exam-qlist">
        {list.map((q) => {
          const flagged = p.flags[q.id] ?? false;
          const isCurrent = p.currentNumber != null && q.number === p.currentNumber;
          const widget = widgetFor(q.kind, (q.options?.length ?? 0) > 0);
          const base = { q, value: p.answers[q.id] ?? "", fontSize: p.fontSize, disabled: p.disabled };
          return (
            <li
              key={q.id}
              id={`q-${q.id}`}
              data-qnumber={q.number}
              aria-current={isCurrent ? true : undefined}
              ref={(el) => {
                if (el) cardRefs.current.set(q.id, el);
                else cardRefs.current.delete(q.id);
              }}
              className={`exam-q scroll-mt-2${isCurrent ? " exam-q-current" : ""}`}
            >
              <div className="exam-q-head">
                <span className="exam-q-meta">
                  Q{q.number} · {q.points} pt{q.points === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  disabled={p.disabled}
                  onClick={() => p.onToggleFlag(q.id)}
                  aria-pressed={flagged}
                  title={flagged ? "Unflag" : "Flag for review"}
                  className={`exam-flag${flagged ? " exam-flag-on" : ""}`}
                >
                  {flagged ? "⚑ flagged" : "⚑ flag"}
                </button>
              </div>
              <p className="exam-q-prompt" style={{ fontSize: p.fontSize }}>
                {q.prompt}
              </p>
              <div className="exam-q-widget">
                {widget === "radio" && (
                  <RadioWidget {...base} onChange={(v, im) => p.onAnswer(q.id, v, im)} />
                )}
                {widget === "checkbox" && (
                  <CheckWidget {...base} onChange={(v, im) => p.onAnswer(q.id, v, im)} />
                )}
                {widget === "tfng" && (
                  <TfngWidget {...base} onChange={(v, im) => p.onAnswer(q.id, v, im)} />
                )}
                {widget === "ynng" && (
                  <YnngWidget {...base} onChange={(v, im) => p.onAnswer(q.id, v, im)} />
                )}
                {widget === "matching" && (
                  <MatchingWidget
                    {...base}
                    taken={takenBy.get(q.id) ?? []}
                    onChange={(v, im) => p.onAnswer(q.id, v, im)}
                  />
                )}
                {widget === "map" && (
                  <MatchingWidget
                    {...base}
                    taken={takenBy.get(q.id) ?? []}
                    onChange={(v, im) => p.onAnswer(q.id, v, im)}
                  />
                )}
                {(widget === "short" || widget === "inline") && (
                  <ShortWidget {...base} onChange={(v, im) => p.onAnswer(q.id, v, im)} />
                )}
                {widget === "essay" && (
                  <EssayWidget
                    {...base}
                    minWords={q.guidance?.wordMin ?? essayMin(q.prompt, p.part.instructions)}
                    onChange={(v, im) => p.onAnswer(q.id, v, im)}
                  />
                )}
                {widget === "speaking" && (
                  <SpeakingWidget
                    {...base}
                    onBlob={p.onSpeakBlob}
                    uploadNote={p.uploadNotes?.[q.id] ?? null}
                    onChange={(v, im) => p.onAnswer(q.id, v, im)}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
