import { Fragment, createElement, useMemo, type ReactNode } from "react";

export interface GappedQuestionRef {
  id: string;
  number: number;
}

export interface GappedSlot {
  /**
   * Display number: the resolved question's per-section number, or the raw
   * authored token when the gap is an orphan. Use `question.id` (never this
   * number) to key answers.
   */
  number: number;
  question: GappedQuestionRef | null;
}

/** True when the group carries a gapped rich document (notes/table/summary). */
export function hasGappedDocument(contentHtml: string | null | undefined): contentHtml is string {
  return !!contentHtml?.trim();
}

/**
 * Gap token scanner (pure — unit-testable without a DOM):
 * finds `<span data-gap="N"></span>` atoms, N in 1..200.
 */
const GAP_TOKEN_RE = /<span\s+data-gap="(\d{1,3})"[^>]*>[\s\S]*?<\/span>/g;

export function gapNumbersIn(html: string): number[] {
  const out: number[] = [];
  GAP_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GAP_TOKEN_RE.exec(html)) !== null) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 200) out.push(n);
  }
  return out;
}

function parseGapNumber(raw: string | null): number | null {
  if (!raw || !/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 200 ? n : null;
}

export interface ResolvedGap {
  /** Token value N exactly as authored in the document (`data-gap="N"`). */
  token: number;
  /** 0-based position of the token in document order. */
  index: number;
  question: GappedQuestionRef | null;
  /**
   * "number" — token equalled a question's per-section display number.
   * "ordinal" — no token matched any question number, so tokens were mapped
   * positionally (nth token -> nth question in the part).
   * null — orphan token (no question left to claim).
   */
  via: "number" | "ordinal" | null;
}

/**
 * Resolve authored gap tokens to a part's questions.
 *
 * Authored convention (backend, read-only audit): the backend validates,
 * per group, that the token set in `contentHtml` is an exact one-to-one
 * match with that group's `MockQuestion.number` values
 * (`assertGappedDocumentQuestions(contentHtml, group.questions.map(q => q.number))`
 * in mock-authoring / mock-import). `MockQuestion.number` is authored data
 * (schema comment "1..40"; seed/import data may instead be unique across
 * the whole exam) — it is NOT the frontend's per-section display number:
 * `mockSectionToParts` re-derives `UIQuestion.number` sequentially per
 * section and discards the authored number. So after renumbering, a token
 * basis of "per-section global" (Part 2 tokens 11-14 == UI numbers 11-14)
 * works by equality, but a "group-local" (1-4) or "exam-global offset"
 * (41-44) basis does not.
 *
 * Strategy (decided once per document, never mixed):
 * - If at least one token equals a question number in this part, the
 *   document uses per-section-global numbering: match by number equality
 *   within the part; unmatched tokens stay orphans.
 * - Otherwise the authored basis differs from the display basis, so map
 *   token ordinal-in-document -> part questions in order. This is the
 *   only unambiguous reading left (backend guarantees a 1:1 token set
 *   per group under authored numbering, and part questions are in order).
 * A question is claimed at most once.
 */
export function resolveGaps(gapNumbers: number[], questions: GappedQuestionRef[]): ResolvedGap[] {
  const byNumber = new Map<number, GappedQuestionRef>();
  for (const q of questions) {
    if (!byNumber.has(q.number)) byNumber.set(q.number, q);
  }
  const anyExact = gapNumbers.some((n) => byNumber.has(n));
  const claimed = new Set<string>();
  return gapNumbers.map((token, index) => {
    const candidate = anyExact ? (byNumber.get(token) ?? null) : (questions[index] ?? null);
    if (candidate && !claimed.has(candidate.id)) {
      claimed.add(candidate.id);
      return { token, index, question: candidate, via: anyExact ? ("number" as const) : ("ordinal" as const) };
    }
    return { token, index, question: null, via: null };
  });
}

// Tags the backend allowlist permits (see backend mock-content.ts).
// Everything else is dropped; script/style/media/link content is dropped WITH
// its children, unknown formatting tags keep their children.
const ALLOWED = new Set([
  "p",
  "br",
  "strong",
  "em",
  "u",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "h3",
  "h4",
]);

const DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "img",
  "audio",
  "video",
  "a",
  "button",
  "input",
  "form",
  "select",
  "textarea",
]);

