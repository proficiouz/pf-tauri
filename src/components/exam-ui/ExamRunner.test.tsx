import { Children, isValidElement, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MultilevelListening } from '@/components/exam/multilevel-media';
import ListeningEngine from './ListeningEngine';
import {
  PartHeader,
  PartQuestions,
  SubmitConfirmModal,
  SubmitReviewList,
  buildSubmitReview,
  computeSectionBreaks,
  currentSectionProgress,
  examShortcutAction,
  isEditableShortcutTarget,
  sectionSegments,
  trapModalTabKey,
  type SubmitReview,
} from './ExamRunner';
import TopBar, { formatExamCountdown } from './TopBar';
import type { UIPart } from './model';

function renderAudio(groupId: string, attemptId = 'attempt', multilevel = true) {
  const part: UIPart = {
    key: groupId, label: groupId, title: null, instructions: null,
    passageText: null, contentHtml: null, imageUrl: null,
    audioUrl: `https://example.test/groups/${groupId}/audio`, strictAudio: true,
    ...(multilevel ? { multilevelAudio: { attemptId, groupId } } : {}),
    questions: [],
  };
  const tree = PartQuestions({
    part, gapped: false, cardQuestions: [], answers: {}, flags: {},
    uploadNotes: {}, fontSize: 17, onAnswer() {}, onToggleFlag() {},
  });
  const children = Children.toArray(tree.props.children);
  return children.find((child) => isValidElement(child) &&
    (child.type === MultilevelListening || child.type === ListeningEngine)) as ReactElement;
}

describe('listening player reconciliation across part navigation', () => {
  it('remounts Multilevel media for another group or attempt while preserving it on ordinary rerenders', () => {
    const first = renderAudio('part-1');
    const rerender = renderAudio('part-1');
    const nextPart = renderAudio('part-2');
    const nextAttempt = renderAudio('part-1', 'another-attempt');
    // React retains component state for the same type/key and destroys it for
    // a new key. The part's cached Blob URL and play count must follow this
    // identity so another group cannot reuse an earlier group's audio.
    expect(first.type).toBe(MultilevelListening);
    expect(first.key).not.toBeNull();
    expect(rerender.type).toBe(first.type);
    expect(rerender.key).toBe(first.key);
    expect(nextPart.key).not.toBe(first.key);
    expect(nextAttempt.key).not.toBe(first.key);
  });

  it('continues to render the existing IELTS engine with the current source', () => {
    const first = renderAudio('ielts-1', 'attempt', false);
    const next = renderAudio('ielts-2', 'attempt', false);
    expect(first.type).toBe(ListeningEngine);
    expect(next.type).toBe(ListeningEngine);
    expect(next.props).toMatchObject({ src: 'https://example.test/groups/ielts-2/audio', strict: true });
  });
});

// ---- element-tree walkers (node-env tests call components as functions) ----

function collectElements(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    node.forEach((n) => collectElements(n, out));
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement;
    out.push(el);
    collectElements((el.props as { children?: unknown }).children, out);
  }
  return out;
}

function prop(el: ReactElement, name: string): unknown {
  return (el.props as Record<string, unknown>)[name];
}

function findByProp(node: unknown, name: string, value: unknown): ReactElement[] {
  return collectElements(node).filter((el) => prop(el, name) === value);
}

function textOf(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) return textOf((node.props as { children?: unknown }).children);
  return '';
}

function click(el: ReactElement): void {
  (el.props as { onClick?: () => void }).onClick?.();
}

// ---- fixtures: per-section numbers reset in the second skill (legacy combined) ----

function uiq(id: string, number: number) {
  return { id, number, kind: 'short_answer' as const, prompt: id, options: null, points: 1, wordLimit: null };
}

function uipart(label: string, questions: ReturnType<typeof uiq>[], over: Partial<UIPart> = {}): UIPart {
  return {
    key: label, label, title: null, instructions: null,
    passageText: null, contentHtml: null, imageUrl: null, audioUrl: null,
    strictAudio: false, questions, ...over,
  };
}

function combinedParts(): UIPart[] {
  return [
    uipart('Passage 1', [uiq('r1', 1), uiq('r2', 2), uiq('r3', 3)], { key: 'reading::none' }),
    uipart('Passage 2', [uiq('r4', 4), uiq('r5', 5)], { key: 'reading::audio-2' }),
    uipart('Task 3', [uiq('w1', 1), uiq('w2', 2)], { key: 'writing::none', instructions: 'Write an essay.' }),
  ];
}

function combinedReview(): SubmitReview {
  return buildSubmitReview(
    combinedParts(),
    { r1: 'x', r4: 'x', w2: 'x' },
    {},
    { r2: true, w1: true },
  );
}

