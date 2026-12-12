type Props = {
  /** When true, plays the quick exit transition (fade + scale). */
  exiting?: boolean;
};

/**
 * Branded intro for Proficio — website splash language: periwinkle field,
 * paper mark card with hard ink shadow, extrabold wordmark with yellow
 * dot, A1→C1 rising steps. Pure CSS (no WebGL): the parent unmounts it
 * on a fixed ~1.5s timer; it never drives routing, auth, or loading.
 */
const LEVELS = ["A1", "A2", "B1", "B2", "C1"] as const;

export default function BootSplash({ exiting = false }: Props) {
  return (
    <div
      className={`pf-boot${exiting ? " is-exiting" : ""}`}
      role="status"
      aria-live="polite"
      aria-label="Loading Proficio"
    >
      <div className="pf-boot-inner">
        <div className="pf-boot-mark" aria-hidden="true">
          <img src="/brand/proficio-mark-blue.svg" alt="" />
        </div>
        <p className="pf-boot-name" aria-hidden="true">
          Proficio<span className="pf-boot-dot">.</span>
        </p>
        <p className="pf-boot-slogan" aria-hidden="true">
          Learn. Prove. Advance.
        </p>
        <div className="pf-boot-steps" aria-hidden="true">
          {LEVELS.map((level, i) => (
            <span
              key={level}
              style={{ height: `${30 + i * 9}px`, animationDelay: `${0.35 + i * 0.11}s` }}
            >
              {level}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
