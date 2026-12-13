import { useEffect, useRef, useState } from "react";
import {
  API_BASE_URL,
  clearSession,
  isApiMisconfigured,
  login,
  normalizeIdentifier,
  patch,
  persistAuthSession,
  type AuthSession,
} from "@/lib/api";
import {
  buildAuthorizeUrl,
  clearBrowserLoginState,
  listenDeepLink,
  listenSingleInstance,
  newBrowserLoginState,
  openInBrowser,
  parseAuthCallbackUrl,
  exchangeCode,
  isTauriRuntime,
  readBrowserLoginState,
  readInitialDeepLink,
  type BrowserLoginState,
} from "@/lib/oauth";

type Props = {
  onLogin: (student: { id: string; name: string | null; email: string | null }) => void;
};

type Busy = "idle" | "browser" | "password" | "exchange" | "changePassword";

const LEGAL_CONSENT_KEY = "proficio.legalConsent";
const LEGAL_VERSION = "v1";

export default function Login({ onLogin }: Props) {
  // Username (or email) is the login identity since Phase 3 (§10.1).
  const [identifier, setIdentifier] = useState("");
  // §10.4: inline forced password change (temporary-password accounts).
  const [mustChange, setMustChange] = useState<{ session: AuthSession; currentPassword: string } | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<Busy>("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<BrowserLoginState | null>(null);
  // Presentation-only view state: OAuth-first, manual form hidden until asked.
  const [mode, setMode] = useState<"oauth" | "manual">("oauth");
  const [showPw, setShowPw] = useState(false);
  // Legal consent: both sign-in paths stay disabled until ticked. Acceptance
  // of the current version is remembered on this device (key bump = re-ask).
  const [agreed, setAgreed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LEGAL_CONSENT_KEY) === LEGAL_VERSION;
    } catch {
      return false;
    }
  });
  const [legalSection, setLegalSection] = useState<"terms" | "privacy" | null>(null);

  function handleToggleAgreed(next: boolean) {
    setAgreed(next);
    try {
      if (next) localStorage.setItem(LEGAL_CONSENT_KEY, LEGAL_VERSION);
      else localStorage.removeItem(LEGAL_CONSENT_KEY);
    } catch {
      /* private mode — session-only smoke */
    }
  }

  const pendingRef = useRef<BrowserLoginState | null>(null);
  const onLoginRef = useRef(onLogin);
  useEffect(() => {
    onLoginRef.current = onLogin;
  }, [onLogin]);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  async function handleCallback(url: string, s: BrowserLoginState | null) {
    const p = parseAuthCallbackUrl(url);
    if (p.error && !p.code) {
      setError(p.error);
      setBusy("idle");
      return;
    }
    if (!s) {
      setError("Login session expired. Start browser login again.");
      setBusy("idle");
      return;
    }
    // CSRF check is mandatory on EVERY callback path — no exceptions.
    if (!p.state || p.state !== s.state) {
      setError("State mismatch — possible CSRF. Start again.");
      setBusy("idle");
      return;
    }
    if (p.error && !p.code) {
      setError(p.error);
      setBusy("idle");
      return;
    }
    if (!p.code) {
      setError(p.error ?? "No code in callback URL.");
      setBusy("idle");
      return;
    }
    setBusy("exchange");
    setError(null);
    try {
      const exchanged = await exchangeCode(p.code, s.verifier, s.deviceId);
      await clearBrowserLoginState();
      const session = exchanged as unknown as AuthSession;
      if (!(await acceptSession(session, ""))) return;
      onLoginRef.current({
        id: session.user.id,
        name: session.user.name ?? null,
        email: session.user.email ?? null,
      });
    } catch (e) {
      setError(friendlyExchangeError(e));
      setBusy("idle");
    }
  }

  /**
   * Shared post-login gates (§10.3/§10.4) for manual + OAuth paths.
   * Returns true when the session may proceed to onLogin. Role/id are
   * fail-closed; must-change-password shows the inline form (session NOT
   * persisted); the verified-email gate only applies when the backend
   * says emailVerificationRequired (users without email are never gated).
   */
  async function acceptSession(session: AuthSession, currentPassword: string): Promise<boolean> {
    const role = String(session.user?.role ?? "");
    if (role !== "student") {
      await clearSession();
      setError("This app is for students only.");
      setBusy("idle");
      return false;
    }
    if (!session.user?.id) {
      await clearSession();
      setError("Sign-in failed. Please try again.");
      setBusy("idle");
      return false;
    }
    if (session.user.mustChangePassword) {
      await clearSession().catch(() => undefined);
      setMustChange({ session, currentPassword });
      setBusy("idle");
      return false;
    }
    if (session.user.emailVerificationRequired && !session.user.emailVerified) {
      await clearSession();
      setError("Please verify your email in the browser first, then sign in again.");
      setBusy("idle");
      return false;
    }
    return true;
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!mustChange) return;
    const currentPassword = mustChange.currentPassword;
    if (!currentPassword) {
      setError("Enter your current (temporary) password.");
      return;
    }
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match.");
      return;
    }
    setBusy("changePassword");
    setError(null);
    try {
      await patch(
        "/auth/me/password",
        { currentPassword, newPassword },
        { token: mustChange.session.accessToken },
      );
      const session = mustChange.session;
      setMustChange(null);
      setNewPassword("");
      setConfirmPassword("");
      // Re-check the verified-email gate now that the password is changed.
      if (session.user.emailVerificationRequired && !session.user.emailVerified) {
        await clearSession().catch(() => undefined);
        setError("Password changed. Please verify your email in the browser, then sign in again.");
        setBusy("idle");
        return;
      }
      await persistAuthSession(session);
      onLogin({ id: session.user.id, name: session.user.name ?? null, email: session.user.email ?? null });
    } catch (err) {
      const apiErr = err as { code?: string; message?: string } | null;
      setError(
        typeof apiErr?.message === "string" && apiErr.message
          ? apiErr.code
            ? `${apiErr.message} (${apiErr.code})`
            : apiErr.message
          : "Password change failed. Please try again.",
      );
      setBusy("idle");
    }
  }

  // Catch deep links: cold-start (app launched by URL) + live events
  // + Windows/Linux second-instance forwards (see src-tauri/src/main.rs).
  useEffect(() => {
    let dead = false;
    const unlistens: Array<() => void> = [];
    const seen = new Set<string>();
    const handleOnce = (url: string, s: BrowserLoginState | null) => {
      if (seen.has(url)) return;
      seen.add(url);
      void handleCallback(url, s);
    };
    void readInitialDeepLink().then(async (urls) => {
      if (dead) return;
      for (const hit of urls) handleOnce(hit, pendingRef.current ?? (await readBrowserLoginState()));
    });
    const onUrl = (url: string) => {
      void (async () => handleOnce(url, pendingRef.current ?? (await readBrowserLoginState())))();
    };
    listenDeepLink(onUrl)
      .then((u) => {
        if (dead) u();
        else unlistens.push(u);
      })
      .catch(() => {
        // In plain-browser dev there is no deep-link plugin by design —
        // only surface this inside the real Tauri app.
        if (!dead && isTauriRuntime()) setError("Deep-link plugin unavailable — please sign in manually instead.");
      });
    // Second-instance argv forwarded by Rust as `single-instance` event.
    listenSingleInstance(onUrl)
      .then((u) => {
        if (dead) u();
        else unlistens.push(u);
      })
      .catch(() => {
        /* event plugin always present in Tauri; ignore outside Tauri */
      });
    // Don't hang forever on "Waiting for browser login…" — nudge a retry.
    const timer = window.setTimeout(() => {
      if (!dead) {
        // Only nudge; the listeners stay alive until Cancel.
        setError((prev) => prev ?? "Still waiting — if the browser didn't return, cancel and try again.");
      }
    }, 120_000);
    return () => {
      dead = true;
      window.clearTimeout(timer);
      for (const u of unlistens) {
        try {
          u();
        } catch {
          /* ignore */
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-once deep-link wiring; handleCallback refs are stable via pendingRef/onLoginRef
  }, []);

  async function handleBrowser() {
    if (!agreed) {
      setError("Please tick the box to agree to the Terms of Service and Privacy Policy.");
      return;
    }
    setBusy("browser");
    setError(null);
    let s: BrowserLoginState;
    let url: string;
    try {
      s = await newBrowserLoginState();
      url = await buildAuthorizeUrl(s);
    } catch {
      setError("Could not start browser login. Check connection and try again.");
      setBusy("idle");
      return;
    }
    // Sync ref immediately — a fast deep link may arrive before re-render.
    pendingRef.current = s;
    setPending(s);
    try {
      await openInBrowser(url);
      // busy stays "browser" until the callback (or cancel) resolves it.
    } catch (e) {
      void clearBrowserLoginState();
      pendingRef.current = null;
      setPending(null);
      const reason = e instanceof Error && e.message ? ` (${e.message})` : "";
      setError(`Could not open the browser. Please try again.${reason}`);
      setBusy("idle");
    }
  }

  function cancelBrowser() {
    void clearBrowserLoginState();
    pendingRef.current = null;
    setPending(null);
    setError(null);
    setBusy("idle");
  }

  async function handlePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!agreed) {
      setError("Please tick the box to agree to the Terms of Service and Privacy Policy.");
      return;
    }
    // §10.1: login is username OR email — no "@" gate. Trim + lowercase only.
    const normalizedIdentifier = normalizeIdentifier(identifier);
    if (!normalizedIdentifier || !password) {
      setError("Enter your login and password.");
      return;
    }
    setBusy("password");
    setError(null);
    try {
      const session = await login(normalizedIdentifier, password);
      if (!(await acceptSession(session, password))) return;
      onLogin({ id: session.user.id, name: session.user.name ?? null, email: session.user.email ?? null });
    } catch (err) {
      const apiErr = err as { code?: string; message?: string; status?: number } | null;
      const base =
        typeof apiErr?.message === "string" && apiErr.message
          ? apiErr.code
            ? `${apiErr.message} (${apiErr.code})`
            : apiErr.message
          : err instanceof Error
            ? err.message
            : "Login failed. Check email/password.";
      // On a credentials rejection show the exact address that was tried, so a
      // typo is visible instead of a mystery 401.
      const msg =
        apiErr?.status === 401 ? `${base} — tried «${normalizedIdentifier}».` : base;
      setError(msg);
      setBusy("idle");
    }
  }

  // OAuth flow is active (a browser round-trip is in flight or finishing).
  const oauthActive = busy === "browser" || busy === "exchange";
  const pwBusy = busy === "password" || busy === "exchange";

  return (
    <section className="mx-auto w-full">
      {isApiMisconfigured() && (
        <p
          role="alert"
          className="mb-3 rounded-2xl border border-danger-border bg-danger-bg px-4 py-3 text-xs leading-relaxed text-danger"
        >
          This app was built without a backend address and points at localhost ({API_BASE_URL}).
          You will not be able to sign in — ask your administrator for a correct install.
        </p>
      )}
      {/* Website auth card: paper, 2px ink border, hard offset shadow */}
      <div className="card card-ink bg-surface p-7 shadow-[7px_7px_0_#0a1030] sm:p-10">
        <img src="/brand/proficio-mark-blue.svg" alt="Proficio" className="h-10 w-10 shrink-0" draggable={false} />

        {mustChange ? (
          <div key="change-password" className="animate-view">
            <h2 className="mt-8 text-2xl font-bold tracking-tight text-fg">Change your password</h2>
            <p className="mt-1.5 text-sm text-fg-muted">
              You signed in with a temporary password from your centre. Set a new password to continue.
            </p>
            <form onSubmit={handleChangePassword} className="mt-6 space-y-3">
              <div>
                <label htmlFor="change-current" className="sr-only">Current password</label>
                <input
                  id="change-current"
                  type="password"
                  value={mustChange.currentPassword}
                  onChange={(e) => setMustChange({ ...mustChange, currentPassword: e.target.value })}
                  placeholder="Current (temporary) password"
                  autoComplete="current-password"
                  aria-label="Current password"
                  disabled={busy === "changePassword"}
                  className="field h-[52px] w-full px-4 text-[15px] disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="change-new" className="sr-only">New password</label>
                <input
                  id="change-new"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (min. 8 characters)"
                  autoComplete="new-password"
                  aria-label="New password"
                  disabled={busy === "changePassword"}
                  className="field h-[52px] w-full px-4 text-[15px] disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="change-confirm" className="sr-only">Confirm new password</label>
                <input
                  id="change-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  autoComplete="new-password"
                  aria-label="Confirm new password"
                  disabled={busy === "changePassword"}
                  className="field h-[52px] w-full px-4 text-[15px] disabled:opacity-60"
                />
              </div>
              {error && <InlineError message={error} />}
              <div className="pt-1">
                <button
                  type="submit"
                  disabled={busy === "changePassword"}
                  className="btn-brand flex h-[52px] w-full items-center justify-center gap-2 px-4 text-[15px] font-semibold disabled:opacity-60"
                >
                  {busy === "changePassword" ? "Changing…" : "Change password & continue"}
                </button>
              </div>
            </form>
          </div>
        ) : mode === "oauth" ? (
          <div key="oauth" className="animate-view">
            <h2 className="mt-8 text-3xl font-extrabold leading-[1.1] tracking-[-0.04em] text-fg sm:text-4xl">
              Log in <span className="text-brand">to&nbsp;continue</span>
            </h2>
            <p className="mt-2 text-sm text-fg-muted">Open the link in your browser to sign in.</p>

            {oauthActive ? (
              <div className="mt-6">
                {busy === "exchange" ? (
                  <p className="flex items-center gap-2.5 text-[13px] font-medium text-success" role="status">
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-success-bg ring-1 ring-success-border">
                      <Icon size={12}>
                        <path d="M20 6 9 17l-5-5" />
                      </Icon>
                    </span>
                    Login successful
                  </p>
                ) : (
                  <p className="flex items-center gap-2.5 text-[13px] text-fg-muted" role="status">
                    <span className="relative flex h-2 w-2">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand opacity-60" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-brand" />
                    </span>
                    Continue in your browser
                  </p>
                )}

                {error && <InlineError message={error} />}

                <button
                  type="button"
                  onClick={cancelBrowser}
                  className="mt-4 w-full text-center text-xs text-fg-subtle transition hover:text-fg-muted"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="mt-6">
                <div className="mb-4">
                  <LegalConsent checked={agreed} onToggle={handleToggleAgreed} onOpen={setLegalSection} />
                </div>
                <button
                  type="button"
                  onClick={() => void handleBrowser()}
                  disabled={busy !== "idle" || !agreed}
                  className="btn-brand flex h-[54px] w-full items-center justify-center gap-2 px-4 text-[15px] font-semibold disabled:opacity-60"
                >
                  <Icon size={17}>
                    <circle cx="12" cy="12" r="10" />
                    <path d="M2 12h20" />
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                  </Icon>
                  Continue in browser
                  <Icon size={16}>
                    <path d="M5 12h14" />
                    <path d="m12 5 7 7-7 7" />
                  </Icon>
                </button>
                {error && <InlineError message={error} />}
              </div>
            )}

            <div className="mt-8 text-center">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode("manual");
                }}
                className="text-[13px] font-medium text-fg-subtle transition hover:text-brand"
              >
                Sign in manually →
              </button>
            </div>
          </div>
        ) : (
          <div key="manual" className="animate-view">
            <button
              type="button"
              onClick={() => {
                if (pwBusy) return;
                setError(null);
                setMode("oauth");
              }}
              className="mt-8 inline-flex items-center gap-1.5 text-[13px] font-medium text-fg-subtle transition hover:text-fg"
            >
              <Icon size={15}>
                <path d="m12 19-7-7 7-7" />
                <path d="M19 12H5" />
              </Icon>
              Back
            </button>
            <h2 className="mt-3 text-2xl font-bold tracking-tight text-fg">Login manually</h2>
            <p className="mt-1.5 text-sm text-fg-muted">Enter your account details.</p>

            <form onSubmit={handlePassword} className="mt-6 space-y-3">
              <div className="relative">
                <label htmlFor="login-identifier" className="sr-only">Login</label>
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-subtle">
                  <Icon>
                    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                    <path d="m22 7-10 6L2 7" />
                  </Icon>
                </span>
                <input
                  id="login-identifier"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Login or email"
                  autoComplete="username"
                  aria-label="Login"
                  disabled={pwBusy}
                  className="field h-[52px] w-full pl-10 pr-4 text-[15px] disabled:opacity-60"
                />
              </div>
              <div className="relative">
                <label htmlFor="login-password" className="sr-only">Password</label>
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-subtle">
                  <Icon>
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </Icon>
                </span>
                <input
                  id="login-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  type={showPw ? "text" : "password"}
                  autoComplete="current-password"
                  aria-label="Password"
                  disabled={pwBusy}
                  className="field h-[52px] w-full pl-10 pr-12 text-[15px] disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  title={showPw ? "Hide password" : "Show password"}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  aria-pressed={showPw}
                  className="absolute right-1.5 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-fg-subtle transition hover:bg-bg-subtle hover:text-fg"
                >
                  {showPw ? (
                    <Icon>
                      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                      <line x1="2" x2="22" y1="2" y2="22" />
                    </Icon>
                  ) : (
                    <Icon>
                      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </Icon>
                  )}
                </button>
              </div>

              {error && <InlineError message={error} />}

              <LegalConsent checked={agreed} onToggle={handleToggleAgreed} onOpen={setLegalSection} />

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={pwBusy || !agreed}
                  className="btn-brand flex h-[52px] w-full items-center justify-center gap-2 px-4 text-[15px] font-semibold disabled:opacity-60"
                >
                  {pwBusy ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin rounded-full border-2 border-fg/25 border-t-fg"
                      />
                      Signing in…
                    </>
                  ) : (
                    <>
                      Sign in
                      <Icon size={16}>
                        <path d="M5 12h14" />
                        <path d="m12 5 7 7-7 7" />
                      </Icon>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
      <LegalModal
        section={legalSection}
        onClose={() => setLegalSection(null)}
        onSection={setLegalSection}
      />
    </section>
  );
}

type LegalSection = "terms" | "privacy";

const TERMS_DOC: ReadonlyArray<readonly [string, string]> = [
  [
    "Your account",
    "Proficio Exam is for students of centres that use Proficio. Keep your sign-in details private — you are responsible for activity under your account. Tell your centre as soon as you suspect misuse.",
  ],
  [
    "Exams and integrity",
    "Exam timers and deadlines are set by the server. Answer every exam with your own work; use external aids only where the exam instructions explicitly allow them. Your teachers may review your answers, speaking recordings and any integrity events your centre's policy records when grading. Attempting to tamper with the app, timers or submissions may invalidate your results.",
  ],
  [
    "Your submissions",
    "Answers and recordings you submit are stored on Proficio servers so your centre can grade them and show your results. They remain yours; you give your centre permission to use them for teaching and assessment.",
  ],
  [
    "The app and updates",
    "Proficio Exam may update automatically so that exams run consistently for everyone. Exam rules themselves are set by your centre.",
  ],
  [
    "Availability",
    "We work to keep the service available, but exams depend on your connection and your centre's systems. If something fails mid-exam, answers queued on this device are kept locally and synced when possible.",
  ],
];

const PRIVACY_DOC: ReadonlyArray<readonly [string, string]> = [
  [
    "What we collect",
    "Account data (name, email), exam data (answers, speaking recordings, scores, timestamps), a device identifier used to keep you signed in, and technical data such as the app version and diagnostic logs stored on this device.",
  ],
  [
    "Why we use it",
    "To sign you in, deliver and grade exams, build your results history, protect exam integrity, and fix problems or provide support.",
  ],
  [
    "Who sees it",
    "Your teachers and administrators at your centre. We do not sell personal data.",
  ],
  [
    "Storage and retention",
    "Your data is stored on Proficio servers; your sign-in session is kept on this device only. Data is retained according to your centre's policy.",
  ],
  [
    "Your rights",
    "You may ask your centre at any time to see, correct or delete your personal data. Withdrawing consent may prevent you from taking exams in this app.",
  ],
];

/**
 * Consent tick-box: the student explicitly agrees to the Terms of Service
 * and Privacy Policy (readable in-app via LegalModal) before either
 * sign-in path unlocks. Acceptance of LEGAL_VERSION is remembered on
 * this device; bumping the version re-asks.
 */
function LegalConsent({
  checked,
  onToggle,
  onOpen,
}: {
  checked: boolean;
  onToggle: (next: boolean) => void;
  onOpen: (section: LegalSection) => void;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label="Agree to the Terms of Service and Privacy Policy"
        onClick={() => onToggle(!checked)}
        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-[6px] border-2 border-fg transition ${
          checked ? "bg-fg" : "bg-surface hover:bg-surface-hover"
        }`}
      >
        {checked && (
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-highlight"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        )}
      </button>
      <p className="text-left text-[12.5px] leading-relaxed text-fg-muted">
        I agree to the{" "}
        <button
          type="button"
          onClick={() => onOpen("terms")}
          className="font-semibold text-brand underline decoration-brand/40 underline-offset-2 transition hover:text-brand-hover"
        >
          Terms of Service
        </button>{" "}
        and{" "}
        <button
          type="button"
          onClick={() => onOpen("privacy")}
          className="font-semibold text-brand underline decoration-brand/40 underline-offset-2 transition hover:text-brand-hover"
        >
          Privacy Policy
        </button>
        , and understand my exam activity is processed to run and grade my exams.
      </p>
    </div>
  );
}

/** Readable legal documents — in-app modal, switchable Terms/Privacy tabs. */
function LegalModal({
  section,
  onClose,
  onSection,
}: {
  section: LegalSection | null;
  onClose: () => void;
  onSection: (section: LegalSection) => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!section) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [section, onClose]);

  if (!section) return null;
  const doc = section === "terms" ? TERMS_DOC : PRIVACY_DOC;
  const title = section === "terms" ? "Terms of Service" : "Privacy Policy";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-title"
    >
      <div className="absolute inset-0 bg-fg/40" aria-hidden="true" onClick={onClose} />
      <div className="card card-ink relative flex max-h-[84vh] w-full max-w-[560px] flex-col bg-surface shadow-[6px_6px_0_rgba(10,16,48,0.9)]">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
          <h2 id="legal-title" className="text-base font-bold tracking-tight text-fg">
            {title}
          </h2>
          <div className="flex rounded-full border-2 border-fg p-0.5" role="tablist" aria-label="Legal documents">
            {(["terms", "privacy"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={section === s}
                onClick={() => onSection(s)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  section === s ? "bg-fg text-surface" : "text-fg-muted hover:text-fg"
                }`}
              >
                {s === "terms" ? "Terms" : "Privacy"}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-fg-subtle">
            Proficio Exam · Version 1.0
          </p>
          {doc.map(([heading, body]) => (
            <div key={heading} className="mt-4 first:mt-3">
              <h3 className="mb-1.5 text-sm font-bold text-fg">{heading}</h3>
              <p className="text-[13px] leading-relaxed text-fg-muted">{body}</p>
            </div>
          ))}
        </div>
        <div className="shrink-0 border-t border-border px-6 py-4">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="btn-brand w-full px-4 py-2.5 text-sm font-bold"
          >
            I understand
          </button>
        </div>
      </div>
    </div>
  );
}

