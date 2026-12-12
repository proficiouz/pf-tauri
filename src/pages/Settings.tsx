import { useState } from "react";
import pkg from "../../package.json";
import { API_BASE_URL, isApiMisconfigured, isLoopbackUrl, isProdBuild, me } from "@/lib/api";
import { getConfirmBeforeSubmit, setConfirmBeforeSubmit } from "@/lib/exam-prefs";
import Toggle from "@/components/Toggle";

type Props = {
  studentName: string | null;
  studentEmail: string | null;
  onLogout: () => void;
};

/**
 * Student settings — only controls that really work in this client.
 * No backend/API/technical details: this is an exam app, not a control panel.
 */
export default function Settings({ studentName, studentEmail, onLogout }: Props) {
  const [confirmSubmit, setConfirmSubmit] = useState(() => getConfirmBeforeSubmit());
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testOk, setTestOk] = useState(false);
  const initial = ((studentName ?? "?").trim().charAt(0).toUpperCase() || "?");

  function handleConfirmToggle(next: boolean) {
    setConfirmSubmit(next);
    setConfirmBeforeSubmit(next);
  }

  /** Connection test: authenticated GET /auth/me with timing. */
  async function testConnection() {
    setTesting(true);
    setTestResult(null);
    const t0 = performance.now();
    try {
      const profile = await me();
      const ms = Math.round(performance.now() - t0);
      const role = typeof profile?.user?.role === "string" ? profile.user.role : "?";
      setTestOk(true);
      setTestResult(`OK ${ms}ms · signed in (${role}) · ${API_BASE_URL}`);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown; status?: unknown };
      const code = typeof err?.code === "string" ? err.code : "ERROR";
      const status = typeof err?.status === "number" ? ` [${err.status}]` : "";
      const msg = typeof err?.message === "string" && err.message ? err.message : "Request failed";
      setTestOk(false);
      setTestResult(`${code}${status}: ${msg} · ${API_BASE_URL}`);
    } finally {
      setTesting(false);
    }
  }

  return (
    <section>
      <h1 className="text-xl font-bold tracking-tight">Settings</h1>
      <p className="mt-1 text-sm text-fg-muted">Your exam preferences and account.</p>

      <div className="mt-4 grid items-start gap-3 xl:grid-cols-2">
        {/* Exam experience — every control below is wired to real behavior */}
        <div className="card rounded-2xl p-5">
          <h2 className="text-sm font-bold text-fg">Exam experience</h2>
          <div className="mt-3 flex items-center gap-3 rounded-xl bg-bg-subtle px-3.5 py-3 ring-1 ring-border">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-fg">Confirm before submitting</p>
              <p className="mt-0.5 text-xs leading-relaxed text-fg-subtle">
                {confirmSubmit
                  ? "The app asks you to confirm before an exam is submitted."
                  : "Exams submit immediately with no confirmation step."}
              </p>
            </div>
            <Toggle checked={confirmSubmit} onChange={handleConfirmToggle} label="Confirm before submitting" />
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-fg-subtle">
            Answers save automatically while you work — this only controls the final submit step.
          </p>
        </div>

        {/* Account — real signed-in student data */}
        <div className="card rounded-2xl p-5">
          <h2 className="text-sm font-bold text-fg">Account</h2>
          <div className="mt-3 flex items-center gap-3 rounded-xl bg-bg-subtle px-3.5 py-3 ring-1 ring-border">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-subtle text-sm font-bold text-brand-subtle-fg ring-1 ring-border">
              {initial}
            </span>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-fg">
                {studentName ?? "Student"}
              </p>
              {studentEmail && (
                <p className="mt-0.5 font-mono text-[11px] text-fg-subtle">{studentEmail}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="btn-ghost mt-3 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-danger hover:text-danger"
          >
            Log out
          </button>
        </div>

        {/* Connection — which backend this client talks to */}
        <div className="card rounded-2xl p-5">
          <h2 className="text-sm font-bold text-fg">Connection</h2>
          <div className="mt-3 rounded-xl bg-bg-subtle px-3.5 py-3 ring-1 ring-border">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Backend API</p>
            <p className="mt-1 break-all font-mono text-xs text-fg-muted">{API_BASE_URL}</p>
            <p className="mt-1 font-mono text-[11px] text-fg-subtle">
              {isProdBuild() ? "production build" : "dev build"}
              {isLoopbackUrl(API_BASE_URL) ? " · loopback" : " · remote"}
            </p>
          </div>
          {isApiMisconfigured() && (
            <p role="alert" className="mt-2 rounded-xl border border-danger-border bg-danger-bg px-3 py-2 text-xs leading-relaxed text-danger">
              This installed app points at localhost, so it cannot reach the real backend.
              Tell your administrator — the app needs a production build with the backend URL.
            </p>
          )}
          <button
            type="button"
            onClick={() => void testConnection()}
            disabled={testing}
            className="btn-ghost mt-3 w-full rounded-xl px-4 py-2.5 text-sm font-medium text-fg disabled:opacity-50"
          >
            {testing ? "Testing…" : "Test connection"}
          </button>
          {testResult && (
            <p className={`mt-2 rounded-xl px-3 py-2 font-mono text-[11px] leading-relaxed ring-1 ${testOk ? "bg-brand-subtle text-brand-subtle-fg ring-brand/30" : "bg-danger-bg text-danger ring-danger-border"}`}>
              {testResult}
            </p>
          )}
        </div>

        {/* About — non-technical product info only */}
        <div className="card rounded-2xl p-5 xl:col-span-2">
          <div className="flex flex-wrap items-center gap-3">
            <img src="/brand/proficio-mark-blue.svg" alt="" className="h-11 w-11 shrink-0" draggable={false} />
            <div className="min-w-0">
              <p className="text-sm font-bold text-fg">Proficio Exam</p>
              <p className="font-mono text-[11px] text-fg-subtle">Version {pkg.version}</p>
            </div>
          </div>
          <p className="mt-3 max-w-2xl text-xs leading-relaxed text-fg-subtle">
            Your IELTS exam application. Take assigned listening, reading, writing and
            speaking exams, track your scores in History, and stay online during exams
            so your answers sync safely.
          </p>
        </div>
      </div>
    </section>
  );
}