describe('submit review (per-section numbers)', () => {
  it('lists unanswered with per-section numbers and correct global jump indices', () => {
    const review = combinedReview();
    expect(review).toMatchObject({ total: 7, answeredCount: 3, unansweredCount: 4, flaggedCount: 2 });
    expect(review.parts[0].unanswered).toEqual([
      { globalIndex: 1, number: 2 },
      { globalIndex: 2, number: 3 },
    ]);
    expect(review.parts[1]).toMatchObject({ answered: 1, total: 2 });
    expect(review.parts[1].unanswered).toEqual([{ globalIndex: 4, number: 5 }]);
    // Second skill resets to 1: display number 1, but the jump index is global (5).
    expect(review.parts[2].unanswered).toEqual([{ globalIndex: 5, number: 1 }]);
    expect(review.flagged).toEqual([
      { globalIndex: 1, number: 2, partLabel: 'Passage 1' },
      { globalIndex: 5, number: 1, partLabel: 'Task 3' },
    ]);
  });

  it('renders clickable unanswered numbers whose click jumps to the right question', () => {
    const onJump = vi.fn();
    const tree = SubmitReviewList({ review: combinedReview(), onJump });
    const buttons = collectElements(tree).filter((el) => el.type === 'button');
    expect(buttons.map((b) => textOf(b))).toEqual(['2', '3', '5', '1', '2', '1']);
    const writingOne = buttons.find(
      (b) => prop(b, 'aria-label') === 'Go to question 1 in Task 3 (unanswered)',
    );
    expect(writingOne).toBeDefined();
    click(writingOne!);
    expect(onJump).toHaveBeenCalledWith(5);
    const flaggedTwo = buttons.find(
      (b) => prop(b, 'aria-label') === 'Go to question 2 in Passage 1 (flagged for review)',
    );
    click(flaggedTwo!);
    expect(onJump).toHaveBeenCalledWith(1);
    expect(textOf(tree)).toContain('1/2 answered');
  });

  it('confirm modal: aria-modal dialog, Keep working autofocused, Submit anyway wired', () => {
    const onKeepWorking = vi.fn();
    const onSubmitAnyway = vi.fn();
    const onJump = vi.fn();
    const tree = SubmitConfirmModal({
      review: combinedReview(), submitting: false, onKeepWorking, onSubmitAnyway, onJump,
    });
    const dialogs = findByProp(tree, 'aria-modal', 'true').filter((el) => prop(el, 'role') === 'dialog');
    expect(dialogs).toHaveLength(1);
    const buttons = collectElements(tree).filter((el) => el.type === 'button');
    const keep = buttons.find((b) => textOf(b) === 'Keep working');
    const submit = buttons.find((b) => textOf(b) === 'Submit anyway');
    expect(keep).toBeDefined();
    expect(prop(keep!, 'autoFocus')).toBe(true);
    click(keep!);
    expect(onKeepWorking).toHaveBeenCalledTimes(1);
    click(submit!);
    expect(onSubmitAnyway).toHaveBeenCalledTimes(1);
    expect(textOf(tree)).toContain('Submit this section?');
    expect(textOf(tree)).toContain('4 unanswered');
    expect(textOf(tree)).toContain('2 flagged for review');
    // The nested review list keeps working jump buttons.
    const listEl = collectElements(tree).find((el) => el.type === SubmitReviewList);
    expect(listEl).toBeDefined();
    const listTree = (listEl!.type as (p: never) => ReactElement)(listEl!.props as never);
    const jump = collectElements(listTree)
      .filter((el) => el.type === 'button')
      .find((b) => prop(b, 'aria-label') === 'Go to question 5 in Passage 2 (unanswered)');
    click(jump!);
    expect(onJump).toHaveBeenCalledWith(4);
  });

  it('traps Tab at the ends of the modal focusables', () => {
    const first = { focus: vi.fn() };
    const last = { focus: vi.fn() };
    const makeEvent = (active: unknown, shiftKey: boolean) =>
      ({
        key: 'Tab',
        shiftKey,
        preventDefault: vi.fn(),
        currentTarget: {
          querySelectorAll: () => [first, last],
          ownerDocument: { activeElement: active },
          contains: (n: unknown) => n === first || n === last,
        },
      }) as unknown as Parameters<typeof trapModalTabKey>[0];
    const fwd = makeEvent(last, false);
    trapModalTabKey(fwd);
    expect(fwd.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledTimes(1);
    const back = makeEvent(first, true);
    trapModalTabKey(back);
    expect(back.preventDefault).toHaveBeenCalledTimes(1);
    expect(last.focus).toHaveBeenCalledTimes(1);
    const mid = makeEvent(last, true);
    trapModalTabKey(mid);
    expect(mid.preventDefault).not.toHaveBeenCalled();
  });
});

describe('section segments / breaks / progress', () => {
  it('breaks only where the skill changes, at the global index of the new section', () => {
    const parts = combinedParts();
    expect(sectionSegments(parts)).toEqual([
      { start: 0, end: 5, label: 'Passage 1' },
      { start: 5, end: 7, label: 'Task 3' },
    ]);
    expect(computeSectionBreaks(parts)).toEqual([{ index: 5, label: 'Task 3' }]);
  });

  it('no breaks inside a single section', () => {
    expect(computeSectionBreaks(combinedParts().slice(0, 2))).toEqual([]);
  });

  it('progress counts only the current section', () => {
    const parts = combinedParts();
    expect(currentSectionProgress(parts, 0, { r1: 'x', r4: 'x', w2: 'x' }, {})).toMatchObject({
      answered: 2, total: 5,
    });
    expect(currentSectionProgress(parts, 2, { r1: 'x', r4: 'x', w2: 'x' }, {})).toMatchObject({
      answered: 1, total: 2,
    });
  });
});

describe('keyboard shortcut guards', () => {
  const body = { tagName: 'DIV' };
  const input = { tagName: 'INPUT' };
  const textarea = { tagName: 'TEXTAREA' };
  const select = { tagName: 'SELECT' };
  const editable = { tagName: 'DIV', isContentEditable: true };
  const nestedInInput = { tagName: 'SPAN', closest: (s: string) => (s.includes('input') ? {} : null) };

  it('maps Alt/Ctrl+arrows and plain f, ignores the rest', () => {
    const open = { modalOpen: false };
    expect(examShortcutAction({ key: 'ArrowRight', altKey: true, target: body }, open)).toBe('next');
    expect(examShortcutAction({ key: 'ArrowLeft', ctrlKey: true, target: body }, open)).toBe('prev');
    expect(examShortcutAction({ key: 'ArrowRight', target: body }, open)).toBeNull();
    expect(examShortcutAction({ key: 'ArrowRight', altKey: true, metaKey: true, target: body }, open)).toBeNull();
    expect(examShortcutAction({ key: 'f', target: body }, open)).toBe('flag');
    expect(examShortcutAction({ key: 'F', shiftKey: true, target: body }, open)).toBe('flag');
    expect(examShortcutAction({ key: 'f', ctrlKey: true, target: body }, open)).toBeNull();
    expect(examShortcutAction({ key: 'f', repeat: true, target: body }, open)).toBeNull();
    expect(examShortcutAction({ key: 'x', target: body }, open)).toBeNull();
  });

  it('ignores every shortcut while a modal is open', () => {
    const closed = { modalOpen: true };
    expect(examShortcutAction({ key: 'ArrowRight', altKey: true, target: body }, closed)).toBeNull();
    expect(examShortcutAction({ key: 'f', target: body }, closed)).toBeNull();
  });

  it('ignores shortcuts typed into editable targets', () => {
    const open = { modalOpen: false };
    for (const target of [input, textarea, select, editable, nestedInInput]) {
      expect(examShortcutAction({ key: 'f', target }, open)).toBeNull();
      expect(examShortcutAction({ key: 'ArrowRight', altKey: true, target }, open)).toBeNull();
    }
    expect(isEditableShortcutTarget(input)).toBe(true);
    expect(isEditableShortcutTarget(editable)).toBe(true);
    expect(isEditableShortcutTarget(nestedInInput)).toBe(true);
    expect(isEditableShortcutTarget(body)).toBe(false);
    expect(isEditableShortcutTarget(null)).toBe(false);
    expect(isEditableShortcutTarget('DIV')).toBe(false);
  });
});

describe('PartHeader', () => {
  it('shows skill · part label, the per-section range, and instructions', () => {
    const part = uipart('Passage 2', [uiq('a', 4), uiq('b', 5)], {
      title: 'A short history',
      instructions: 'Answer the questions below.',
    });
    const tree = PartHeader({ skill: 'reading', part, showInstructions: true });
    const text = textOf(tree);
    expect(text).toContain('Reading');
    expect(text).toContain('Passage 2');
    expect(text).toContain('Questions 4–5');
    expect(text).toContain('Answer the questions below.');
    // Instructions are opt-in (QuestionGroup owns them in card mode).
    const noInstr = PartHeader({ skill: 'reading', part });
    expect(textOf(noInstr)).not.toContain('Answer the questions below.');
    const headings = collectElements(tree).filter((el) => el.type === 'h2');
    expect(headings).toHaveLength(1);
    expect(textOf(headings[0])).toBe('Passage 2');
  });

  it('omits the skill segment when the skill is empty', () => {
    const tree = PartHeader({ skill: '', part: uipart('Part 1', [uiq('a', 1)]) });
    expect(collectElements(tree).filter((el) => prop(el, 'className') === 'exam-part-skill')).toHaveLength(0);
    expect(textOf(tree)).toContain('Questions 1 · 1 question');
  });
});

describe('TopBar exam shell', () => {
  type TopBarProps = Parameters<typeof TopBar>[0];
  const baseProps = (over: Partial<TopBarProps> = {}): TopBarProps => ({
    candidateName: 'Ann Example',
    sectionTitle: 'Reading',
    partLabel: 'Passage 1',
    remainingMs: 600_000,
    timeUp: false,
    volumeVisible: false,
    volume: 50,
    onVolume: () => undefined,
    fontSize: 17,
    onFontSize: () => undefined,
    dark: false,
    onToggleDark: () => undefined,
    saveState: 'saved',
    onHelp: () => undefined,
    onExit: () => undefined,
    ...over,
  });

  const timerOf = (tree: ReactElement) =>
    collectElements(tree).find((el) => prop(el, 'role') === 'timer')!;

  it('formats the countdown as mm:ss / hh:mm:ss', () => {
    expect(formatExamCountdown(0)).toBe('00:00');
    expect(formatExamCountdown(-500)).toBe('00:00');
    expect(formatExamCountdown(65_000)).toBe('01:05');
    expect(formatExamCountdown(600_000)).toBe('10:00');
    expect(formatExamCountdown(3_661_000)).toBe('01:01:01');
  });

  it('warns under a minute and pulses under ten seconds', () => {
    const normal = timerOf(TopBar(baseProps({ remainingMs: 600_000 })));
    expect(textOf(normal)).toBe('10:00');
    expect(prop(normal, 'className')).toBe('exam-timer');
    const warning = timerOf(TopBar(baseProps({ remainingMs: 65_000 })));
    expect(prop(warning, 'className')).toContain('exam-timer-warning');
    expect(prop(warning, 'className')).not.toContain('exam-timer-urgent');
    const urgent = timerOf(TopBar(baseProps({ remainingMs: 30_000 })));
    expect(prop(urgent, 'className')).toContain('exam-timer-urgent');
    const lastSeconds = timerOf(TopBar(baseProps({ remainingMs: 5_000 })));
    expect(prop(lastSeconds, 'className')).toContain('exam-timer-pulse');
    expect(textOf(lastSeconds)).toBe('00:05');
  });

  it('shows Saved ✓ / Saving… and per-section progress', () => {
    const saved = TopBar(baseProps({ sectionAnswered: 3, sectionTotal: 5 }));
    expect(textOf(saved)).toContain('Saved ✓');
    expect(textOf(saved)).toContain('3/5 answered');
    expect(textOf(saved)).toContain('Ann Example');
    expect(textOf(saved)).toContain('Reading · Passage 1');
    const bar = collectElements(saved).find((el) => prop(el, 'role') === 'progressbar')!;
    expect(prop(bar, 'aria-valuenow')).toBe(3);
    expect(prop(bar, 'aria-valuemax')).toBe(5);
    const saving = TopBar(baseProps({ saveState: 'saving' }));
    expect(textOf(saving)).toContain('Saving…');
    const noProgress = TopBar(baseProps());
    expect(collectElements(noProgress).filter((el) => prop(el, 'className') === 'exam-progress-text')).toHaveLength(0);
  });

  it('shortcuts popover toggles from the ? button and links to exam help', () => {
    const onToggleShortcuts = vi.fn();
    const onHelp = vi.fn();
    const tree = TopBar(baseProps({ shortcutsOpen: true, onToggleShortcuts, onHelp }));
    const toggle = collectElements(tree).find((el) => prop(el, 'aria-label') === 'Keyboard shortcuts')!;
    expect(prop(toggle, 'aria-expanded')).toBe(true);
    click(toggle);
    expect(onToggleShortcuts).toHaveBeenCalledTimes(1);
    expect(collectElements(tree).filter((el) => prop(el, 'className') === 'exam-shortcuts-pop')).toHaveLength(1);
    const text = textOf(tree);
    expect(text).toContain('Keyboard shortcuts');
    expect(text).toContain('Flag current question');
    const help = collectElements(tree)
      .filter((el) => el.type === 'button')
      .find((b) => textOf(b) === 'Exam help')!;
    click(help);
    expect(onHelp).toHaveBeenCalledTimes(1);
    const closed = TopBar(baseProps({ shortcutsOpen: false, onToggleShortcuts }));
    expect(collectElements(closed).filter((el) => prop(el, 'className') === 'exam-shortcuts-pop')).toHaveLength(0);
  });
});
