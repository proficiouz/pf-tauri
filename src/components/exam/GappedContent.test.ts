import { describe, expect, it } from "vitest";
import { gapNumbersIn, hasGappedDocument, resolveGaps, type GappedQuestionRef } from "./GappedContent";

const refs = (pairs: Array<[string, number]>): GappedQuestionRef[] =>
  pairs.map(([id, number]) => ({ id, number }));

describe("hasGappedDocument", () => {
  it("is true only for non-blank documents", () => {
    expect(hasGappedDocument('<p><span data-gap="1"></span></p>')).toBe(true);
    expect(hasGappedDocument("   ")).toBe(false);
    expect(hasGappedDocument(null)).toBe(false);
    expect(hasGappedDocument(undefined)).toBe(false);
  });
});

describe("gapNumbersIn", () => {
  it("finds canonical gap atoms", () => {
    expect(gapNumbersIn('<p>Room <span data-gap="1"></span></p>')).toEqual([1]);
  });
  it("tolerates non-canonical inner text (backend normalizes, client must not miss)", () => {
    expect(
      gapNumbersIn('<table><tbody><tr><td>keen <span data-gap="12">source text</span></td></tr></tbody></table>'),
    ).toEqual([12]);
  });
  it("drops out-of-range numbers", () => {
    expect(gapNumbersIn('<p><span data-gap="0"></span><span data-gap="201"></span><span data-gap="3"></span></p>')).toEqual([
      3,
    ]);
  });
  it("returns [] when there are no gaps", () => {
    expect(gapNumbersIn("<p>No gaps</p>")).toEqual([]);
  });
  it("finds several gaps in order", () => {
    expect(gapNumbersIn('<li>Note <span data-gap="8"></span> and <span data-gap="9"></span></li>')).toEqual([8, 9]);
  });
});

describe("resolveGaps", () => {
  it("second group, per-section-global tokens: matches by number within the part", () => {
    // Part 2 of a section: display numbers continue 11,12 and the authored
    // tokens use the same per-section-global basis.
    const questions = refs([
      ["q11", 11],
      ["q12", 12],
    ]);
    const resolved = resolveGaps([11, 12], questions);
    expect(resolved.map((r) => r.question?.id ?? null)).toEqual(["q11", "q12"]);
    expect(resolved.map((r) => r.via)).toEqual(["number", "number"]);
  });

  it("second group, group-local tokens: maps token ordinal -> part questions in order", () => {
    // Same Part 2 questions, but authored tokens restart at 1 for this group.
    // No token equals a display number, so ordinal mapping must still land
    // gap 1 on q11 and gap 2 on q12 (not orphans, not each other's answers).
    const questions = refs([
      ["q11", 11],
      ["q12", 12],
    ]);
    const resolved = resolveGaps(gapNumbersIn('<p><span data-gap="1"></span> and <span data-gap="2"></span></p>'), questions);
    expect(resolved.map((r) => [r.token, r.question?.id ?? null, r.via])).toEqual([
      [1, "q11", "ordinal"],
      [2, "q12", "ordinal"],
    ]);
  });

  it("exam-global offset tokens (41..) resolve positionally against renumbered questions", () => {
    // Backend may author numbers unique across the whole exam (e.g. Reading
    // tokens 41,42) while the UI renumbers that paper 1,2.
    const questions = refs([
      ["r1", 1],
      ["r2", 2],
    ]);
    const resolved = resolveGaps([41, 42], questions);
    expect(resolved.map((r) => r.question?.id ?? null)).toEqual(["r1", "r2"]);
    expect(resolved.map((r) => r.via)).toEqual(["ordinal", "ordinal"]);
  });

  it("keeps genuine orphans orphaned when the document matches by number", () => {
    const questions = refs([
      ["q1", 1],
      ["q2", 2],
    ]);
    const resolved = resolveGaps([1, 9], questions);
    expect(resolved.map((r) => r.question?.id ?? null)).toEqual(["q1", null]);
    expect(resolved[1].via).toBeNull();
  });

  it("claims each question at most once (duplicate token cannot steal an answer slot)", () => {
    const questions = refs([
      ["q11", 11],
      ["q12", 12],
    ]);
    const resolved = resolveGaps([11, 11], questions);
    expect(resolved.map((r) => r.question?.id ?? null)).toEqual(["q11", null]);
  });

  it("reports overflow tokens (more gaps than questions) as orphans in ordinal mode", () => {
    const questions = refs([
      ["q11", 11],
      ["q12", 12],
    ]);
    const resolved = resolveGaps([1, 2, 3], questions);
    expect(resolved.map((r) => r.question?.id ?? null)).toEqual(["q11", "q12", null]);
    expect(resolved[2].token).toBe(3);
  });

  it("returns [] for a document with no gaps", () => {
    expect(resolveGaps([], refs([["q1", 1]]))).toEqual([]);
  });
});
