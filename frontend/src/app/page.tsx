"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type DailyWorkout, type UserProfile } from "@/lib/api";
import { GoogleSignInCard } from "@/features/auth/GoogleSignInCard";
import { ProfileCard } from "@/features/profile/ProfileCard";
import {
  fetchPhotoHistory,
  PhotoCheckinCard,
  PhotoHistoryCard,
  type PhotoCheckIn,
  type SortDirection,
} from "@/features/photos";
import { WorkoutBoard } from "@/features/workouts/WorkoutBoard";

const TOKEN_STORAGE_KEY = "kinetix_token";

export default function DashboardPage() {
  const [token, setToken] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState<string>("");
  const [statusMessage, setStatusMessage] = useState<string>(
    "Sign in or enter token",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [checkins, setCheckins] = useState<PhotoCheckIn[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [order, setOrder] = useState<SortDirection>("desc");
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  const [externalFocusRequest, setExternalFocusRequest] = useState<{
    id: string;
    prompt: string;
    autoGenerate?: boolean;
  } | null>(null);

  const loadHistory = useCallback(
    async (authToken: string, sortOrder: SortDirection) => {
      setLoadingHistory(true);
      try {
        const data = await fetchPhotoHistory(authToken, sortOrder, 50);
        setCheckins(data.checkins);
        setTotalCount(data.total);
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Failed to load check-in history.",
        );
      } finally {
        setLoadingHistory(false);
      }
    },
    [],
  );

  const refreshProfileAndHistory = useCallback(
    async (authToken: string, sortOrder: SortDirection) => {
      try {
        const [loadedProfile] = await Promise.all([
          api.getProfile(authToken),
          loadHistory(authToken, sortOrder),
        ]);
        setProfile(loadedProfile);
        setStatusMessage("Ready");
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to load user workspace.",
        );
        setStatusMessage("Auth / API error");
      }
    },
    [loadHistory],
  );

  useEffect(() => {
    const stored = window.localStorage.getItem(TOKEN_STORAGE_KEY)?.trim() ?? "";
    if (stored) {
      setTokenInput(stored);
      setToken(stored);
      void refreshProfileAndHistory(stored, "desc");
    }
  }, [refreshProfileAndHistory]);

  const applyAuthenticatedToken = useCallback(
    (nextToken: string) => {
      const cleaned = nextToken.trim();
      setErrorMessage(null);

      if (!cleaned) {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
        setTokenInput("");
        setToken(null);
        setProfile(null);
        setCheckins([]);
        setTotalCount(0);
        setStatusMessage("Signed out");
        return;
      }

      window.localStorage.setItem(TOKEN_STORAGE_KEY, cleaned);
      setTokenInput(cleaned);
      setToken(cleaned);
      setStatusMessage("Loading workspace...");
      void refreshProfileAndHistory(cleaned, order);
    },
    [order, refreshProfileAndHistory],
  );

  async function handleApplyToken(e: React.FormEvent) {
    e.preventDefault();
    applyAuthenticatedToken(tokenInput);
  }

  async function handleOrderChange(nextOrder: SortDirection) {
    setOrder(nextOrder);
    if (token) {
      await loadHistory(token, nextOrder);
    }
  }

  async function handlePhotoDeleted(deletedPhotoId: string) {
    setCheckins((prev) => prev.filter((item) => item.id !== deletedPhotoId));
    setTotalCount((prev) => Math.max(0, prev - 1));
    if (token) {
      await refreshProfileAndHistory(token, order);
    }
  }

  async function handleApplyWorkoutFocus(
    focusPrompt: string,
  ): Promise<DailyWorkout | void> {
    setExternalFocusRequest({
      id: `${Date.now()}`,
      prompt: focusPrompt,
      autoGenerate: true,
    });
  }

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-100">
            Kinetix AI Coach
          </h1>
          <p className="text-xs text-zinc-400">
            Pose-normalized physique tracking &amp; adaptive daily programming
          </p>
        </div>

        <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-mono text-zinc-300">
          {statusMessage}
        </span>
      </header>

      <GoogleSignInCard
        signedInEmail={
          token && profile?.user_id
            ? `Tenant ${profile.user_id.slice(0, 8)}`
            : null
        }
        onTokenReceived={(appToken) => applyAuthenticatedToken(appToken)}
        onSignOut={() => applyAuthenticatedToken("")}
        onStatusChange={setStatusMessage}
        onError={setErrorMessage}
      />

      <form
        onSubmit={(e) => void handleApplyToken(e)}
        className="flex flex-col sm:flex-row gap-2 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-3.5 sm:p-4"
      >
        <input
          type="password"
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder="Or paste Bearer token manually (saved to localStorage)"
          aria-label="Bearer token"
          className="flex-1 min-h-10 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs sm:text-sm font-mono text-zinc-100"
        />
        <button
          type="submit"
          className="min-h-10 rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 text-xs sm:text-sm font-semibold px-4 py-2 transition cursor-pointer shrink-0"
        >
          Use Token
        </button>
      </form>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm text-red-200"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ProfileCard
          token={token}
          profile={profile}
          onProfileSaved={setProfile}
          onStatusChange={setStatusMessage}
          onError={setErrorMessage}
        />

        <PhotoCheckinCard
          token={token}
          onStatusChange={setStatusMessage}
          onError={setErrorMessage}
          onPhotoProcessed={() =>
            token ? refreshProfileAndHistory(token, order) : Promise.resolve()
          }
          onApplyWorkoutFocus={handleApplyWorkoutFocus}
        />
      </div>

      <WorkoutBoard
        token={token}
        onStatusChange={setStatusMessage}
        onError={setErrorMessage}
        externalFocusRequest={externalFocusRequest}
        onExternalFocusConsumed={(id) =>
          setExternalFocusRequest((curr) => (curr?.id === id ? null : curr))
        }
      />

      <PhotoHistoryCard
        token={token}
        checkins={checkins}
        totalCount={totalCount}
        order={order}
        loading={loadingHistory}
        onOrderChange={(next) => void handleOrderChange(next)}
        onRefresh={() =>
          token ? loadHistory(token, order) : Promise.resolve()
        }
        onPhotoDeleted={handlePhotoDeleted}
      />
    </main>
  );
}
