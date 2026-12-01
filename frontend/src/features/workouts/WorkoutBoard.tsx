"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, DailyWorkout } from "@/lib/api";
import {
  formatSavedWorkoutPrompt,
  type SavedWorkoutPreference,
} from "@/features/profile/savedWorkouts";

export interface WorkoutBoardProps {
  token: string | null;
  savedWorkouts?: SavedWorkoutPreference[];
  activeWorkout?: DailyWorkout | null;
  todayWorkouts?: DailyWorkout[];
  onUseSavedWorkoutDirectly?: (
    item: SavedWorkoutPreference,
    options?: { newSession?: boolean },
  ) => Promise<void> | void;
  onDeleteScheduledWorkout?: (planId: string) => Promise<void> | void;
  onDeleteSavedWorkout?: (workoutId: string) => Promise<void> | void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
  externalFocusRequest?: {
    id: string;
    prompt: string;
    autoGenerate?: boolean;
  } | null;
  onExternalFocusConsumed?: (requestId: string) => void;
  onWorkoutChange?: (workout: DailyWorkout | null) => void;
  onSessionsChange?: (sessions: DailyWorkout[]) => void;
  showFocusInput?: boolean;
}

function getWorkoutKey(plan: DailyWorkout | null | undefined): string {
  if (!plan) return "";
  return String(
    plan.plan_id ?? plan.id ?? `${plan.plan_date}-${plan.session_number ?? 1}`,
  );
}

function getPlanIdentifier(plan: DailyWorkout | null | undefined): string {
  if (!plan) return "";
  return String(plan.plan_id ?? plan.id ?? "").trim();
}

function sortSessions(items: DailyWorkout[]): DailyWorkout[] {
  return [...items].sort(
    (a, b) => (a.session_number ?? 1) - (b.session_number ?? 1),
  );
}

function mergeSessionIntoList(
  currentList: DailyWorkout[],
  nextPlan: DailyWorkout,
): DailyWorkout[] {
  const targetKey = getWorkoutKey(nextPlan);
  const exists = currentList.some((item) => getWorkoutKey(item) === targetKey);
  const updated = exists
    ? currentList.map((item) =>
        getWorkoutKey(item) === targetKey ? nextPlan : item,
      )
    : [...currentList, nextPlan];
  return sortSessions(updated);
}

