/**
 * Shared API/user error formatting — one implementation for every screen
 * (previously copy-pasted into Exams, History, ExamRunner, MockExam,
 * AttemptReview with drift). Handles ApiError-shaped plain objects thrown
 * by lib/api.ts as well as real Errors.
 */
export function friendlyError(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const { code, message, status } = e as { code?: unknown; message?: unknown; status?: unknown };
    if (typeof message === "string" && message) {
      return typeof code === "string" && code ? `${message} (${code})` : message;
    }
    if (typeof status === "number") return `Request failed: ${status}`;
  }
  if (e instanceof Error && e.message) return e.message;
  return "Request failed. Check connection.";
}
