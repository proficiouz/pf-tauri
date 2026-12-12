type Props = {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
};

/** Shared switch — website pill track: brand when on, subtle track when off. */
export default function Toggle({ checked, onChange, label }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full border-2 transition ${
        checked ? "border-fg bg-brand" : "border-fg/40 bg-bg-subtle"
      }`}
    >
      <span
        className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full bg-white shadow transition-all ${
          checked ? "left-[24px]" : "left-[3px]"
        }`}
      />
    </button>
  );
}
