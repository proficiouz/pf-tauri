import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
// Route-split: heavy screens (exam runners) load on demand so the initial
// bundle stays lean on lab hardware.
const Login = lazy(() => import("@/pages/Login"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Exams = lazy(() => import("@/pages/Exams"));
const History = lazy(() => import("@/pages/History"));
const Profile = lazy(() => import("@/pages/Profile"));
const Settings = lazy(() => import("@/pages/Settings"));
const TestRunner = lazy(() => import("@/pages/TestRunner"));
const MockSectionPicker = lazy(() => import("@/pages/MockSectionPicker"));
const MockExam = lazy(() => import("@/pages/MockExam"));
const Result = lazy(() => import("@/pages/Result"));
const BootSplash = lazy(() => import("@/components/BootSplash"));
import Sidebar from "@/components/Sidebar";
import UpdateNotifier from "@/components/UpdateNotifier";
import ExitConfirmModal from "@/components/ExitConfirmModal";
import ConfirmModal from "@/components/ConfirmModal";
import ErrorBoundary from "@/components/ErrorBoundary";
import ReauthModal from "@/components/ReauthModal";
import { checkForUpdate, getDismissedVersion, type UpdateInfo } from "@/lib/version";
import CrashRecovery from "@/components/CrashRecovery";
import { logout } from "@/lib/api";
import { useSessionStore } from "@/lib/session-store";
import type { StartResult, TestListItem } from "@/lib/tests";
import type {
  MockExamListItem,
  MockShapedSection,
  MockStartResult,
  MockSubmitResult,
} from "@/lib/mocks";

export type Route =
  | "login"
  | "dashboard"
  | "exams"
  | "history"
  | "profile"
  | "settings"
  | "runner"
  | "mockSections"
  | "mockRunner"
  | "result";

export interface Student {
  id: string;
  name: string | null;
  email: string | null;
}

const TITLES: Record<Exclude<Route, "login">, string> = {
  dashboard: "Dashboard",
  exams: "Exams",
  history: "History",
  profile: "Profile",
  settings: "Settings",
  runner: "Exam runner",
  mockSections: "Choose section",
  mockRunner: "Mock runner",
  result: "Result",
};

function OnlineDot() {
  const [online, setOnline] = useState(
    () => (typeof navigator === "undefined" ? true : navigator.onLine),
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-border bg-surface px-3 py-1 text-[11px] font-medium text-fg-muted">
      <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-success" : "bg-danger"}`} />
      {online ? "Online" : "Offline"}
    </span>
  );
}

/** Website Skeleton idiom (shimmer bars) — shown while a lazy route loads. */
function RouteFallback() {
  return (
    <div className="space-y-3" aria-label="Loading" role="status">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card animate-pulse rounded-3xl p-5">
          <div className="h-4 w-1/2 rounded-lg bg-border/50" />
          <div className="mt-2 h-3 w-1/4 rounded-lg bg-border/50" />
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const [route, setRoute] = useState<Route>("login");
  const [student, setStudent] = useState<Student | null>(null);
  const [activeTest, setActiveTest] = useState<TestListItem | null>(null);
  const [activeStart, setActiveStart] = useState<StartResult | null>(null);
  const [lastScore, setLastScore] = useState<{ autoScore: number | null } | null>(null);
  // Mock (IELTS) section-by-section flow — parallel to the tests flow.
  const [activeMock, setActiveMock] = useState<MockExamListItem | null>(null);
  const [activeMockStart, setActiveMockStart] = useState<MockStartResult | null>(null);
  const [activeMockSection, setActiveMockSection] = useState<MockShapedSection | null>(null);
  const [lastMockResult, setLastMockResult] = useState<(MockSubmitResult & { skill: MockShapedSection["skill"] }) | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  // Persisted like the website sidebar (pf-sidebar-collapsed).
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("pf-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [stats, setStats] = useState<{
    attempts: number;
    completed: number;
    avgScore: number | null;
  } | null>(null);
  // Short brand intro (presentational only — timer-driven, never tied to
  // network speed). The real UI renders underneath from the first frame;
  // the splash exits at ~1.15s and unmounts at 1.45s.
  const [introLeaving, setIntroLeaving] = useState(false);
  const [introDone, setIntroDone] = useState(false);
  useEffect(() => {
    const reduce =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const leaveAt = reduce ? 150 : 1150;
    const goneAt = reduce ? 350 : 1450;
    const t1 = window.setTimeout(() => setIntroLeaving(true), leaveAt);
    const t2 = window.setTimeout(() => setIntroDone(true), goneAt);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, []);
  const showSplash = !introDone;
  // Update toast: checked once per login, a beat after the intro finishes.
  // Silent on failure — a failed check must never disturb the student.
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const updateChecked = useRef(false);
  useEffect(() => {
    if (!student || updateChecked.current) return;
    updateChecked.current = true;
    const t = window.setTimeout(() => {
      void (async () => {
        const info = await checkForUpdate();
        if (info && getDismissedVersion() !== info.latest) setUpdate(info);
      })();
    }, 3000);
    return () => window.clearTimeout(t);
  }, [student]);

  // Single session store drives auth UI. The store renders the cached profile
  // immediately and revalidates in the background — a network failure never
  // sends the student to the login screen while tokens exist.
  useEffect(() => {
    let dead = false;
    const applySession = (status: string, profile: { id: string; name?: string | null; email?: string | null; role?: string } | null) => {
      if (dead) return;
      if (status !== "ready" || !profile?.id) {
        if (status === "logged-out") {
          setStudent(null);
          setRoute("login");
        }
        return;
      }
      setStudent({
        id: profile.id,
        name: typeof profile.name === "string" ? profile.name : null,
        email: typeof profile.email === "string" ? profile.email : null,
      });
      setRoute((r) => (r === "login" ? "dashboard" : r));
    };
    const unsub = useSessionStore.subscribe((s) => applySession(s.status, s.profile));
    const cur = useSessionStore.getState();
    applySession(cur.status, cur.profile);
    void cur.initialize();
    return () => {
      dead = true;
      unsub();
    };
  }, []);

  const navigate = (next: Route) => setRoute(next);

  // Mid-exam re-login: definitive auth failures dispatch
  // `exam:reauth-required` — show the modal over the attempt, never navigate.
  const [showReauth, setShowReauth] = useState(false);
  const routeRef = useRef<Route>("login");
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  useEffect(() => {
    const onReauth = () => {
      const r = routeRef.current;
      if (r === "runner" || r === "mockSections" || r === "mockRunner") {
        setShowReauth(true);
      }
    };
    window.addEventListener("exam:reauth-required", onReauth);
    return () => window.removeEventListener("exam:reauth-required", onReauth);
  }, []);

  const handleStartExam = (test: TestListItem, start: StartResult) => {
    setActiveTest(test);
    setActiveStart(start);
    setLastScore(null);
    setRoute("runner");
  };

  const handleFinishExam = (score: { autoScore: number | null }) => {
    setLastScore(score);
    setLastMockResult(null);
    setHistoryKey((k) => k + 1);
    setRoute("result");
  };

  const handleStartMock = (mock: MockExamListItem, start: MockStartResult) => {
    setActiveMock(mock);
    setActiveMockStart(start);
    setActiveMockSection(start.flowMode === 'full_test' ? start.exam.sections.find((s) => s.skill === start.currentSkill) ?? null : null);
    setLastMockResult(null);
    setLastScore(null);
    setRoute(start.flowMode === 'full_test' ? 'mockRunner' : 'mockSections');
  };

  const handleFinishMock = (result: MockSubmitResult) => {
    if (!activeMockSection) return;
    setLastMockResult({ ...result, skill: activeMockSection.skill });
    setLastScore(null);
    setHistoryKey((k) => k + 1);
    setRoute("result");
  };

  const handleBackToExams = () => {
    setActiveTest(null);
    setActiveStart(null);
    setActiveMock(null);
    setActiveMockStart(null);
    setActiveMockSection(null);
    setRoute("exams");
  };

  const handleExitExam = () => {
    setShowExitConfirm(true);
  };
  const handleConfirmExit = () => {
    setShowExitConfirm(false);
    handleBackToExams();
  };
  const handleCancelExit = () => {
    setShowExitConfirm(false);
  };

  const handleLogin = (s: Student) => {
    setStudent(s);
    setRoute("dashboard");
  };

  const handleLogout = () => {
    setShowLogoutConfirm(true);
  };

  const handleConfirmLogout = async () => {
    setShowLogoutConfirm(false);
    // logout() revokes server-side and wipes locally; the store subscription
    // flips the UI back to login.
    await logout().catch(() => undefined);
    setStudent(null);
    setActiveTest(null);
    setActiveStart(null);
    setActiveMock(null);
    setActiveMockStart(null);
    setActiveMockSection(null);
    setLastMockResult(null);
    setStats(null);
    setUpdate(null);
    setRoute("login");
  };

  // Student-only gate: force login when unauthenticated.
  const activeRoute: Route = student ? route : "login";
  // Focused exam screens hide the sidebar + topbar so lockdown stays distraction-free.
  const examActive =
    activeRoute === "runner" ||
    activeRoute === "mockSections" ||
    activeRoute === "mockRunner";
  const showChrome = student !== null && !examActive;
  const resultMax = activeStart
    ? activeStart.questions.reduce((s, q) => s + (q.maxScore ?? 0), 0)
    : null;

  // Auth screen: website auth shell — periwinkle field, story panel left,
  // sign-in card right. Rendered immediately so the timed intro reveals the
  // real app fast; a completed session restore flips to the dashboard itself.
  if (activeRoute === "login") {
    return (
      <>
        <div className="flex h-screen flex-col overflow-hidden bg-bg text-fg">
          <header className="mx-auto flex h-16 w-full max-w-[1560px] shrink-0 items-center justify-between px-[clamp(20px,5.6vw,88px)]">
            <span className="text-2xl font-extrabold tracking-tight">
              Proficio<span className="text-highlight">.</span>
            </span>
            <span className="hidden items-center gap-1.5 text-sm font-medium text-fg-muted sm:inline-flex">
              Student exam client
            </span>
          </header>

          <main className="mx-auto grid w-full max-w-[1560px] flex-1 items-center gap-12 overflow-y-auto px-[clamp(20px,5.6vw,88px)] pb-10 lg:grid-cols-[1.1fr_1fr] lg:gap-20 lg:overflow-hidden">
            {/* Story panel — mirrors website (auth) layout; hidden on narrow windows */}
            <section className="hidden max-w-2xl lg:block" aria-hidden="true">
              <p className="flex items-center gap-2.5 text-xs font-semibold uppercase tracking-[0.1em] text-fg">
                <span className="size-2 rounded-full bg-current" />
                Your next chapter starts here
              </p>
              <h2 className="mt-6 text-5xl font-extrabold leading-[1.02] tracking-[-0.06em] xl:text-7xl">
                Small steps. Bigger possibilities<span className="text-highlight">.</span>
              </h2>
              <p className="mt-6 max-w-md text-lg leading-relaxed text-fg-muted">
                Your lessons, practice and achievements, together in one place. Learn at
                your pace and move forward every day.
              </p>
              <div className="mt-10 flex max-w-md items-end gap-2">
                {["A1", "A2", "B1", "B2", "C1"].map((level, i) => (
                  <div
                    key={level}
                    className={`animate-rise flex flex-1 items-end justify-center rounded-[18px_18px_6px_6px] border-2 border-fg pb-3.5 text-sm font-bold ${
                      i === 2 ? "bg-[#faf9f6]" : i === 4 ? "bg-highlight" : ""
                    }`}
                    style={{ height: `${64 + i * 23}px`, animationDelay: `${i * 110}ms` }}
                  >
                    {level}
                  </div>
                ))}
              </div>
              <ul className="mt-8 hidden space-y-3 text-sm font-medium xl:block">
                {[
                  "Courses that match your ambitions",
                  "Track every step of your progress",
                  "Grow with teachers by your side",
                ].map((benefit) => (
                  <li key={benefit} className="flex items-center gap-3">
                    <span className="flex size-5 items-center justify-center rounded-full bg-fg text-bg">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                    </span>
                    {benefit}
                  </li>
                ))}
              </ul>
            </section>

            <div className="mx-auto w-full max-w-lg">
              <ErrorBoundary>
                <Suspense fallback={<RouteFallback />}>
                  <Login onLogin={handleLogin} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </main>

          <footer className="mx-auto flex w-full max-w-[1560px] shrink-0 flex-wrap justify-between gap-3 px-[clamp(20px,5.6vw,88px)] py-5 text-xs text-fg-muted">
            <p>© {new Date().getFullYear()} Proficio</p>
          </footer>
        </div>
        {showSplash && (
          <Suspense fallback={null}>
            <BootSplash exiting={introLeaving} />
          </Suspense>
        )}
        <CrashRecovery />
      </>
    );
  }

  return (
    <>
    <div className="flex h-screen overflow-hidden bg-bg text-fg">
      {showChrome && (
        <Sidebar
          route={activeRoute}
          collapsed={sidebarCollapsed}
          onToggle={() =>
            setSidebarCollapsed((v) => {
              const next = !v;
              try {
                localStorage.setItem("pf-sidebar-collapsed", next ? "1" : "0");
              } catch {
                /* private mode — session-only smoke */
              }
              return next;
            })
          }
          onNavigate={navigate}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {showChrome && (
          <div className="flex h-16 shrink-0 items-center gap-3 border-b-2 border-fg/15 bg-bg px-6 backdrop-blur 2xl:px-10">
            <h1 className="truncate text-base font-semibold text-fg">{TITLES[activeRoute]}</h1>
            <div className="ml-auto">
              <OnlineDot />
            </div>
          </div>
        )}

        {examActive ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 flex-col">
                <ErrorBoundary resetKey={activeRoute}>
                <Suspense fallback={<RouteFallback />}>
                  {activeRoute === "runner" && activeTest && activeStart && (
                    <TestRunner
                      test={activeTest}
                      start={activeStart}
                      studentName={student?.name ?? null}
                      onExit={handleExitExam}
                      onFinish={handleFinishExam}
                    />
                  )}
                  {activeRoute === "mockSections" && activeMockStart && (
                    <MockSectionPicker
                      start={activeMockStart}
                      onPick={(section) => {
                        setActiveMockSection(section);
                        navigate("mockRunner");
                      }}
                      onBack={handleBackToExams}
                    />
                  )}
                  {activeRoute === "mockRunner" && activeMockStart && activeMockSection && (
                    <MockExam
                      key={`${activeMockStart.attemptId}:${activeMockSection.skill}`}
                      start={activeMockStart}
                      section={activeMockSection}
                      studentName={student?.name ?? null}
                      onExit={handleExitExam}
                      onBackToSections={() => navigate("mockSections")}
                      onFinish={handleFinishMock}
                      onAdvance={(next) => { setActiveMockStart(next); setActiveMockSection(next.exam.sections.find((s) => s.skill === next.currentSkill) ?? null); }}
                    />
                  )}
                </Suspense>
                </ErrorBoundary>
              </div>
            </main>
          </div>
        ) : (
          <main className="app-main min-h-0 flex-1 overflow-y-auto px-6 pb-8 pt-6 2xl:px-10">
            <motion.div
              key={activeRoute + (activeRoute === "result" ? historyKey : "")}
              className="mx-auto w-full max-w-[1600px]"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
            >
              <ErrorBoundary resetKey={activeRoute}>
              <Suspense fallback={<RouteFallback />}>
              {activeRoute === "dashboard" && (
                <Dashboard
                  studentName={student?.name ?? null}
                  onNavigate={navigate}
                  onStart={handleStartExam}
                />
              )}
              {activeRoute === "exams" && (
                <Exams
                  studentName={student?.name ?? null}
                  onStart={handleStartExam}
                  onStartMock={handleStartMock}
                />
              )}
              {activeRoute === "history" && (
                <History refreshKey={historyKey} onStats={setStats} />
              )}
              {activeRoute === "profile" && (
                <Profile
                  name={student?.name ?? null}
                  email={student?.email ?? null}
                  stats={stats}
                  onLogout={() => void handleLogout()}
                />
              )}
              {activeRoute === "settings" && (
                <Settings
                  studentName={student?.name ?? null}
                  studentEmail={student?.email ?? null}
                  onLogout={() => void handleLogout()}
                />
              )}
              {activeRoute === "result" && (
                <Result
                  testTitle={activeMock?.title ?? activeTest?.title ?? null}
                  autoScore={lastScore?.autoScore ?? null}
                  maxScore={resultMax}
                  attemptId={lastMockResult ? null : (activeStart?.attemptId ?? null)}
                  mock={
                    lastMockResult
                      ? {
                          skill: lastMockResult.skill,
                          status: lastMockResult.status,
                          sectionBands: lastMockResult.sectionBands,
                          overallBand: lastMockResult.overallBand,
                          cefrLevel: lastMockResult.cefrLevel,
                        }
                      : null
                  }
                  onBack={lastMockResult ? () => navigate("mockSections") : handleBackToExams}
                  onHistory={() => navigate("history")}
                />
              )}
              </Suspense>
              </ErrorBoundary>
            </motion.div>
          </main>
        )}
      </div>
    </div>
    {update && <UpdateNotifier update={update} onClose={() => setUpdate(null)} deferInstall={examActive} />}
    {showSplash && (
      <Suspense fallback={null}>
        <BootSplash exiting={introLeaving} />
      </Suspense>
    )}
    <ExitConfirmModal open={showExitConfirm} onCancel={handleCancelExit} onConfirm={handleConfirmExit} />
    <ConfirmModal
      open={showLogoutConfirm}
      title="Log out?"
      description="Log out of Proficio Exam on this device? Your progress stays safely on the server."
      confirmLabel="Log out"
      danger
      onCancel={() => setShowLogoutConfirm(false)}
      onConfirm={() => void handleConfirmLogout()}
    />
    <ReauthModal open={showReauth} email={student?.email ?? null} onDone={() => setShowReauth(false)} />
    <CrashRecovery />
    </>
  );
}
