import { useEffect, useMemo, useState } from "react";
import { rawToBand } from "@/lib/exam-types";
import { getAttemptReview, type AttemptReviewItem } from "@/lib/tests";

type Filter = "all" | "right" | "wrong" | "manual";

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

/** First accepted variant: "1987|nineteen eighty seven" → "1987". */
function firstVariant(correct: string | null | undefined): string | null {
  if (!correct) return null;
  const v = correct.split("|").map((s) => s.trim()).filter(Boolean)[0];
  return v || null;
}

/** ±160-char window around the correct answer inside the passage, if found. */
function locateSnippet(passage: string, correct: string | null): { before: string; hit: string | null; after: string } {
  if (!correct) return { before: passage.slice(0, 600), hit: null, after: "" };
  const idx = passage.toLowerCase().indexOf(correct.toLowerCase());
  if (idx < 0) return { before: passage.slice(0, 600), hit: null, after: passage.length > 600 ? "…" : "" };
  const start = Math.max(0, idx - 160);
  const end = Math.min(passage.length, idx + correct.length + 160);
  return {
    before: (start > 0 ? "…" : "") + passage.slice(start, idx),
    hit: passage.slice(idx, idx + correct.length),
    after: passage.slice(idx + correct.length, end) + (end < passage.length ? "…" : ""),
  };
}

function ItemBadge({ item }: { item: AttemptReviewItem }) {
  if (item.isCorrect === true)
    return <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#34D399] text-xs font-black text-black">✓</span>;
  if (item.isCorrect === false)
    return <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-danger-bg text-xs font-black text-danger ring-1 ring-danger-border">✕</span>;
  return <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-warning-bg text-xs font-black text-warning ring-1 ring-warning-border">…</span>;
}

/**
 * Shared Locate & Explain review: band estimate + per-question right/wrong
 * with correct answer and passage location. Used by Result + History.
 */
