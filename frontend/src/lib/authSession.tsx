// frontend/src/lib/authSession.tsx
const SESSION_TOKEN_KEY = "kinetix_session_token";
const SESSION_EMAIL_KEY = "kinetix_session_email";

type UnauthorizedHandler = (reason: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let handlingUnauthorized = false;

export interface StoredSession {
  token: string | null;
  email: string | null;
}

export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

export function readStoredSession(): StoredSession {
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

  const cleanedToken = token?.trim() ?? "";
  if (!cleanedToken) {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    window.sessionStorage.removeItem(SESSION_EMAIL_KEY);
    return;
  }

  window.sessionStorage.setItem(SESSION_TOKEN_KEY, cleanedToken);

  const cleanedEmail = email?.trim() ?? "";
  if (cleanedEmail) {
    window.sessionStorage.setItem(SESSION_EMAIL_KEY, cleanedEmail);
  } else {
    window.sessionStorage.removeItem(SESSION_EMAIL_KEY);
  }
}

export function clearStoredSession(): void {
  writeStoredSession(null, null);
}

export function notifyUnauthorized(
  detail = "Your session has expired. Please sign in again.",
): void {
  if (handlingUnauthorized) return;
  handlingUnauthorized = true;
  writeStoredSession(null, null);
  handlingUnauthorized = true;
  unauthorizedHandler?.(detail);
}
