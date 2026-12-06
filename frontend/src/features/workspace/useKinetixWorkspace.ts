"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  UnauthorizedError,
  type DailyWorkout,
  type PhotoAnalysis,
  type UserProfile,
} from "@/lib/api";
import {
  notifyUnauthorized,
  readStoredSession,
  registerUnauthorizedHandler,
  writeStoredSession,
} from "@/lib/authSession";
import {
  loadSavedWorkouts,
  persistSavedWorkouts,
  type SavedWorkoutPreference,
} from "@/features/profile/savedWorkouts";
import {
  fetchPhotoHistory,
  type PhotoCheckIn,
  type SortDirection,
} from "@/features/photos";

function getPlanKey(plan: DailyWorkout): string {
  return String(
    plan.plan_id ?? plan.id ?? `${plan.plan_date}-${plan.session_number ?? 1}`,
  );
}

function upsertDailySessionList(
  prev: DailyWorkout[],
  nextPlan: DailyWorkout,
): DailyWorkout[] {
  const key = getPlanKey(nextPlan);
  const exists = prev.some((item) => getPlanKey(item) === key);
  const merged = exists
    ? prev.map((item) => (getPlanKey(item) === key ? nextPlan : item))
    : [...prev, nextPlan];
  return [...merged].sort(
    (a, b) => (a.session_number ?? 1) - (b.session_number ?? 1),
  );
}

function getInitialStoredSession(): {
  token: string | null;
  email: string | null;
} {
  if (typeof window === "undefined") {
    return { token: null, email: null };
  }
  const { token, email } = readStoredSession();
  return { token: token || null, email: email || null };
}

function disableGoogleAutoSelect(): void {
  if (typeof window === "undefined") return;
  const googleAccounts = (
    window as unknown as {
      google?: { accounts?: { id?: { disableAutoSelect?: () => void } } };
    }
  ).google?.accounts?.id;
  googleAccounts?.disableAutoSelect?.();
}

