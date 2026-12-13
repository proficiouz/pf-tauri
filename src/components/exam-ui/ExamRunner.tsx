import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { getVolume, setVolume, VOLUME_EVENT } from "@/lib/volume";
import { isDefinitiveLogout, verdictOf } from "@/lib/session-store";
import BlobImage from "@/components/exam/BlobImage";
import GappedContent, { gapNumbersIn, hasGappedDocument, resolveGaps } from "@/components/exam/GappedContent";
import BottomNav from "./BottomNav";
import ListeningEngine from "./ListeningEngine";
import { MultilevelListening, type MediaPhase } from '@/components/exam/multilevel-media';
import { post } from '@/lib/api';
import { flushBeforeSubmission } from '@/lib/exam-submission';
import { getConfirmBeforeSubmit } from '@/lib/exam-prefs';
import { fetchAuthenticatedMedia } from '@/lib/media';
import PassagePane, { type PassageMarks } from "./PassagePane";
import QuestionGroup from "./QuestionGroup";
import TopBar, { type SaveState } from "./TopBar";
import { isAnswered, nextUnanswered, remainingMs, serverOffsetMs, type UIPart } from "./model";

export interface ExamRunnerProps {
  attemptId: string;
  candidateName: string | null;
  sectionTitle: string;
  skill: string;
  timed: boolean;
  serverTime: string;
  /** Server ISO deadline for this section, or null when untimed. */
  deadlineIso: string | null;
  parts: UIPart[];
  initialAnswers: Record<string, string>;
  initialAudioDone?: Record<string, boolean>;
  storageKey: string;
  showVolume: boolean;
  submitLabel: string;
  saveOne: (qid: string, value: string) => Promise<void>;
  saveMany: (items: Array<{ questionId: string; response: string }>) => Promise<void>;
  /** Performs submit AND parent navigation. */
  submit: () => Promise<void>;
  onSpeakBlob?: (qid: string, blob: Blob) => void;
  speakNote?: (qid: string) => string | null;
  persistMarks?: (partKey: string, marks: PassageMarks) => void;
  onExit: () => void;
  /** Optional back navigation (mock section picker). */
  onBack?: () => void;
}

function friendlyError(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof message === "string" && message) {
      return typeof code === "string" && code ? `${message} (${code})` : message;
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return "Request failed. Check connection.";
}

function errorCode(e: unknown): string | undefined {
  return verdictOf(e);
}

/** Persisted offline answer queue (survives reloads/crashes mid-exam). */
function queueKey(attemptId: string): string {
  return `examui.queue.${attemptId}`;
}