export function WorkoutBoard({
  token,
  savedWorkouts = [],
  activeWorkout = null,
  todayWorkouts,
  onUseSavedWorkoutDirectly,
  onDeleteScheduledWorkout,
  onDeleteSavedWorkout,
  onStatusChange,
  onError,
  externalFocusRequest = null,
  onExternalFocusConsumed,
  onWorkoutChange,
  onSessionsChange,
  showFocusInput = true,
}: WorkoutBoardProps) {
  const [localSessions, setLocalSessions] = useState<DailyWorkout[]>(() =>
    todayWorkouts
      ? sortSessions(todayWorkouts)
      : activeWorkout
        ? [activeWorkout]
        : [],
  );
  const [localWorkout, setLocalWorkout] = useState<DailyWorkout | null>(
    activeWorkout,
  );
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(
    null,
  );
  const [sessionFocus, setSessionFocus] = useState("");
  const [loadingWorkout, setLoadingWorkout] = useState(false);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(
    null,
  );
  const [deletingSavedId, setDeletingSavedId] = useState<string | null>(null);
  const [togglingTaskIdx, setTogglingTaskIdx] = useState<number | null>(null);

  const sessions = useMemo(() => {
    if (todayWorkouts) {
      return sortSessions(todayWorkouts);
    }
    if (activeWorkout) {
      return mergeSessionIntoList(localSessions, activeWorkout);
    }
    return localSessions;
  }, [todayWorkouts, activeWorkout, localSessions]);

  const workout = useMemo(() => {
    if (todayWorkouts) {
      const sorted = sortSessions(todayWorkouts);
      if (sorted.length === 0) return null;
      if (activeWorkout) {
        const activeKey = getWorkoutKey(activeWorkout);
        const stillExists = sorted.some(
          (item) => getWorkoutKey(item) === activeKey,
        );
        if (stillExists) return activeWorkout;
      }
      const currentKey = getWorkoutKey(localWorkout);
      return (
        (currentKey
          ? sorted.find((item) => getWorkoutKey(item) === currentKey)
          : undefined) ?? sorted[sorted.length - 1]
      );
    }
    return activeWorkout ?? localWorkout;
  }, [todayWorkouts, activeWorkout, localWorkout]);

  const onSessionsChangeRef = useRef(onSessionsChange);
  const onWorkoutChangeRef = useRef(onWorkoutChange);
  const onExternalFocusConsumedRef = useRef(onExternalFocusConsumed);
  useEffect(() => {
    onSessionsChangeRef.current = onSessionsChange;
    onWorkoutChangeRef.current = onWorkoutChange;
    onExternalFocusConsumedRef.current = onExternalFocusConsumed;
  }, [onSessionsChange, onWorkoutChange, onExternalFocusConsumed]);

  useEffect(() => {
    if (!token || todayWorkouts) return;
    let cancelled = false;
    void api
      .getTodayWorkouts(token)
      .then((plans) => {
        if (cancelled || !Array.isArray(plans) || plans.length === 0) return;
        const sorted = sortSessions(plans);
        const currentKey = getWorkoutKey(workout);
        const selected =
          (currentKey
            ? sorted.find((p) => getWorkoutKey(p) === currentKey)
            : undefined) ?? sorted[sorted.length - 1];

        setLocalSessions(sorted);
        setLocalWorkout(selected);
        onSessionsChangeRef.current?.(sorted);
        onWorkoutChangeRef.current?.(selected);
      })
      .catch(() => {
        // Non-blocking initial load; user can still start/generate a session
      });
    return () => {
      cancelled = true;
    };
  }, [token, todayWorkouts, workout]);

  const runWorkoutGeneration = async (
    regenerate: boolean,
    focusOverride?: string,
    newSession = false,
  ) => {
    if (!token || loadingWorkout) return;

    const effectiveFocus =
      typeof focusOverride === "string"
        ? focusOverride.trim()
        : sessionFocus.trim();

    setLoadingWorkout(true);
    onError(null);
    onStatusChange(
      newSession
        ? "Creating new session for today..."
        : regenerate
          ? "Regenerating session..."
          : "Building today's session...",
    );

    try {
      const plan = await api.generateWorkout(
        token,
        regenerate,
        effectiveFocus || null,
        60_000,
        newSession,
      );
      const nextSessions = mergeSessionIntoList(sessions, plan);
      setLocalWorkout(plan);
      setLocalSessions(nextSessions);
      onSessionsChangeRef.current?.(nextSessions);
      onWorkoutChangeRef.current?.(plan);
      onStatusChange(
        plan.session_number
          ? `Session ${plan.session_number} ready`
          : "Session ready",
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Workout generation failed");
      onStatusChange("Workout error");
    } finally {
      setLoadingWorkout(false);
    }
  };

  const runWorkoutGenerationRef = useRef(runWorkoutGeneration);
  useEffect(() => {
    runWorkoutGenerationRef.current = runWorkoutGeneration;
  });

  const [prevFocusRequestId, setPrevFocusRequestId] = useState<string | null>(
    null,
  );
  if (externalFocusRequest && externalFocusRequest.id !== prevFocusRequestId) {
    setPrevFocusRequestId(externalFocusRequest.id);
    const nextPrompt = externalFocusRequest.prompt.trim();
    if (nextPrompt && token) {
      setSelectedWorkoutId(null);
      setSessionFocus(nextPrompt);
    }
  }

  useEffect(() => {
    if (!externalFocusRequest || !token) return;

    const nextPrompt = externalFocusRequest.prompt.trim();
    if (!nextPrompt) {
      onExternalFocusConsumedRef.current?.(externalFocusRequest.id);
      return;
    }

    if (externalFocusRequest.autoGenerate) {
      void runWorkoutGenerationRef
        .current(true, nextPrompt, false)
        .finally(() => {
          onExternalFocusConsumedRef.current?.(externalFocusRequest.id);
        });
    } else {
      onExternalFocusConsumedRef.current?.(externalFocusRequest.id);
    }
  }, [externalFocusRequest, token]);

  async function handleGenerateWorkout(
    regenerate: boolean,
    newSession = false,
  ) {
    await runWorkoutGeneration(regenerate, undefined, newSession);
  }

  function handleSelectSession(session: DailyWorkout) {
    setLocalWorkout(session);
    onWorkoutChangeRef.current?.(session);
    onStatusChange(`Viewing Session ${session.session_number ?? 1}`);
  }

  async function handleDeleteCurrentSession() {
    const planId = getPlanIdentifier(workout);
    if (!token || !planId || deletingSessionId) return;

    setDeletingSessionId(planId);
    onError(null);
    try {
      if (onDeleteScheduledWorkout) {
        await onDeleteScheduledWorkout(planId);
      } else {
        await api.deleteWorkout(token, planId);
        onStatusChange("Session removed");
      }

      const remaining = sessions.filter(
        (item) => getPlanIdentifier(item) !== planId,
      );
      const nextActive =
        remaining.length > 0 ? remaining[remaining.length - 1] : null;
      setLocalSessions(remaining);
      setLocalWorkout(nextActive);
      onSessionsChangeRef.current?.(remaining);
      onWorkoutChangeRef.current?.(nextActive);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to remove session.");
    } finally {
      setDeletingSessionId(null);
    }
  }

  async function handleRemoveSavedItem(item: SavedWorkoutPreference) {
    if (!token || deletingSavedId) return;
    setDeletingSavedId(item.id);
    onError(null);
    try {
      if (onDeleteSavedWorkout) {
        await onDeleteSavedWorkout(item.id);
      } else {
        await api.deleteSavedWorkout(token, item.id);
        onStatusChange("Saved workout removed");
      }
      if (selectedWorkoutId === item.id) {
        setSelectedWorkoutId(null);
      }
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to remove saved workout.",
      );
    } finally {
      setDeletingSavedId(null);
    }
  }

  async function handleUseSavedInstant(item: SavedWorkoutPreference) {
    if (!token || loadingWorkout) return;
    setSelectedWorkoutId(item.id);
    setSessionFocus("");

    if (onUseSavedWorkoutDirectly) {
      setLoadingWorkout(true);
      try {
        await onUseSavedWorkoutDirectly(item, { newSession: true });
      } finally {
        setLoadingWorkout(false);
      }
      return;
    }

    const prompt = formatSavedWorkoutPrompt(item);
    setSessionFocus(prompt);
    void runWorkoutGeneration(true, prompt, true);
  }

  function handleClearSelection() {
    setSelectedWorkoutId(null);
    setSessionFocus("");
  }

  async function handleToggleTask(taskIndex: number, nextCompleted: boolean) {
    const workoutId = getPlanIdentifier(workout);
    if (!token || !workout || !workoutId) return;

    const previousWorkout = workout;
    const previousSessions = sessions;
    const optimisticWorkout: DailyWorkout = {
      ...workout,
      tasks: workout.tasks.map((item, idx) =>
        idx === taskIndex ? { ...item, completed: nextCompleted } : item,
      ),
    };
    const optimisticSessions = mergeSessionIntoList(
      sessions,
      optimisticWorkout,
    );

    setLocalWorkout(optimisticWorkout);
    setLocalSessions(optimisticSessions);
    onSessionsChangeRef.current?.(optimisticSessions);
    onWorkoutChangeRef.current?.(optimisticWorkout);

    setTogglingTaskIdx(taskIndex);
    onError(null);
    try {
      const updated = await api.patchWorkoutTask(
        token,
        workoutId,
        taskIndex,
        nextCompleted,
      );
      const nextSessions = mergeSessionIntoList(sessions, updated);
      setLocalWorkout(updated);
      setLocalSessions(nextSessions);
      onSessionsChangeRef.current?.(nextSessions);
      onWorkoutChangeRef.current?.(updated);
      onStatusChange(nextCompleted ? "Exercise completed" : "Exercise updated");
    } catch (err) {
      setLocalWorkout(previousWorkout);
      setLocalSessions(previousSessions);
      onSessionsChangeRef.current?.(previousSessions);
      onWorkoutChangeRef.current?.(previousWorkout);
      onError(err instanceof Error ? err.message : "Failed to update task");
    } finally {
      setTogglingTaskIdx(null);
    }
  }

  const completedCount = workout
    ? workout.tasks.filter((t) => Boolean(t.completed)).length
    : 0;
  const totalTasks = workout?.tasks.length ?? 0;
  const activeKey = getWorkoutKey(workout);
  const currentPlanId = getPlanIdentifier(workout);
  const isBusy = loadingWorkout || Boolean(deletingSessionId);

  return (
    <section className="rounded-3xl border border-zinc-800/80 bg-zinc-900/50 p-6 sm:p-8 space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-zinc-100">
            Daily Training Sessions
          </h2>
          <p className="text-sm text-zinc-400 mt-0.5">
            Switch between today&apos;s sessions, add a new session, or load a
            saved workout.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!token || isBusy}
            onClick={() => void handleGenerateWorkout(false, false)}
            className="min-h-11 rounded-full bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 text-sm font-semibold px-5 py-2.5 transition cursor-pointer"
          >
            {loadingWorkout ? "Working..." : "Start Session"}
          </button>
          <button
            type="button"
            disabled={!token || isBusy}
            onClick={() => void handleGenerateWorkout(true, true)}
            className="min-h-11 rounded-full border border-emerald-700/70 bg-emerald-950/40 hover:bg-emerald-900/40 disabled:opacity-40 text-emerald-200 text-sm font-medium px-4 py-2.5 transition cursor-pointer"
          >
            + New Session
          </button>
          <button
            type="button"
            disabled={!token || isBusy}
            onClick={() => void handleGenerateWorkout(true, false)}
            className="min-h-11 rounded-full border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 text-zinc-200 text-sm font-medium px-4 py-2.5 transition cursor-pointer"
          >
            Regenerate
          </button>
          {workout && currentPlanId && (
            <button
              type="button"
              disabled={!token || isBusy}
              onClick={() => void handleDeleteCurrentSession()}
              className="min-h-11 rounded-full border border-red-800/70 bg-red-950/35 hover:bg-red-900/45 disabled:opacity-40 text-red-200 text-sm font-medium px-4 py-2.5 transition cursor-pointer"
            >
              {deletingSessionId === currentPlanId
                ? "Deleting..."
                : "Delete Session"}
            </button>
          )}
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/70 pb-4">
          <span className="text-xs font-medium text-zinc-400 mr-1">
            Today&apos;s Sessions ({sessions.length}):
          </span>
          {sessions.map((item, idx) => {
            const itemKey = getWorkoutKey(item);
            const isActive = itemKey === activeKey;
            const sessionNum = item.session_number ?? idx + 1;
            const doneTasks = item.tasks.filter((t) =>
              Boolean(t.completed),
            ).length;
            return (
              <button
                key={itemKey || `session-${idx}`}
                type="button"
                disabled={isBusy}
                onClick={() => handleSelectSession(item)}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition cursor-pointer disabled:opacity-40 ${
                  isActive
                    ? "border-zinc-100 bg-zinc-100 text-zinc-950 font-semibold"
                    : "border-zinc-800 bg-zinc-950/80 text-zinc-300 hover:border-zinc-600 hover:text-white"
                }`}
              >
                Session {sessionNum} · {item.focus_area} ({doneTasks}/
                {item.tasks.length})
              </button>
            );
          })}
        </div>
      )}

      {(savedWorkouts.length > 0 || showFocusInput) && (
        <div className="space-y-3">
          {savedWorkouts.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-400">
                Your Saved Workouts
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {savedWorkouts.map((item) => {
                  const isSelected = selectedWorkoutId === item.id;
                  const isDeletingItem = deletingSavedId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`inline-flex items-center rounded-full border transition ${
                        isSelected
                          ? "border-zinc-200 bg-zinc-100 text-zinc-950"
                          : "border-zinc-800 bg-zinc-950/80 text-zinc-200 hover:border-zinc-600"
                      }`}
                    >
                      <button
                        type="button"
                        title={item.description || item.name}
                        disabled={!token || isBusy || isDeletingItem}
                        onClick={() => void handleUseSavedInstant(item)}
                        className={`rounded-l-full pl-4 pr-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                          isSelected
                            ? "text-zinc-950 font-semibold"
                            : "text-zinc-200 hover:text-white"
                        }`}
                      >
                        {item.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete saved workout ${item.name}`}
                        title={`Delete ${item.name}`}
                        disabled={!token || isBusy || isDeletingItem}
                        onClick={() => void handleRemoveSavedItem(item)}
                        className={`rounded-r-full pr-2.5 pl-1 py-1.5 text-xs leading-none cursor-pointer disabled:opacity-40 ${
                          isSelected
                            ? "text-zinc-700 hover:text-red-700"
                            : "text-zinc-500 hover:text-red-300"
                        }`}
                      >
                        {isDeletingItem ? "…" : "×"}
                      </button>
                    </div>
                  );
                })}

                {sessionFocus.trim().length > 0 && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleClearSelection}
                    className="rounded-full px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
                  >
                    Use default profile
                  </button>
                )}
              </div>
            </div>
          )}

          {showFocusInput && (
            <div>
              <label
                htmlFor="session-focus-input"
                className="block text-xs font-medium text-zinc-400 mb-1.5"
              >
                Custom Session Request (optional)
              </label>
              <input
                id="session-focus-input"
                type="text"
                value={sessionFocus}
                onChange={(e) => {
                  setSelectedWorkoutId(null);
                  setSessionFocus(e.target.value);
                }}
                placeholder="Describe what you feel like doing today..."
                className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </div>
          )}
        </div>
      )}

      {workout ? (
        <div className="space-y-5">
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/80 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-mono uppercase tracking-wider text-emerald-400">
                {workout.plan_date} · Session {workout.session_number ?? 1} ·{" "}
                {workout.focus_area}
              </div>
              <p className="text-sm text-zinc-300 leading-relaxed">
                {workout.rationale}
              </p>
            </div>

            <div className="rounded-full border border-zinc-800 bg-zinc-900 px-4 py-1.5 text-xs font-mono text-zinc-200 self-start sm:self-center shrink-0">
              {completedCount} / {totalTasks} complete
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {workout.tasks.map((task, idx) => {
              const isDone = Boolean(task.completed);
              return (
                <div
                  key={`${task.exercise_name}-${idx}`}
                  className={`rounded-2xl border p-5 space-y-3 transition ${
                    isDone
                      ? "border-emerald-900/60 bg-emerald-950/15"
                      : "border-zinc-800/80 bg-zinc-950/75"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <label className="flex items-start gap-3 min-h-10 cursor-pointer select-none flex-1">
                      <input
                        type="checkbox"
                        checked={isDone}
                        disabled={togglingTaskIdx === idx}
                        onChange={(e) =>
                          void handleToggleTask(idx, e.target.checked)
                        }
                        className="mt-0.5 h-5 w-5 rounded-md accent-emerald-500 cursor-pointer shrink-0"
                      />
                      <span
                        className={`text-sm font-semibold leading-snug ${
                          isDone
                            ? "line-through text-zinc-400"
                            : "text-zinc-100"
                        }`}
                      >
                        {task.exercise_name}
                      </span>
                    </label>

                    <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-mono text-zinc-200 shrink-0">
                      {task.sets} × {task.rep_range}
                    </span>
                  </div>

                  <div className="pl-8 text-xs text-zinc-400 leading-relaxed">
                    {task.target_muscle} · {task.equipment_used} ·{" "}
                    {task.rest_seconds}s rest
                  </div>

                  <p className="pl-8 text-xs text-emerald-300/90 leading-relaxed">
                    {task.execution_cue}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-zinc-800/70 bg-zinc-950/60 p-8 text-center">
          <p className="text-sm text-zinc-400">
            Tap <span className="text-zinc-200 font-medium">Start Session</span>{" "}
            {savedWorkouts.length > 0
              ? "or click a saved workout above to load it right away."
              : "to build today's session from your profile."}
          </p>
        </div>
      )}
    </section>
  );
}
