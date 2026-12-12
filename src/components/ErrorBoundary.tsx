import { Component, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** Changing this key resets the boundary (e.g. route change). */
  resetKey?: string;
};

type State = { error: Error | null };

/**
 * Last-resort render guard: a React throw must never leave a blank window.
 * (CrashRecovery's window.onerror cannot catch render errors.) Shows a
 * website-styled recovery card with one-click reload — saved answers and
 * offline queues survive a reload; exam timers are server-deadline based.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid h-full min-h-[240px] place-items-center p-6" role="alert">
        <div className="card card-ink w-full max-w-sm bg-surface p-6 text-center shadow-[6px_6px_0_rgba(10,16,48,0.9)]">
          <p className="text-lg font-bold text-fg">Something went wrong</p>
          <p className="mt-1 text-sm leading-relaxed text-fg-muted">
            Your saved answers are safe. Reload to continue — an exam in progress resumes
            automatically.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-brand mt-4 w-full px-4 py-2.5 text-sm font-bold"
          >
            Reload app
          </button>
        </div>
      </div>
    );
  }
}