function loadQueue(attemptId: string): { answers: Record<string, string>; dirty: string[] } {
  try {
    const raw = localStorage.getItem(queueKey(attemptId));
    if (!raw) return { answers: {}, dirty: [] };
    const p = JSON.parse(raw) as { answers?: unknown; dirty?: unknown };
    return {
      answers:
        p.answers && typeof p.answers === "object"
          ? (p.answers as Record<string, string>)
          : {},
      dirty: Array.isArray(p.dirty) ? p.dirty.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return { answers: {}, dirty: [] };
  }
}

/**
 * Auth errors during an attempt must NEVER navigate away. Definitive session
 * verdicts surface a re-login modal over the exam (answers stay intact);
 * everything else is a banner + queued retry.
 */
export function notifyExamAuthIssue(e: unknown): boolean {
  if (!isDefinitiveLogout(errorCode(e))) return false;
  try {
    window.dispatchEvent(new CustomEvent("exam:reauth-required"));
  } catch {
    /* ignore */
  }
  return true;
}

// ---- exam-shell comfort helpers (pure; unit-tested in ExamRunner.test.tsx) ----

export interface SectionSegment {
  /** Global question index of the segment's first question. */
  start: number;
  /** Global question index one past the segment's last question. */
  end: number;
  label: string;
}

/** Legacy parts key questions by `${skill}::${audioKey}`; mock parts do not. */
function partSkillKey(part: UIPart): string | null {
  const sep = part.key.indexOf("::");
  return sep > 0 ? part.key.slice(0, sep) : null;
}

/**
 * Skill runs across parts. A new segment starts at a part where per-section
 * numbering resets (q.number drops back, e.g. 40 -> 1 in legacy combined
 * tests) or where the legacy skill key changes — whichever fires first, so
 * this stays correct under both global and per-section numbering.
 */
export function sectionSegments(parts: UIPart[]): SectionSegment[] {
  const segments: SectionSegment[] = [];
  let acc = 0;
  parts.forEach((part, pi) => {
    const start = acc;
    const end = acc + part.questions.length;
    acc = end;
    if (pi === 0) {
      segments.push({ start, end, label: part.label });
      return;
    }
    const prev = parts[pi - 1];
    const prevSkill = partSkillKey(prev);
    const skill = partSkillKey(part);
    const firstNum = part.questions[0]?.number;
    const prevLastNum = prev.questions[prev.questions.length - 1]?.number;
    const reset = firstNum != null && prevLastNum != null && firstNum <= prevLastNum;
    const skillChanged = prevSkill != null && skill != null && prevSkill !== skill;
    if (reset || skillChanged) segments.push({ start, end, label: part.label });
    else if (segments.length > 0) segments[segments.length - 1].end = end;
    else segments.push({ start, end, label: part.label });
  });
  return segments;
}

/**
 * BottomNav section breaks, keyed by GLOBAL question index (the same index
 * space as displayNumbers/answered/flagged): insert a break before the first
 * question of each new section.
 */
export function computeSectionBreaks(parts: UIPart[]): Array<{ index: number; label: string }> {
  return sectionSegments(parts)
    .slice(1)
    .map((s) => ({ index: s.start, label: s.label }));
}

/** Global index of a part's first question. */
export function partQuestionsStart(parts: UIPart[], partIndex: number): number {
  let acc = 0;
  for (let i = 0; i < Math.min(Math.max(0, partIndex), parts.length); i++) acc += parts[i].questions.length;
  return acc;
}

/** Answered/total within the section containing the given part. */
export function currentSectionProgress(
  parts: UIPart[],
  partIdx: number,
  answers: Record<string, string>,
  audioDone: Record<string, boolean>,
): { answered: number; total: number; start: number; end: number; label: string } {
  const segments = sectionSegments(parts);
  const startOfPart = partQuestionsStart(parts, partIdx);
  const seg =
    segments.find((s) => startOfPart >= s.start && startOfPart < s.end) ??
    segments[0] ?? { start: 0, end: 0, label: "" };
  const all = parts.flatMap((x) => x.questions);
  let answered = 0;
  for (let i = seg.start; i < Math.min(seg.end, all.length); i++) {
    const q = all[i];
    if (isAnswered(answers[q.id], audioDone[q.id] ?? false)) answered++;
  }
  return { answered, total: Math.max(0, seg.end - seg.start), start: seg.start, end: seg.end, label: seg.label };
}

export interface SubmitReviewPart {
  partIndex: number;
  label: string;
  title: string | null;
  total: number;
  answered: number;
  unansweredCount: number;
  /** Per-section display numbers (q.number), with their global jump index. */
  unanswered: Array<{ globalIndex: number; number: number }>;
}

export interface SubmitReview {
  parts: SubmitReviewPart[];
  flagged: Array<{ globalIndex: number; number: number; partLabel: string }>;
  total: number;
  answeredCount: number;
  unansweredCount: number;
  flaggedCount: number;
}

/** Per-part unanswered/flagged inventory for the submit-confirmation modal. */
export function buildSubmitReview(
  parts: UIPart[],
  answers: Record<string, string>,
  audioDone: Record<string, boolean>,
  flags: Record<string, boolean>,
): SubmitReview {
  let gi = 0;
  const reviewed: SubmitReviewPart[] = [];
  const flagged: SubmitReview["flagged"] = [];
  let answeredCount = 0;
  let unansweredCount = 0;
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    const unanswered: SubmitReviewPart["unanswered"] = [];
    let answered = 0;
    for (const q of part.questions) {
      const globalIndex = gi++;
      if (isAnswered(answers[q.id], audioDone[q.id] ?? false)) answered++;
      else unanswered.push({ globalIndex, number: q.number });
      if (flags[q.id]) flagged.push({ globalIndex, number: q.number, partLabel: part.label });
    }
    answeredCount += answered;
    unansweredCount += unanswered.length;
    reviewed.push({
      partIndex: pi,
      label: part.label,
      title: part.title,
      total: part.questions.length,
      answered,
      unansweredCount: unanswered.length,
      unanswered,
    });
  }
  return {
    parts: reviewed,
    flagged,
    total: gi,
    answeredCount,
    unansweredCount,
    flaggedCount: flagged.length,
  };
}

export type ExamShortcut = "prev" | "next" | "flag";

export interface ShortcutEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

/** True when typing targets (inputs, textareas, selects, contentEditable). */
export function isEditableShortcutTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown; closest?: unknown };
  if (t.isContentEditable === true) return true;
  const tag = typeof t.tagName === "string" ? t.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (typeof t.closest === "function") {
    try {
      if ((t.closest as (s: string) => unknown).call(t, "input, textarea, select, [contenteditable]")) return true;
    } catch {
      /* fall through */
    }
  }
  return false;
}

/**
 * Keyboard-shortcut decision. Safe subset only: Alt/Ctrl+arrows navigate,
 * plain "f" flags. Everything is ignored while a modal is open or focus is
 * in an editable field, so widget typing/number-keys (subagent 5) never clash.
 */
export function examShortcutAction(e: ShortcutEventLike, opts: { modalOpen: boolean }): ExamShortcut | null {
  if (opts.modalOpen) return null;
  if (e.metaKey) return null;
  if (isEditableShortcutTarget(e.target)) return null;
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.altKey || e.ctrlKey)) {
    return e.key === "ArrowLeft" ? "prev" : "next";
  }
  if (e.key.length === 1 && e.key.toLowerCase() === "f" && !e.ctrlKey && !e.altKey && !e.repeat) {
    return "flag";
  }
  return null;
}

