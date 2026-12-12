import { useEffect, useRef } from "react";

type Props = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button for destructive actions (logout). */
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/**
 * Website-dialog styled confirmation (paper card, 2px ink border, hard
 * shadow). Replaces native confirm() — focus lands on Cancel, Escape
 * cancels, background scroll locks, focus returns on close.
 */
export default function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  onCancel,
  onConfirm,
}: Props) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      prev?.focus?.();
    };
  }, [open, onCancel]);

  if (!open) return null;

  const titleId = `confirm-title-${title.replace(/\W+/g, "-").toLowerCase()}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div className="absolute inset-0 bg-fg/40" aria-hidden="true" />
      <div className="card card-ink relative w-full max-w-[440px] bg-surface p-6 shadow-[6px_6px_0_rgba(10,16,48,0.9)]">
        <h2 id={titleId} className="text-base font-bold tracking-tight text-fg">
          {title}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{description}</p>
        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="btn-ghost px-5 py-2.5 text-sm font-medium text-fg"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-full border-2 border-fg px-5 py-2.5 text-sm font-bold transition active:scale-[0.99] ${
              danger
                ? "bg-danger text-white shadow-sm shadow-danger/20 hover:opacity-90"
                : "btn-brand"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
