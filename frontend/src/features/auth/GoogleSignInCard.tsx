"use client";

import React from "react";
import { GoogleLogin, GoogleOAuthProvider } from "@react-oauth/google";

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";
const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, "");

export async function exchangeGoogleIdToken(idToken: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id_token: idToken }),
  });

  if (!response.ok) {
    let detail = "Google sign-in failed on the backend.";
    try {
      const data = await response.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      }
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(detail);
  }

  const data = (await response.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error("Backend did not return an access_token.");
  }

  return data.access_token;
}

export interface GoogleSignInCardProps {
  signedInEmail?: string | null;
  onTokenReceived: (appToken: string, email: string | null) => void;
  onSignOut?: () => void;
  onStatusChange?: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function GoogleSignInCard({
  signedInEmail = null,
  onTokenReceived,
  onSignOut,
  onStatusChange,
  onError,
}: GoogleSignInCardProps) {
  const clientId = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "").trim();

  if (!clientId) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4 text-xs text-zinc-400">
        Set{" "}
        <code className="font-mono text-zinc-200">
          NEXT_PUBLIC_GOOGLE_CLIENT_ID
        </code>{" "}
        in <code className="font-mono text-zinc-200">frontend/.env.local</code>{" "}
        to enable one-click Google Sign-In.
      </div>
    );
  }

  return (
    <GoogleOAuthProvider clientId={clientId}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div>
          <div className="text-sm font-semibold text-zinc-100">
            {signedInEmail
              ? `Signed in as ${signedInEmail}`
              : "Sign in with Google"}
          </div>
          <p className="text-xs text-zinc-400">
            {signedInEmail
              ? "Your session token is active for profile, photos, and workouts."
              : "Exchanges your Google credential for a Kinetix session token."}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <GoogleLogin
            theme="filled_black"
            shape="pill"
            onSuccess={(credentialResponse) => {
              const idToken = credentialResponse.credential;
              if (!idToken) {
                onError("Google sign-in succeeded without a credential token.");
                return;
              }

              onError(null);
              onStatusChange?.("Verifying Google account...");

              void exchangeGoogleIdToken(idToken)
                .then((appToken) => {
                  onStatusChange?.("Signed in with Google");
                  onTokenReceived(appToken, null);
                })
                .catch((err) => {
                  onStatusChange?.("Sign-in error");
                  onError(
                    err instanceof Error
                      ? err.message
                      : "Failed to exchange Google token.",
                  );
                });
            }}
            onError={() => {
              onStatusChange?.("Sign-in cancelled");
              onError("Google Sign-In popup failed or was closed.");
            }}
          />

          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 cursor-pointer"
            >
              Sign Out
            </button>
          )}
        </div>
      </div>
    </GoogleOAuthProvider>
  );
}