/** Light focus trap for the submit modal: Tab cycles within the dialog. */
export function trapModalTabKey(e: ReactKeyboardEvent<HTMLElement>): void {
  if (e.key !== "Tab") return;
  const nodes = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (nodes.length === 0) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = e.currentTarget.ownerDocument?.activeElement ?? null;
  if (e.shiftKey && (active === first || !e.currentTarget.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

export function scrollBehaviorForReducedMotion(reduced: boolean): ScrollBehavior {
  return reduced ? "auto" : "smooth";
}

function preferredScrollBehavior(): ScrollBehavior {
  try {
    return scrollBehaviorForReducedMotion(
      typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
    );
  } catch {
    return "auto";
  }
}

export function formatSkillLabel(skill: string): string {
  const s = skill.trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

/**
 * Unified IELTS exam runner (mock + legacy flows). Split-pane reading with
 * a draggable divider, question tabs + jump buttons, server-time deadlines,
 * offline-tolerant autosave, and a light-by-default theme.
 */
export default function ExamRunner(p: ExamRunnerProps) {
  const versioned = p.parts.some((part) => part.questions.some((q) => q.guidance));
  const writableIds = new Set(p.parts.flatMap((part) => part.questions.map((q) => q.id)));
  const [partIdx, setPartIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    // Merge the persisted offline queue: only ids that were still unsaved
    // (dirty) overlay the server snapshot — saved answers are authoritative.
    try {
      const q = loadQueue(p.attemptId);
      const dirtySet = new Set(q.dirty);
      const merged = { ...p.initialAnswers };
      for (const [qid, v] of Object.entries(q.answers)) {
        if (dirtySet.has(qid) && typeof v === "string" && (!versioned || writableIds.has(qid))) merged[qid] = v;
      }
      return merged;
    } catch {
      return p.initialAnswers;
    }
  });
  const [audioDone, setAudioDone] = useState<Record<string, boolean>>(() => p.initialAudioDone ?? {});
  useEffect(() => {
    const saved = (event: Event) => { const detail=(event as CustomEvent<{attemptId:string;questionId:string}>).detail; if(detail?.attemptId===p.attemptId) setAudioDone((previous)=>({...previous,[detail.questionId]:true})); };
    window.addEventListener('multilevel:recording-uploaded',saved); return()=>window.removeEventListener('multilevel:recording-uploaded',saved);
  },[p.attemptId]);
  const [flags, setFlags] = useState<Record<string, boolean>>(() => ({}));
  const [currentQ, setCurrentQ] = useState(0);
  const [fontSize, setFontSize] = useState(17);
  const [dark, setDark] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [volume, setVolumeState] = useState(() => getVolume());
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeUp, setTimeUp] = useState(false);
  const [leftWidth, setLeftWidth] = useState(50);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [scrollTick, setScrollTick] = useState(0);

  const dirty = useRef<Set<string>>(
    new Set(
      (() => {
        try {
          return loadQueue(p.attemptId).dirty.filter((id) => !versioned || writableIds.has(id));
        } catch {
          return [];
        }
      })(),
    ),
  );
  const answersRef = useRef(answers);
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  const persistTimer = useRef<number | null>(null);

  // Multilevel writes synchronously so a section remount or immediate reload
  // cannot cancel the last keystroke's persistence timer.
  function persistQueue() {
    if (persistTimer.current) window.clearTimeout(persistTimer.current);
    const write = () => {
      try {
        if (dirty.current.size === 0) localStorage.removeItem(queueKey(p.attemptId));
        else {
          const snap: Record<string, string> = {};
          for (const id of dirty.current) snap[id] = answersRef.current[id] ?? "";
          localStorage.setItem(queueKey(p.attemptId), JSON.stringify({ answers: snap, dirty: [...dirty.current] }));
        }
      } catch {
        /* private mode — memory only */
      }
    };
    if (versioned) write();
    else persistTimer.current = window.setTimeout(write, 500);
  }

  useEffect(
    () => () => {
      if (persistTimer.current) window.clearTimeout(persistTimer.current);
      if (flushTimer.current) window.clearTimeout(flushTimer.current);
    },
    [],
  );
  const flushTimer = useRef<number | null>(null);

  // Debounced autosave: flush ~800ms after the last keystroke (batched via
  // /answers), on top of the 15s interval + part-change + submit flushes.
  function scheduleFlush() {
    if (flushTimer.current) window.clearTimeout(flushTimer.current);
    flushTimer.current = window.setTimeout(() => {
      void flush().catch(() => undefined);
    }, 800);
  }
  const submittingRef = useRef(false);
  const submittedRef = useRef(false);
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const singleScrollRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<{ partIdx: number; globalIndex: number | null; position: "top" | "question" } | null>(null);
  const confirmReturnFocusRef = useRef<Element | null>(null);

  // Clock skew measured once from the server timestamp in the start payload.
  const offsetMs = useMemo(() => serverOffsetMs(p.serverTime), [p.serverTime]);
  const [remaining, setRemaining] = useState<number | null>(() =>
    remainingMs(p.deadlineIso, offsetMs),
  );

  const allQuestions = useMemo(() => p.parts.flatMap((part) => part.questions), [p.parts]);
  const total = allQuestions.length;
  const answeredArr = useMemo(
    () => allQuestions.map((q) => isAnswered(answers[q.id], audioDone[q.id] ?? false)),
    [allQuestions, answers, audioDone],
  );
  const flaggedArr = useMemo(() => allQuestions.map((q) => flags[q.id] ?? false), [allQuestions, flags]);
  const uploadNotes = useMemo(() => {
    const out: Record<string, string> = {};
    if (!p.speakNote) return out;
    for (const q of allQuestions) {
      const note = p.speakNote(q.id);
      if (note) out[q.id] = note;
    }
    return out;
  }, [allQuestions, p]);

  const part = p.parts[partIdx] ?? null;
  const split = !!part?.passageText;
  const sectionBreaks = useMemo(() => computeSectionBreaks(p.parts), [p.parts]);
  const displayNumbers = useMemo(() => allQuestions.map((q) => q.number), [allQuestions]);
  const sectionProgress = useMemo(
    () => currentSectionProgress(p.parts, partIdx, answers, audioDone),
    [p.parts, partIdx, answers, audioDone],
  );
  const submitReview = useMemo(
    () => buildSubmitReview(p.parts, answers, audioDone, flags),
    [p.parts, answers, audioDone, flags],
  );

  // ---- autosave (debounced per answer, bulk flush, offline queue) ----
  const saveInFlight = useRef<Promise<void> | null>(null);
  const flush = useCallback(async function flushQueue(): Promise<void> {
    if (saveInFlight.current) { await saveInFlight.current; return flushQueue(); }
    const ids = [...dirty.current];
    if (ids.length === 0) return;
    setSaveState("saving");
    const payload = ids.map((id) => ({ questionId: id, response: answersRef.current[id] ?? "" }));
    const operation = (async () => {
    try {
      if (payload.length === 1) await p.saveOne(payload[0].questionId, payload[0].response);
      else await p.saveMany(payload);
      for (const item of payload) if (answersRef.current[item.questionId] === item.response) dirty.current.delete(item.questionId);
      persistQueue();
      if (dirty.current.size === 0) {
        try {
          localStorage.removeItem(queueKey(p.attemptId));
        } catch {
          /* ignore */
        }
        setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "saved");
      }
    } catch (e) {
      for (const id of ids) dirty.current.add(id);
      persistQueue();
      setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "saving");
      notifyExamAuthIssue(e);
      throw e;
    }
    })();
    saveInFlight.current = operation;
    try { await operation; } finally { saveInFlight.current = null; }
  }, [p]);

  function setAnswer(qid: string, value: string, immediate = false) {
    answersRef.current = { ...answersRef.current, [qid]: value };
    dirty.current.add(qid);
    persistQueue();
    setAnswers((a) => (a[qid] === value ? a : { ...a, [qid]: value }));
    if (allQuestions.some((q) => q.guidance)) { setSaveState('saving'); scheduleFlush(); return; }
    if (immediate) {
      setSaveState("saving");
      void p
        .saveOne(qid, value)
        .then(() => {
          if (answersRef.current[qid] === value) dirty.current.delete(qid);
          persistQueue();
          if (dirty.current.size === 0) setSaveState("saved");
        })
        .catch((e: unknown) => {
          dirty.current.add(qid);
          persistQueue();
          setSaveState("offline");
          if (!notifyExamAuthIssue(e)) setError(friendlyError(e));
        });
    } else {
      dirty.current.add(qid);
      setSaveState("saving");
      persistQueue();
      scheduleFlush();
    }
  }

  // Retry the offline queue when connectivity returns + periodic flush.
  useEffect(() => {
    const retry = () => {
      if (dirty.current.size > 0) {
        setSaveState("saving");
        void flush().catch(() => setSaveState("offline"));
      } else {
        setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "saved");
      }
    };
    const id = window.setInterval(retry, 15000);
    window.addEventListener("online", retry);
    window.addEventListener("offline", retry);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", retry);
      window.removeEventListener("offline", retry);
    };
  }, [flush]);

  // ---- countdown (server-corrected) + auto-submit ----
  // performSubmit is the actual flush+submit. Manual entries are gated by
  // requestSubmit (confirm modal, or the student's no-confirm preference);
  // the deadline path calls performSubmit(true) directly, bypassing the modal.
  const performSubmit = useCallback(
    async (auto: boolean) => {
      if (submittingRef.current || submittedRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      setError(null);
      try {
        await flushBeforeSubmission(flush, { versioned, auto }, (e) => setError(friendlyError(e)));
        submittedRef.current = true;
        await p.submit();
      } catch (e) {
        submittedRef.current = false;
        submittingRef.current = false;
        setSubmitting(false);
        if (!notifyExamAuthIssue(e)) setError(friendlyError(e));
        else setError("Session expired — sign in again to finish submitting. Your answers are queued.");
      }
    },
    [flush, p, versioned],
  );

  // Manual submit: respect the student's confirm preference (default: ask,
  // now via the review modal instead of window.confirm).
  function requestSubmit() {
    if (submittingRef.current || submittedRef.current) return;
    if (getConfirmBeforeSubmit()) {
      confirmReturnFocusRef.current = typeof document !== "undefined" ? document.activeElement : null;
      setConfirmOpen(true);
      return;
    }
    void performSubmit(false);
  }

  function confirmSubmitAnyway() {
    setConfirmOpen(false);
    void performSubmit(false);
  }

  function jumpFromSubmitReview(globalIndex: number) {
    setConfirmOpen(false);
    jumpQ(globalIndex);
  }

  useEffect(() => {
    if (p.deadlineIso == null) return;
    let nextRetry = 0;
    setRemaining(remainingMs(p.deadlineIso, offsetMs));
    const id = window.setInterval(() => {
      const r = remainingMs(p.deadlineIso, offsetMs);
      setRemaining(r);
      if (r != null && r <= 0) {
        if (!versioned) window.clearInterval(id);
        if (Date.now() < nextRetry) return;
        nextRetry = Date.now() + 10000;
        setTimeUp(true);
        setConfirmOpen(false);
        void performSubmit(true);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [p.deadlineIso, offsetMs, performSubmit, versioned]);

  // ---- navigation ----
  function queueScroll(targetPart: number, globalIndex: number | null, position: "top" | "question") {
    pendingScrollRef.current = { partIdx: targetPart, globalIndex, position };
    setScrollTick((t) => t + 1);
  }

  function gotoPart(i: number, qGlobal?: number) {
    const clamped = Math.min(Math.max(0, i), p.parts.length - 1);
    const start = partQuestionsStart(p.parts, clamped);
    const target = qGlobal ?? start;
    queueScroll(clamped, qGlobal ?? null, qGlobal != null ? "question" : "top");
    setPartIdx(clamped);
    setCurrentQ(total > 0 ? Math.min(Math.max(0, target), total - 1) : 0);
  }

  function jumpQ(globalIndex: number) {
    let acc = 0;
    for (let i = 0; i < p.parts.length; i++) {
      const len = p.parts[i].questions.length;
      if (globalIndex < acc + len) {
        gotoPart(i, globalIndex);
        return;
      }
      acc += len;
    }
  }

  function stepPart(dir: -1 | 1) {
    const next = Math.min(p.parts.length - 1, Math.max(0, partIdx + dir));
    if (next === partIdx) return;
    void flush().catch((e: unknown) => setError(friendlyError(e)));
    queueScroll(next, null, "top");
    setPartIdx(next);
    // Focus the first question of the new part.
    const start = partQuestionsStart(p.parts, next);
    setCurrentQ(total > 0 ? Math.min(start, total - 1) : 0);
  }

  function toggleFlagById(qid: string) {
    setFlags((f) => ({ ...f, [qid]: !f[qid] }));
  }

  function openHelp() {
    setShortcutsOpen(false);
    setHelpOpen(true);
  }

  // ---- scroll comfort: part switches land at the top; jumps land on the
  // question. Consumed after render so cross-part targets exist in the DOM.
  useEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending || pending.partIdx !== partIdx) return;
    pendingScrollRef.current = null;
    const behavior = preferredScrollBehavior();
    if (pending.position === "top") {
      for (const el of [leftScrollRef.current, rightScrollRef.current, singleScrollRef.current]) {
        el?.scrollTo({ top: 0, behavior });
      }
      window.scrollTo({ top: 0, behavior });
    } else if (pending.globalIndex != null) {
      const q = allQuestions[pending.globalIndex];
      if (q) document.getElementById(`q-${q.id}`)?.scrollIntoView({ behavior, block: "nearest" });
    }
  }, [partIdx, currentQ, scrollTick, allQuestions]);

  // ---- keyboard shortcuts (safe subset; see examShortcutAction guards) ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmOpen) {
          setConfirmOpen(false);
          return;
        }
        if (helpOpen) {
          setHelpOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
      }
      const action = examShortcutAction(e, { modalOpen: confirmOpen || helpOpen });
      if (!action) return;
      e.preventDefault();
      if (action === "flag") {
        const q = allQuestions[currentQ];
        if (q) toggleFlagById(q.id);
        return;
      }
      const target = action === "prev" ? currentQ - 1 : currentQ + 1;
      if (target >= 0 && target < total) jumpQ(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // toggleFlagById/jumpQ are render-scope but use only refs/setters/latest
    // render values captured via the deps below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmOpen, helpOpen, shortcutsOpen, currentQ, total, allQuestions]);

  // Return focus to the submit button when the confirm modal closes
  // (the invoking element was captured in requestSubmit, before autofocus).
  useEffect(() => {
    if (confirmOpen) return;
    const el = confirmReturnFocusRef.current;
    confirmReturnFocusRef.current = null;
    if (el instanceof HTMLElement) el.focus();
  }, [confirmOpen]);

  // ---- volume mirror (TopBar slider <-> engine) ----
  useEffect(() => {
    const onVol = (e: Event) => setVolumeState((e as CustomEvent<number>).detail);
    window.addEventListener(VOLUME_EVENT, onVol);
    return () => window.removeEventListener(VOLUME_EVENT, onVol);
  }, []);

  // ---- draggable divider ----
  useEffect(() => {
    const bar = dividerRef.current;
    if (!bar) return;
    let dragging = false;
    const pct = (clientX: number) => {
      const box = bar.parentElement?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      setLeftWidth(Math.min(70, Math.max(30, Math.round(((clientX - box.left) / box.width) * 100))));
    };
    const move = (e: MouseEvent) => dragging && pct(e.clientX);
    const touch = (e: TouchEvent) => {
      if (dragging && e.touches[0]) pct(e.touches[0].clientX);
    };
    const down = (e: MouseEvent) => {
      e.preventDefault();
      dragging = true;
    };
    const up = () => {
      dragging = false;
    };
    bar.addEventListener("mousedown", down);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("touchmove", touch, { passive: true });
    window.addEventListener("touchend", up);
    return () => {
      bar.removeEventListener("mousedown", down);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("touchmove", touch);
      window.removeEventListener("touchend", up);
    };
  }, [split]);

  if (!part) {
    return (
      <section className="exam-empty">
        <p>This section has no parts yet.</p>
      </section>
    );
  }

  const gapped = hasGappedDocument(part.contentHtml);
  // Hide inline(gapped) questions from the card list by ID via the shared
  // resolver — correct for per-section-global, group-local, and offset
  // authored gap numbering (number-based filtering duplicated local gaps).
  const inlineIds =
    gapped && part.contentHtml
      ? new Set(
          resolveGaps(gapNumbersIn(part.contentHtml), part.questions).flatMap((r) =>
            r.question ? [r.question.id] : [],
          ),
        )
      : new Set<string>();
  const cardQuestions = gapped ? part.questions.filter((q) => !inlineIds.has(q.id)) : part.questions;

  return (
    <div className="exam-shell" data-exam-theme={dark ? "dark" : "light"}>
      <TopBar
        back={p.onBack ? { label: "Sections", onClick: p.onBack } : null}
        candidateName={p.candidateName}
        sectionTitle={p.sectionTitle}
        partLabel={part.label}
        remainingMs={remaining}
        timeUp={timeUp}
        volumeVisible={p.showVolume}
        volume={volume}
        onVolume={(v) => setVolume(v)}
        fontSize={fontSize}
        onFontSize={(px) => setFontSize(Math.min(20, Math.max(14, px)))}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        saveState={saveState}
        sectionAnswered={sectionProgress.answered}
        sectionTotal={sectionProgress.total}
        shortcutsOpen={shortcutsOpen}
        onToggleShortcuts={() => setShortcutsOpen((v) => !v)}
        onHelp={openHelp}
        onExit={p.onExit}
      />

      {timeUp && (
        <p className="exam-timeup" role="alert">
          Time is up — submitting now. Your saved answers are safe.
        </p>
      )}

      <main className="exam-body">
        {split ? (
          <div className="exam-split" style={{ gridTemplateColumns: `${leftWidth}% 8px ${100 - leftWidth}%` }}>
            <div className="exam-pane exam-pane-left">
              <div className="exam-pane-head">
                <span>{part.title ?? part.label}</span>
                <button type="button" onClick={() => setNoteOpen((v) => !v)} aria-pressed={noteOpen} className="exam-btn-ghost exam-btn-xs">
                  {noteOpen ? "Hide notes" : "Notes"}
                </button>
              </div>
              <div className="exam-pane-scroll" ref={leftScrollRef}>
                {part.passageText && (
                  <PassagePane
                    partKey={part.key}
                    passageText={part.passageText}
                    fontSize={fontSize}
                    storageKey={p.storageKey}
                    onPersist={p.persistMarks}
                    noteOpen={noteOpen}
                    onToggleNote={() => setNoteOpen((v) => !v)}
                  />
                )}
              </div>
            </div>
            <div
              ref={dividerRef}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panes"
              title="Drag to resize · double-click to reset"
              onDoubleClick={() => setLeftWidth(50)}
              className="exam-divider"
            />
            <div className="exam-pane exam-pane-right">
              <div className="exam-pane-scroll" ref={rightScrollRef}>
                <PartHeader skill={p.skill} part={part} showInstructions={gapped && cardQuestions.length === 0} />
                <PartQuestions
                  part={part}
                  gapped={gapped}
                  cardQuestions={cardQuestions}
                  answers={answers}
                  flags={flags}
                  uploadNotes={uploadNotes}
                  fontSize={fontSize}
                  onAnswer={setAnswer}
                  onToggleFlag={toggleFlagById}
                  onSpeakBlob={p.onSpeakBlob}
                  currentNumber={allQuestions[currentQ]?.number}
                  disabled={submitting}
                  showVolume={p.showVolume}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="exam-single" ref={singleScrollRef}>
            <PartHeader skill={p.skill} part={part} showInstructions={gapped && cardQuestions.length === 0} />
            <PartQuestions
              part={part}
              gapped={gapped}
              cardQuestions={cardQuestions}
              answers={answers}
              flags={flags}
              uploadNotes={uploadNotes}
              fontSize={fontSize}
              onAnswer={setAnswer}
              onToggleFlag={toggleFlagById}
              onSpeakBlob={p.onSpeakBlob}
              currentNumber={allQuestions[currentQ]?.number}
              disabled={submitting}
              showVolume={p.showVolume}
            />
          </div>
        )}
      </main>

      {error && (
        <p role="alert" className="exam-error">
          {error}
        </p>
      )}

      <BottomNav
        parts={p.parts.map((x) => ({
          label: x.label,
          answered: x.questions.filter((q) => isAnswered(answers[q.id], audioDone[q.id] ?? false)).length,
          total: x.questions.length,
        }))}
        currentPart={partIdx}
        onPart={(i) => gotoPart(i)}
        answered={answeredArr}
        flagged={flaggedArr}
        currentQ={currentQ}
        onJumpQ={jumpQ}
        onToggleFlag={(gi) => {
          const q = allQuestions[gi];
          if (q) toggleFlagById(q.id);
        }}
        onPrev={() => stepPart(-1)}
        onNext={() => {
          const nxt = nextUnanswered(total, currentQ, answeredArr);
          if (nxt != null) jumpQ(nxt);
          else stepPart(1);
        }}
        canPrev={partIdx > 0}
        isLastPart={partIdx >= p.parts.length - 1}
        submitting={submitting}
        submitLabel={p.submitLabel}
        onSubmit={requestSubmit}
        displayNumbers={displayNumbers}
        sectionBreaks={sectionBreaks}
      />

      {helpOpen && (
        <div className="exam-help" role="dialog" aria-modal="true" aria-label="Exam help" onClick={() => setHelpOpen(false)}>
          <div className="exam-help-card" onClick={(e) => e.stopPropagation()}>
            <h2>How this exam works</h2>
            <ul>
              <li>Use the number buttons below to jump between questions.</li>
              <li>Flag questions to review them before submitting.</li>
              <li>Answers save automatically — watch the Saved indicator.</li>
              <li>Listening audio in timed sections plays once only.</li>
              <li>
                Keyboard: <kbd>Alt</kbd>/<kbd>Ctrl</kbd> + <kbd>←</kbd>/<kbd>→</kbd> move between
                questions; <kbd>f</kbd> flags the current question.
              </li>
            </ul>
            <button type="button" onClick={() => setHelpOpen(false)} className="exam-btn-primary">
              Close
            </button>
          </div>
        </div>
      )}

      {confirmOpen && (
        <SubmitConfirmModal
          review={submitReview}
          submitting={submitting}
          onKeepWorking={() => setConfirmOpen(false)}
          onSubmitAnyway={confirmSubmitAnyway}
          onJump={jumpFromSubmitReview}
        />
      )}
    </div>
  );
}

/**
 * Sticky part header (ExamRunner layout only): skill · part label and the
 * per-section question range. Instructions render once, in full, under
 * QuestionGroup's heading; shown here only for gapped parts with no card
 * questions (where QuestionGroup renders nothing).
 */
export function PartHeader(props: { skill: string; part: UIPart; showInstructions?: boolean }) {
  const { part } = props;
  const qs = part.questions;
  const skill = formatSkillLabel(props.skill);
  const title = part.title?.trim();
  const first = qs[0]?.number;
  const last = qs[qs.length - 1]?.number;
  return (
    <div className="exam-part-header">
      <div className="exam-part-headline">
        {skill && <span className="exam-part-skill">{skill}</span>}
        {skill && <span aria-hidden="true" className="exam-part-sep">·</span>}
        <h2 className="exam-part-title">{part.label}</h2>
        {title && title !== part.label && <span className="exam-part-subtitle">{title}</span>}
      </div>
      {first != null && (
        <p className="exam-part-range">
          Questions {first}
          {last != null && last !== first ? `–${last}` : ""} · {qs.length} question{qs.length === 1 ? "" : "s"}
        </p>
      )}
      {props.showInstructions && part.instructions && (
        <p className="exam-part-instructions">{part.instructions}</p>
      )}
    </div>
  );
}

/** Unanswered + flagged inventory shown in the submit-confirmation modal. */
export function SubmitReviewList(props: { review: SubmitReview; onJump: (globalIndex: number) => void }) {
  const { review, onJump } = props;
  return (
    <>
      {review.parts.map((part) => (
        <section key={part.partIndex} className="exam-submit-section" aria-label={`${part.label}: unanswered questions`}>
          <h3 className="exam-submit-part-title">
            <span>
              {part.label}
              {part.title ? ` · ${part.title}` : ""}
            </span>
            <span className="exam-submit-part-count tabular-nums">
              {part.answered}/{part.total} answered
            </span>
          </h3>
          {part.unanswered.length > 0 ? (
            <div className="exam-submit-nums">
              {part.unanswered.map((u) => (
                <button
                  key={u.globalIndex}
                  type="button"
                  className="exam-submit-jump"
                  aria-label={`Go to question ${u.number} in ${part.label} (unanswered)`}
                  title={`Question ${u.number} — unanswered`}
                  onClick={() => onJump(u.globalIndex)}
                >
                  {u.number}
                </button>
              ))}
            </div>
          ) : (
            <p className="exam-submit-alldone">All questions answered</p>
          )}
        </section>
      ))}
      {review.flagged.length > 0 && (
        <section className="exam-submit-section" aria-label="Flagged for review">
          <h3 className="exam-submit-part-title">
            <span>Flagged for review</span>
            <span className="exam-submit-part-count tabular-nums">{review.flaggedCount}</span>
          </h3>
          <div className="exam-submit-nums">
            {review.flagged.map((f) => (
              <button
                key={f.globalIndex}
                type="button"
                className="exam-submit-jump exam-submit-jump-flagged"
                aria-label={`Go to question ${f.number} in ${f.partLabel} (flagged for review)`}
                title={`Question ${f.number} — flagged for review`}
                onClick={() => onJump(f.globalIndex)}
              >
                {f.number}
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/**
 * Submit confirmation (replaces window.confirm for manual submits; the
 * deadline auto-submit never opens it). Initial focus lands on
 * "Keep working", Tab is trapped, Escape closes (global handler in
 * ExamRunner), and clicking a review number jumps there.
 */
export function SubmitConfirmModal(props: {
  review: SubmitReview;
  submitting: boolean;
  onKeepWorking: () => void;
  onSubmitAnyway: () => void;
  onJump: (globalIndex: number) => void;
}) {
  const r = props.review;
  return (
    <div className="exam-submit-backdrop" onClick={props.onKeepWorking}>
      <div
        className="exam-submit-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="exam-submit-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapModalTabKey}
      >
        <h2 id="exam-submit-title" className="exam-submit-title">Submit this section?</h2>
        <p className="exam-submit-summary">
          You answered {r.answeredCount} of {r.total} questions.
          {r.unansweredCount > 0
            ? ` ${r.unansweredCount} unanswered — click a number to jump to it.`
            : " All questions answered."}
          {r.flaggedCount > 0 ? ` ${r.flaggedCount} flagged for review.` : ""} You won't be able to
          change answers afterwards.
        </p>
        <SubmitReviewList review={r} onJump={props.onJump} />
        <div className="exam-submit-actions">
          <button type="button" autoFocus className="exam-btn-ghost" onClick={props.onKeepWorking}>
            Keep working
          </button>
          <button
            type="button"
            className="exam-btn-primary"
            disabled={props.submitting}
            onClick={props.onSubmitAnyway}
          >
            {props.submitting ? "Submitting…" : "Submit anyway"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Per-part material + questions (split right pane or single column). */
export function PartQuestions(props: {
  part: UIPart;
  gapped: boolean;
  cardQuestions: UIPart["questions"];
  answers: Record<string, string>;
  flags: Record<string, boolean>;
  uploadNotes: Record<string, string>;
  fontSize: number;
  onAnswer: (qid: string, value: string, immediate?: boolean) => void;
  onToggleFlag: (qid: string) => void;
  onSpeakBlob?: (qid: string, blob: Blob) => void;
  /** Per-section number of the runner's current question (emphasis/scroll). */
  currentNumber?: number;
  /** Disable all answer inputs (while submitting). */
  disabled?: boolean;
  showVolume?: boolean;
}) {
  const { part } = props;
  const onAnswer = props.onAnswer;
  const limitById = new Map(part.questions.map((q) => [q.id, q.wordLimit]));
  return (
    <div>
      {part.audioUrl && (
        part.multilevelAudio ? <MultilevelListening
          key={`${part.multilevelAudio.attemptId}:${part.multilevelAudio.groupId}`}
          prepare={() => post<MediaPhase>(`/mock/attempts/${part.multilevelAudio!.attemptId}/listening/${part.multilevelAudio!.groupId}/prepare`, {})}
          play={() => post<MediaPhase>(`/mock/attempts/${part.multilevelAudio!.attemptId}/listening/${part.multilevelAudio!.groupId}/play`, {})}
          load={() => fetchAuthenticatedMedia(part.audioUrl!)}
        /> : <ListeningEngine
          src={part.audioUrl}
          title={part.title ?? part.label}
          strict={part.strictAudio}
          label={part.label}
          skillLabel="Listening"
          questionNumbers={part.questions.map((q) => q.number)}
          showVolume={props.showVolume ?? true}
        />
      )}
      {part.imageUrl && !part.questions.some((q) => q.kind === "map_label") && (
        <BlobImage src={part.imageUrl} alt="" className="exam-figure" />
      )}
      {props.gapped && part.contentHtml && (
        <div className="exam-gapped-card">
          <GappedContent
            contentHtml={part.contentHtml}
            questions={part.questions}
            renderGap={({ number, question }) =>
              question ? (
                <span className="exam-gap">
                  <span className="exam-gapnum">{number}</span>
                  <GapInput
                    qid={question.id}
                    number={number}
                    value={props.answers[question.id] ?? ""}
                    wordLimit={limitById.get(question.id) ?? null}
                    fontSize={props.fontSize}
                    disabled={props.disabled}
                    onChange={(v) => onAnswer(question.id, v)}
                  />
                </span>
              ) : (
                <span className="exam-gap-orphan" role="alert">
                  Q{number}
                </span>
              )
            }
          />
        </div>
      )}
      <QuestionGroup
        part={part}
        only={props.gapped ? props.cardQuestions : undefined}
        answers={props.answers}
        flags={props.flags}
        uploadNotes={props.uploadNotes}
        fontSize={props.fontSize}
        onAnswer={onAnswer}
        onToggleFlag={props.onToggleFlag}
        onSpeakBlob={props.onSpeakBlob}
        currentNumber={props.currentNumber}
        disabled={props.disabled}
      />
    </div>
  );
}

/** Inline gap input with word-limit hint. */
function GapInput(props: {
  qid: string;
  number: number;
  value: string;
  wordLimit: number | null;
  fontSize: number;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  const words = props.value.trim() ? props.value.trim().split(/\s+/).filter(Boolean).length : 0;
  const over = props.wordLimit != null && words > props.wordLimit;
  const atLimit = props.wordLimit != null && words === props.wordLimit;
  return (
    <input
      id={`q-${props.qid}`}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.value)}
      aria-label={`Answer for question ${props.number}${props.wordLimit != null ? ` (${words} of ${props.wordLimit} words)` : ""}`}
      autoComplete="off"
      spellCheck={false}
      aria-invalid={over || undefined}
      title={
        props.wordLimit != null
          ? over
            ? `Over the limit — ${words} of ${props.wordLimit} words; this answer may not be marked`
            : `No more than ${props.wordLimit} words (${words} used)`
          : undefined
      }
      className={`exam-gapinput${over ? " exam-input-over" : atLimit ? " exam-limit-warn" : ""}`}
      style={{ fontSize: 14 }}
    />
  );
}