function Icon({ children, size = 16 }: { children: React.ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="mt-3 flex items-start gap-2 rounded-xl border border-danger-border bg-danger-bg px-3 py-2 text-xs leading-relaxed text-danger"
    >
      <span className="mt-px shrink-0">
        <Icon size={14}>
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </Icon>
      </span>
      <span>{message}</span>
    </p>
  );
}

function friendlyExchangeError(e: unknown): string {
  const code =
    typeof e === "object" && e !== null
      ? ((e as { code?: unknown }).code as string | undefined)
      : undefined;
  const message =
    typeof e === "object" && e !== null
      ? ((e as { message?: unknown }).message as string | undefined)
      : undefined;
  const status =
    typeof e === "object" && e !== null
      ? ((e as { status?: unknown }).status as number | undefined)
      : undefined;
  if (status === 404 || code === "HTTP_404") {
    return "Browser sign-in is unavailable right now. Please sign in with email and password instead.";
  }
  if (code === "INVALID_DESKTOP_CODE") return "Invalid code. Start browser login again.";
  if (code === "INVALID_REDIRECT") return "App/Server redirect mismatch. Update both to proficio-exam://auth/callback.";
  if (code === "DESKTOP_CODE_EXPIRED") return "Code expired (5 min). Start browser login again.";
  if (code === "DESKTOP_CODE_USED") return "Code already used. Start browser login again.";
  if (code === "DEVICE_MISMATCH") return "Code was created for another device. Start again on this device.";
  if (code === "INVALID_VERIFIER") return "Security check failed. Start browser login again.";
  if (code === "NOT_A_STUDENT") return "This app is for students only.";
  if (code === "USER_DEACTIVATED") return "Account blocked. Contact administration.";
  if (typeof message === "string" && message && code) return `${message} (${code})`;
  if (e instanceof Error && e.message) return e.message;
  return "Code exchange failed. Check connection and try again.";
}