// Whitespace-only text is meaningless inside these containers and only trips
// React's DOM-nesting validation — skip it there.
const TIGHT_PARENTS = new Set(["table", "thead", "tbody", "tr", "ul", "ol"]);

interface GapResolverState {
  resolved: ResolvedGap[];
  next: number;
}

function renderNodes(
  nodes: ChildNode[],
  parentTag: string,
  renderGap: (slot: GappedSlot) => ReactNode,
  resolver: GapResolverState,
  keyPrefix: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  nodes.forEach((node, i) => {
    const key = `${keyPrefix}-${i}`;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (!text) return;
      if (text.trim() === "" && TIGHT_PARENTS.has(parentTag)) return;
      out.push(<Fragment key={key}>{text}</Fragment>);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    // Gap atom — never a container: drop children, render the slot.
    if (tag === "span" && el.hasAttribute("data-gap")) {
      const n = parseGapNumber(el.getAttribute("data-gap"));
      if (n != null) {
        // DOM traversal is in document order, matching resolveGaps' index.
        const resolved = resolver.resolved[resolver.next];
        resolver.next += 1;
        const question = resolved?.question ?? null;
        // Slot number is the DISPLAY (per-section) number of the resolved
        // question; only orphans fall back to the raw authored token.
        out.push(
          <Fragment key={key}>{renderGap({ number: question?.number ?? n, question })}</Fragment>,
        );
      }
      return;
    }
    if (DROP_WITH_CONTENT.has(tag)) return;
    const children = renderNodes(Array.from(el.childNodes), tag, renderGap, resolver, key);
    if (!ALLOWED.has(tag)) {
      // Unknown tag: keep readable content, drop the wrapper.
      out.push(<Fragment key={key}>{children}</Fragment>);
      return;
    }
    out.push(createElement(tag, { key }, ...children));
  });
  return out;
}

export interface GappedContentProps {
  contentHtml: string;
  questions: GappedQuestionRef[];
  renderGap: (slot: GappedSlot) => ReactNode;
  className?: string;
}

/**
 * Rich gapped-document renderer (IELTS notes/table/summary completion).
 * Defense in depth: the document is re-built from an allowlist via DOMParser —
 * only `p/br/strong/em/u/ul/ol/li/table/* /h3/h4` survive, no attributes are
 * ever copied except the numeric `data-gap`, so stored HTML cannot inject
 * scripts, handlers, or links at this boundary (backend sanitizes too).
 */
export function GappedContent({ contentHtml, questions, renderGap, className }: GappedContentProps) {
  const resolved = useMemo(
    () => resolveGaps(gapNumbersIn(contentHtml), questions),
    [contentHtml, questions],
  );
  const resolver: GapResolverState = { resolved, next: 0 };

  // Parse + render on every render (like the web client): the tree embeds live
  // inputs, so a memoized tree would freeze typed answers. Gapped docs are a
  // few KB — re-parsing per keystroke is negligible.
  let rendered: ReactNode[] | null = null;
  if (typeof DOMParser !== "undefined") {
    try {
      const body = Array.from(
        new DOMParser().parseFromString(contentHtml, "text/html").body.childNodes,
      );
      rendered = renderNodes(body, "root", renderGap, resolver, "g");
    } catch {
      rendered = null;
    }
  }

  if (rendered == null) {
    return (
      <p className="text-xs text-fg-subtle">
        This part&apos;s document could not be displayed. Answer from the material on the left.
      </p>
    );
  }

  return <div className={`gapped-content min-w-0 text-sm leading-relaxed text-fg/90 ${className ?? ""}`}>{rendered}</div>;
}

export default GappedContent;
