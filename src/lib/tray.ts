/**
 * Tray / background helpers for the Tauri desktop shell.
 *
 * Backend contract (`src-tauri/src/main.rs` + `src-tauri/src/tray.rs`):
 * - Closing the window while unlocked hides to the tray (app keeps running).
 * - Closing/quit while locked is vetoed so an exam cannot be bypassed.
 * - `minimize_to_tray` / `show_main_window` / `quit_app` are Tauri commands.
 *
 * All helpers are safe on plain web (`vite dev`): they no-op with a warning
 * when the Tauri IPC bridge is unavailable.
 */

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const mod = await import("@tauri-apps/api/core").catch(() => null);
  const invoke = (mod as { invoke?: unknown } | null)?.invoke;
  if (typeof invoke !== "function") {
    throw new Error("tauri-bridge-unavailable");
  }
  return (invoke as (cmd: string, args?: Record<string, unknown>) => Promise<T>)(cmd, args);
}

function isBridgeError(e: unknown): boolean {
  return e instanceof Error && e.message === "tauri-bridge-unavailable";
}

/** Hide the window to the tray; keeps running in the background. */
export async function minimizeToTray(): Promise<boolean> {
  try {
    await invokeTauri<void>("minimize_to_tray");
    return true;
  } catch (e) {
    if (!isBridgeError(e)) console.warn("[tray] minimize_to_tray failed:", e);
    return false;
  }
}

/** Restore the main window from the tray. */
export async function showMainWindow(): Promise<boolean> {
  try {
    await invokeTauri<void>("show_main_window");
    return true;
  } catch (e) {
    if (!isBridgeError(e)) console.warn("[tray] show_main_window failed:", e);
    return false;
  }
}

/**
 * Quit the app. Rejected by the backend while an exam lock is active
 * (resolves `false` in that case).
 */
export async function quitApp(): Promise<boolean> {
  try {
    await invokeTauri<void>("quit_app");
    return true;
  } catch (e) {
    if (!isBridgeError(e)) console.warn("[tray] quit_app blocked:", e);
    return false;
  }
}
