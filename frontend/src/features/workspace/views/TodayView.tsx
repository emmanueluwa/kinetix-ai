"use client";

import type { DailyWorkout, PhotoAnalysis, UserProfile } from "@/lib/api";
import type { SavedWorkoutPreference } from "@/features/profile/savedWorkouts";
import { WorkoutBoard } from "@/features/workouts/WorkoutBoard";

export interface TodayViewProps {
  token: string;
  profile: UserProfile | null;
  savedWorkouts: SavedWorkoutPreference[];
  latestAnalysis: PhotoAnalysis | null;
  activeWorkout: DailyWorkout | null;
  todayWorkouts?: DailyWorkout[];
  totalCount: number;
  externalFocusRequest: {
    id: string;
    prompt: string;
    autoGenerate?: boolean;
  } | null;
  onUseSavedWorkoutDirectly: (
    item: SavedWorkoutPreference,
    options?: { newSession?: boolean },
  ) => Promise<void> | void;
  onDeleteScheduledWorkout?: (planId: string) => Promise<void> | void;
  onDeleteSavedWorkout?: (workoutId: string) => Promise<void> | void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
  onExternalFocusConsumed: (requestId: string) => void;
  onWorkoutChange: (workout: DailyWorkout | null) => void;
  onSessionsChange?: (sessions: DailyWorkout[]) => void;
}

export function TodayView({
  token,
  profile,
  savedWorkouts,
  latestAnalysis,
  activeWorkout,
  todayWorkouts = [],
  totalCount,
  externalFocusRequest,
  onUseSavedWorkoutDirectly,
  onDeleteScheduledWorkout,
  onDeleteSavedWorkout,
  onStatusChange,
  onError,
  onExternalFocusConsumed,
  onWorkoutChange,
  onSessionsChange,
}: TodayViewProps) {
  const completedTasks = activeWorkout
    ? activeWorkout.tasks.filter((t) => Boolean(t.completed)).length
    : 0;
  const totalWorkoutTasks = activeWorkout?.tasks.length ?? 0;
  const sessionCount =
    todayWorkouts.length > 0 ? todayWorkouts.length : activeWorkout ? 1 : 0;

  return (
    <div className="space-y-8">
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5">
          <div className="text-xs font-medium text-zinc-400">
            Check-Ins Logged
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-zinc-100">
            {totalCount}
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            {latestAnalysis?.shoulder_to_waist_ratio
              ? `Shoulder:Waist ${latestAnalysis.shoulder_to_waist_ratio}`
              : "Track visual symmetry over time"}
          </p>
        </div>

        <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5">
          <div className="text-xs font-medium text-zinc-400">
            Today&apos;s Sessions ({sessionCount})
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-zinc-100">
            {totalWorkoutTasks > 0
              ? `${completedTasks}/${totalWorkoutTasks}`
              : "—"}
          </div>
          <p className="mt-1 text-xs text-zinc-500 truncate">
            {activeWorkout
              ? `Session ${activeWorkout.session_number ?? 1} · ${activeWorkout.focus_area}`
              : "Ready to generate"}
          </p>
        </div>

        <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5">
          <div className="text-xs font-medium text-zinc-400">
            Training Cadence
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-zinc-100">
            {profile ? `${profile.days_per_week}d / wk` : "—"}
          </div>
          <p className="mt-1 text-xs text-zinc-500 truncate">
            {profile?.preferred_style.replaceAll("_", " ") ??
              "Set your style in Profile"}
          </p>
        </div>
      </section>

      <WorkoutBoard
        token={token}
        savedWorkouts={savedWorkouts}
        activeWorkout={activeWorkout}
        todayWorkouts={todayWorkouts}
        onUseSavedWorkoutDirectly={onUseSavedWorkoutDirectly}
        onDeleteScheduledWorkout={onDeleteScheduledWorkout}
        onDeleteSavedWorkout={onDeleteSavedWorkout}
        onStatusChange={onStatusChange}
        onError={onError}
        externalFocusRequest={externalFocusRequest}
        onExternalFocusConsumed={onExternalFocusConsumed}
        onWorkoutChange={onWorkoutChange}
        onSessionsChange={onSessionsChange}
        showFocusInput={true}
      />
    </div>
  );
}