export function useKinetixWorkspace() {
  const [token, setToken] = useState<string | null>(
    () => getInitialStoredSession().token,
  );
  const [signedInEmail, setSignedInEmail] = useState<string | null>(
    () => getInitialStoredSession().email,
  );
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [savedWorkouts, setSavedWorkouts] = useState<SavedWorkoutPreference[]>(
    [],
  );
  const [latestAnalysis, setLatestAnalysis] = useState<PhotoAnalysis | null>(
    null,
  );
  const [activeWorkout, setActiveWorkout] = useState<DailyWorkout | null>(null);
  const [todayWorkouts, setTodayWorkouts] = useState<DailyWorkout[]>([]);
  const [checkins, setCheckins] = useState<PhotoCheckIn[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [order, setOrder] = useState<SortDirection>("desc");
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  const [externalFocusRequest, setExternalFocusRequest] = useState<{
    id: string;
    prompt: string;
    autoGenerate?: boolean;
  } | null>(null);

  const hasVerifiedSessionRef = useRef<boolean>(false);
  const didInitialHydrateRef = useRef<boolean>(false);

  const clearWorkspaceState = useCallback(
    (nextStatus: string, nextError: string | null = null) => {
      hasVerifiedSessionRef.current = false;
      setToken(null);
      setSignedInEmail(null);
      setProfile(null);
      setSavedWorkouts([]);
      setLatestAnalysis(null);
      setActiveWorkout(null);
      setTodayWorkouts([]);
      setCheckins([]);
      setTotalCount(0);
      setStatusMessage(nextStatus);
      setErrorMessage(nextError);
    },
    [],
  );

  useEffect(() => {
    registerUnauthorizedHandler((reason) => {
      const wasAuthenticated = hasVerifiedSessionRef.current;
      hasVerifiedSessionRef.current = false;
      setToken(null);
      setSignedInEmail(null);
      setStatusMessage("Ready");

      const explicitReason =
        typeof reason === "string" &&
        reason.trim().length > 0 &&
        !/invalid or expired authentication token/i.test(reason) &&
        !/missing authentication token/i.test(reason);

      if (wasAuthenticated || explicitReason) {
        setErrorMessage("Your session expired. Sign in with Google to continue.");
      } else {
        setErrorMessage(null);
      }
    });
    return () => registerUnauthorizedHandler(null);
  }, []);

  const loadHistory = useCallback(
    async (authToken: string, sortOrder: SortDirection) => {
      setLoadingHistory(true);
      try {
        const data = await fetchPhotoHistory(authToken, {
          order: sortOrder,
          limit: 50,
        });
        setCheckins(data.checkins);
        setTotalCount(data.total);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          notifyUnauthorized(err.message);
          return;
        }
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
        const [loadedProfile, dayPlans] = await Promise.all([
          api.getProfile(authToken),
          api.getTodayWorkouts(authToken).catch(() => [] as DailyWorkout[]),
          loadHistory(authToken, sortOrder),
        ]);
        hasVerifiedSessionRef.current = true;
        if (loadedProfile) {
          setProfile(loadedProfile);
          const nextSaved = loadSavedWorkouts(
            loadedProfile.user_id,
            loadedProfile.saved_workouts,
          );
          setSavedWorkouts(nextSaved);
          persistSavedWorkouts(nextSaved, loadedProfile.user_id);
        }
        if (Array.isArray(dayPlans) && dayPlans.length > 0) {
          const sorted = [...dayPlans].sort(
            (a, b) => (a.session_number ?? 1) - (b.session_number ?? 1),
          );
          setTodayWorkouts(sorted);
          setActiveWorkout((prev) => {
            if (prev) {
              const match = sorted.find(
                (p) => getPlanKey(p) === getPlanKey(prev),
              );
              if (match) return match;
            }
            return sorted[sorted.length - 1];
          });
        } else {
          setTodayWorkouts([]);
          setActiveWorkout(null);
        }
        setStatusMessage("Synced");
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          notifyUnauthorized(err.message);
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to load workspace.",
        );
        setStatusMessage("Sync issue");
      }
    },
    [loadHistory],
  );

  useEffect(() => {
    if (didInitialHydrateRef.current) return;
    didInitialHydrateRef.current = true;

    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      await refreshProfileAndHistory(token ?? "", "desc");
    })();

    return () => {
      cancelled = true;
    };
  }, [refreshProfileAndHistory, token]);

  const applyAuthenticatedToken = useCallback(
    (nextToken: string, email: string | null = null) => {
      const cleaned = nextToken.trim();
      setErrorMessage(null);

      if (!cleaned) {
        writeStoredSession(null, null);
        disableGoogleAutoSelect();
        clearWorkspaceState("Signed out", null);
        void api.logout();
        return;
      }

      hasVerifiedSessionRef.current = true;
      writeStoredSession(cleaned, email);
      setToken(cleaned);
      setSignedInEmail(email);
      setStatusMessage("Loading workspace...");
      void refreshProfileAndHistory(cleaned, order);
    },
    [clearWorkspaceState, order, refreshProfileAndHistory],
  );

  const handleSignInError = useCallback((msg: string | null) => {
    if (!msg || /invalid or expired authentication token/i.test(msg)) {
      setErrorMessage(null);
      return;
    }
    setErrorMessage(msg);
  }, []);

  const handleOrderChange = useCallback(
    async (nextOrder: SortDirection) => {
      setOrder(nextOrder);
      await refreshProfileAndHistory(token ?? "", nextOrder);
    },
    [refreshProfileAndHistory, token],
  );

  const handlePhotoDeleted = useCallback(
    async (deletedPhotoId: string) => {
      setCheckins((prev) => prev.filter((item) => item.id !== deletedPhotoId));
      setTotalCount((prev) => Math.max(0, prev - 1));
      await refreshProfileAndHistory(token ?? "", order);
    },
    [order, refreshProfileAndHistory, token],
  );

  const handleUseSavedWorkoutDirectly = useCallback(
    async (
      item: SavedWorkoutPreference,
      options: { newSession?: boolean } = {},
    ) => {
      setErrorMessage(null);
      setStatusMessage(`Loading "${item.name}"...`);
      try {
        const plan = await api.activateSavedWorkout(token ?? "", {
          saved_workout_id: item.id,
          name: item.name,
          description: item.description,
          new_session: options.newSession ?? true,
        });
        setActiveWorkout(plan);
        setTodayWorkouts((prev) => upsertDailySessionList(prev, plan));
        setStatusMessage("Saved workout loaded");
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          notifyUnauthorized(err.message);
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Could not load saved workout.",
        );
        setStatusMessage("Ready");
      }
    },
    [token],
  );

  const handleDeleteScheduledWorkout = useCallback(
    async (planId: string) => {
      if (!planId.trim()) return;
      setErrorMessage(null);
      setStatusMessage("Removing session...");
      try {
        await api.deleteWorkout(token ?? "", planId);
        const remaining = todayWorkouts.filter(
          (item) => (item.plan_id ?? item.id) !== planId,
        );
        setTodayWorkouts(remaining);
        setActiveWorkout((current) => {
          const currentId = current?.plan_id ?? current?.id;
          if (currentId && currentId !== planId) {
            return current;
          }
          return remaining.length > 0 ? remaining[remaining.length - 1] : null;
        });
        setStatusMessage("Session removed");
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          notifyUnauthorized(err.message);
          return;
        }
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Failed to remove scheduled workout.",
        );
        setStatusMessage("Ready");
      }
    },
    [token, todayWorkouts],
  );

  const handleDeleteSavedWorkout = useCallback(
    async (workoutId: string) => {
      if (!workoutId.trim()) return;
      setErrorMessage(null);
      setStatusMessage("Removing saved workout...");
      try {
        const updatedProfile = await api.deleteSavedWorkout(
          token ?? "",
          workoutId,
        );
        setProfile(updatedProfile);
        const nextSaved = loadSavedWorkouts(
          updatedProfile.user_id,
          updatedProfile.saved_workouts,
        );
        setSavedWorkouts(nextSaved);
        persistSavedWorkouts(nextSaved, updatedProfile.user_id);
        setStatusMessage("Saved workout removed");
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          notifyUnauthorized(err.message);
          return;
        }
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Failed to remove saved workout.",
        );
        setStatusMessage("Ready");
      }
    },
    [token],
  );

  const handleApplyWorkoutFocus = useCallback(
    async (focusPrompt: string): Promise<DailyWorkout | void> => {
      setExternalFocusRequest({
        id: `${Date.now()}`,
        prompt: focusPrompt,
        autoGenerate: true,
      });
    },
    [],
  );

  return {
    token,
    signedInEmail,
    statusMessage,
    errorMessage,
    profile,
    savedWorkouts,
    latestAnalysis,
    activeWorkout,
    todayWorkouts,
    checkins,
    totalCount,
    order,
    loadingHistory,
    externalFocusRequest,
    setStatusMessage,
    setErrorMessage,
    setProfile,
    setSavedWorkouts,
    setLatestAnalysis,
    setActiveWorkout,
    setTodayWorkouts,
    setExternalFocusRequest,
    refreshProfileAndHistory,
    loadHistory,
    applyAuthenticatedToken,
    handleSignInError,
    handleOrderChange,
    handlePhotoDeleted,
    handleUseSavedWorkoutDirectly,
    handleDeleteScheduledWorkout,
    handleDeleteSavedWorkout,
    handleApplyWorkoutFocus,
  };
}