export default function AttemptReview({ attemptId }: { attemptId: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<AttemptReviewItem[]>([]);
  const [status, setStatus] = useState<string>("");
  const [filter, setFilter] = useState<Filter>("all");
  const [section, setSection] = useState<string>("all");
  const [located, setLocated] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError(null);
    getAttemptReview(attemptId).then(
      (res) => {
        if (dead) return;
        setItems(res.questions ?? []);
        setStatus(res.status);
        setLoading(false);
      },
      (e) => {
        if (dead) return;
        setError(friendlyError(e));
        setLoading(false);
      },
    );
    return () => {
      dead = true;
    };
  }, [attemptId]);

  const sections = useMemo(() => [...new Set(items.map((q) => q.section))], [items]);

  /**
   * Per-section display numbers, keyed by questionId (never by number —
   * numbers restart per paper). The backend `order` is across the whole
   * attempt (Reading 1-40, Listening 41-80), which is not IELTS numbering:
   * each section/skill restarts at 1, parts within it continue. Computed
   * from the FULL item list so a filtered view keeps stable numbers
   * (Q7 stays Q7 under the "wrong" filter).
   */
  const displayById = useMemo(() => {
    const counts = new Map<string, number>();
    const map = new Map<string, number>();
    for (const q of items) {
      const n = (counts.get(q.section) ?? 0) + 1;
      counts.set(q.section, n);
      map.set(q.questionId, n);
    }
    return map;
  }, [items]);

  /** Total questions per section (for "Reading · Questions 1–40" headings). */
  const countBySection = useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of items) counts.set(q.section, (counts.get(q.section) ?? 0) + 1);
    return counts;
  }, [items]);

  const auto = useMemo(() => items.filter((q) => q.isCorrect != null), [items]);
  const correct = auto.filter((q) => q.isCorrect).length;
  const band = auto.length > 0 ? rawToBand(correct, auto.length) : null;

  const visible = items.filter((q) => {
    if (section !== "all" && q.section !== section) return false;
    if (filter === "right") return q.isCorrect === true;
    if (filter === "wrong") return q.isCorrect === false;
    if (filter === "manual") return q.isCorrect == null;
    return true;
  });

  /** Visible items grouped under their section, in first-appearance order. */
  const groupedVisible = (() => {
    const order: string[] = [];
    const bySection = new Map<string, AttemptReviewItem[]>();
    for (const q of visible) {
      const bucket = bySection.get(q.section);
      if (bucket) {
        bucket.push(q);
      } else {
        bySection.set(q.section, [q]);
        order.push(q.section);
      }
    }
    return order.map((s) => ({ section: s, items: bySection.get(s) ?? [] }));
  })();

  if (loading) {
    return (
      <div className="space-y-2" aria-label="Loading review">
        {[0, 1, 2].map((i) => (
          <div key={i} className="animate-pulse rounded-xl bg-bg-subtle p-4 ring-1 ring-border">
            <div className="h-3 w-2/3 rounded bg-bg-subtle" />
            <div className="mt-2 h-3 w-1/3 rounded bg-bg-subtle" />
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-danger-border bg-danger-bg px-3 py-2.5 text-xs text-danger">
        Could not load answer review: {error}
      </div>
    );
  }

  if (items.length === 0) {
    return <p className="text-xs text-fg-subtle">No per-question review available for this attempt.</p>;
  }

  return (
    <div>
      {/* Summary */}
      <div className="flex flex-wrap items-center gap-2">
        {band != null ? (
          <span className="rounded-lg bg-[#34D399]/12 px-2.5 py-1 text-xs font-black text-success ring-1 ring-[#34D399]/40">
            ≈ Band {band.toFixed(1)} · {correct}/{auto.length} auto-correct
          </span>
        ) : (
          <span className="rounded-lg bg-warning-bg px-2.5 py-1 text-xs font-bold text-warning ring-1 ring-warning-border">
            {status === "grading" ? "Auto parts scored — writing/speaking pending" : "Manual grading pending"}
          </span>
        )}
        <span className="text-[11px] text-fg-subtle">Band is an estimate from auto-marked parts only.</span>
      </div>

      {/* Filters */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {(["all", "right", "wrong", "manual"] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ring-1 transition ${
              filter === f
                ? "bg-[#34D399]/15 text-success ring-[#34D399]/40"
                : "bg-bg-subtle text-fg-muted ring-border hover:text-fg"
            }`}
          >
            {f === "all" ? `All (${items.length})` : f === "right" ? `✓ Right (${correct})` : f === "wrong" ? `✕ Wrong (${auto.length - correct})` : `… Manual (${items.length - auto.length})`}
          </button>
        ))}
        {sections.length > 1 && (
          <select
            value={section}
            onChange={(e) => setSection(e.target.value)}
            aria-label="Filter by section"
            className="rounded-lg bg-bg-subtle px-2 py-1 text-[11px] text-fg ring-1 ring-border outline-none"
          >
            <option value="all">All sections</option>
            {sections.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        )}
      </div>

      {/* Items grouped by section; numbers restart per section (IELTS papers) */}
      {groupedVisible.map((group) => {
        const totalInSection = countBySection.get(group.section) ?? group.items.length;
        const sectionName = group.section.charAt(0).toUpperCase() + group.section.slice(1);
        return (
        <div key={group.section} className="mt-4 first:mt-3">
          <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-fg-subtle">
            {sectionName} · {totalInSection > 1 ? `Questions 1–${totalInSection}` : "Question 1"}
          </h3>
          <ol className="mt-2 space-y-2">
        {group.items.map((q) => {
          const variant = firstVariant(q.correctAnswer);
          const mine = (q.answer ?? "").trim();
          const open = located === q.questionId;
          const snippet = q.passageText ? locateSnippet(q.passageText, variant) : null;
          return (
            <li key={q.questionId} className="rounded-xl bg-bg-subtle p-3.5 ring-1 ring-border">
              <div className="flex items-start gap-2.5">
                <ItemBadge item={q} />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-subtle">
                    Q{displayById.get(q.questionId) ?? q.order} · {q.section}
                  </p>
                  <p className="mt-1 line-clamp-3 text-[13px] leading-relaxed text-fg-muted">{q.prompt}</p>
                  <div className="mt-2 grid gap-1.5 text-xs sm:grid-cols-2">
                    <p className={`rounded-lg px-2.5 py-1.5 ring-1 ${q.isCorrect === false ? "bg-danger-bg text-danger ring-danger-border" : "bg-bg-subtle text-fg-muted ring-border"}`}>
                      <span className="font-bold text-fg-subtle">You: </span>{mine || <span className="italic text-fg-subtle">no answer</span>}
                    </p>
                    {variant ? (
                      <p className="rounded-lg bg-success-bg px-2.5 py-1.5 text-brand-subtle-fg ring-1 ring-success-border">
                        <span className="font-bold text-success/70">Correct: </span>{variant}
                      </p>
                    ) : q.isCorrect == null ? (
                      <p className="rounded-lg bg-warning-bg px-2.5 py-1.5 text-warning ring-1 ring-warning-border">
                        Manual grading{q.comment ? ` — “${q.comment}”` : " pending"}
                      </p>
                    ) : null}
                  </div>
                  {(q.passageText || q.hasAudio) && (
                    <button
                      type="button"
                      onClick={() => setLocated(open ? null : q.questionId)}
                      aria-expanded={open}
                      className="mt-2 rounded-lg px-2 py-1 text-[11px] font-bold text-info hover:text-info"
                    >
                      {open ? "▾ Hide location" : "⌖ Locate in material"}
                    </button>
                  )}
                  {open && snippet && (
                    <div className="mt-1.5 rounded-lg bg-bg-subtle px-3 py-2 text-xs leading-relaxed text-fg-muted ring-1 ring-border">
                      <p>{snippet.before}{snippet.hit && <mark className="rounded bg-[#34D399]/30 px-0.5 text-fg">{snippet.hit}</mark>}{snippet.after}</p>
                      {!snippet.hit && <p className="mt-1 text-[11px] text-fg-subtle">Answer location not found verbatim — read the full passage above for context.</p>}
                    </div>
                  )}
                  {open && !snippet && q.hasAudio && (
                    <p className="mt-1.5 rounded-lg bg-bg-subtle px-3 py-2 text-[11px] leading-relaxed text-fg-muted ring-1 ring-border">
                      🎧 Listening answer — replay the part audio in the runner to hear it in context.
                    </p>
                  )}
                </div>
              </div>
            </li>
          );
        })}
          </ol>
        </div>
        );
      })}
      {visible.length === 0 && (
        <p className="mt-3 text-xs text-fg-subtle">Nothing matches this filter.</p>
      )}
    </div>
  );
}
