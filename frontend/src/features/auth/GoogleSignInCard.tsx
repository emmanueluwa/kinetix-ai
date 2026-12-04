"use client";

import { useState } from "react";
import { GoogleLogin, type CredentialResponse } from "@react-oauth/google";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
  /\/+$/,
  "",
);
const TOKEN_KEY = "kinetix_session_token";

interface GoogleExchangeResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  user_id?: string;
  email?: string | null;
  detail?: string;
}

export interface GoogleSignInCardProps {
  signedInEmail: string | null;
  onTokenReceived: (appToken: string, email: string | null) => void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function getResolvedApiBase(): string {
  if (!API_BASE) {
    throw new Error(
      "NEXT_PUBLIC_API_BASE_URL is not configured. Set it to your backend URL before signing in.",
    );
  }
  return API_BASE;
}

function parseEmailFromJwt(token: string): string | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      "=",
    );
    const json = JSON.parse(atob(padded)) as { email?: unknown };
    return typeof json.email === "string" ? json.email : null;
  } catch {
    return null;
  }
}

export async function exchangeGoogleIdToken(
  credential: string,
): Promise<string> {
  const baseUrl = getResolvedApiBase();
  const res = await fetch(`${baseUrl}/api/v1/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ id_token: credential }),
  });

  const rawText = await res.text();
  let data: GoogleExchangeResponse | null = null;
  try {
    data = JSON.parse(rawText) as GoogleExchangeResponse;
  } catch {
    throw new Error(
      `Expected JSON from /api/v1/auth/google (${res.status}), got: ${rawText}`,
    );
  }

  if (!res.ok) {
    const detail = typeof data?.detail === "string" ? data.detail : "";
    throw new Error(
      detail
        ? `Auth failed (${res.status}): ${detail}`
        : `Auth failed (${res.status}).`,
    );
  }

  if (!data?.access_token) {
    throw new Error("Backend did not return an access_token.");
  }

  sessionStorage.setItem(TOKEN_KEY, data.access_token);
  return data.access_token;
}

export async function authedFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const baseUrl = getResolvedApiBase();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const token = sessionStorage.getItem(TOKEN_KEY);
  const headers = new Headers(init.headers);

  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${baseUrl}${normalizedPath}`, {
    ...init,
    headers,
    credentials: init.credentials ?? "include",
  });

  if (res.status === 401 && token) {
    sessionStorage.removeItem(TOKEN_KEY);
  }

  return res;
}

export function clearStoredSessionToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
}

export function GoogleSignInCard({
  signedInEmail,
  onTokenReceived,
  onStatusChange,
  onError,
}: GoogleSignInCardProps) {
  const [isExchanging, setIsExchanging] = useState(false);
  const clientId = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "").trim();

  const handleSuccess = async (credentialResponse: CredentialResponse) => {
    const credential = credentialResponse.credential;
    if (!credential) {
      onError("Google did not return an ID token.");
      onStatusChange("Sign-in failed");
      return;
    }

    setIsExchanging(true);
    onError(null);
    onStatusChange("Verifying Google session...");

    try {
      const appToken = await exchangeGoogleIdToken(credential);
      const email = parseEmailFromJwt(appToken) ?? signedInEmail;
      onStatusChange("Signed in");
      onTokenReceived(appToken, email);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to exchange Google credential.";
      onError(message);
      onStatusChange("Sign-in failed");
    } finally {
      setIsExchanging(false);
    }
  };

  const handleError = () => {
    onError("Google sign-in was cancelled or failed.");
    onStatusChange("Sign-in failed");
  };

  return (
    <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/55 p-6 space-y-4">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-zinc-100">
          Sign in with Google
        </h2>
        <p className="text-xs text-zinc-400">
          {signedInEmail
            ? `Active session for ${signedInEmail}`
            : "Continue with your Google account to access your Kinetix workspace."}
        </p>
      </div>

      {!clientId ? (
        <p className="text-xs text-amber-300">
          NEXT_PUBLIC_GOOGLE_CLIENT_ID is not set.
        </p>
      ) : (
        <div className="flex items-center gap-3">
          <GoogleLogin
            onSuccess={handleSuccess}
            onError={handleError}
            useOneTap={false}
          />
          {isExchanging && (
            <span className="text-xs font-mono text-zinc-400">
              Exchanging token...
            </span>
          )}
        </div>
      )}
    </div>
  );
}
