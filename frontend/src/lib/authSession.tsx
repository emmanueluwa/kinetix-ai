// frontend/src/lib/authSession.ts
const SESSION_TOKEN_KEY = "kinetix_session_token";
const SESSION_EMAIL_KEY = "kinetix_session_email";

type UnauthorizedHandler = (reason: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let handlingUnauthorized = false;

export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

export function readStoredSession(): {
  token: string | null;
  email: string | null;
} {
  if (typeof window === "undefined") {
    return { token: null, email: null };
  }
  const token =
    window.sessionStorage.getItem(SESSION_TOKEN_KEY)?.trim() || null;
  const email =
    window.sessionStorage.getItem(SESSION_EMAIL_KEY)?.trim() || null;
  return { token, email };
}

export function writeStoredSession(
  token: string | null,
  email: string | null = null,
): void {
  if (typeof window === "undefined") return;
  handlingUnauthorized = false;

  const cleaned = token?.trim() ?? "";
  if (!cleaned) {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    window.sessionStorage.removeItem(SESSION_EMAIL_KEY);
    return;
  }

  window.sessionStorage.setItem(SESSION_TOKEN_KEY, cleaned);
  if (email) {
    window.sessionStorage.setItem(SESSION_EMAIL_KEY, email);
  } else {
    window.sessionStorage.removeItem(SESSION_EMAIL_KEY);
  }
}

export function notifyUnauthorized(
  detail = "Your session has expired. Please sign in again.",
): void {
  if (handlingUnauthorized) return;
  handlingUnauthorized = true;
  writeStoredSession(null, null);
  unauthorizedHandler?.(detail);
}
