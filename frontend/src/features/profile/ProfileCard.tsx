"use client";

import React, { useEffect, useState } from "react";
import { api, type UserProfile } from "@/lib/api";
import {
  loadSavedWorkouts,
  persistSavedWorkouts,
  type SavedWorkoutPreference,
} from "./savedWorkouts";

export const STYLE_OPTIONS = [
  {
    value: "hypertrophy",
    label: "Hypertrophy & Aesthetics",
    description: "Moderate reps (6–12) and controlled rest for muscle growth",
  },
  {
    value: "strength",
    label: "Maximal Strength",
    description: "Heavy compound lifts (2–6 reps) with full rest intervals",
  },
  {
    value: "high_rep_endurance",
    label: "High-Rep Density & Conditioning",
    description: "High-rep sets (15+), ladders, and short-rest circuits",
  },
  {
    value: "powerbuilding",
    label: "Strength & Hypertrophy",
    description: "Heavy primary compounds paired with hypertrophy volume",
  },
  {
    value: "athletic_performance",
    label: "Athletic Power & Conditioning",
    description: "Explosive force, unilateral stability, and work capacity",
  },
  {
    value: "recomposition",
    label: "Lean Recomposition",
    description:
      "High-output compound supersets to build lean mass and drop fat",
  },
  {
    value: "mobility_longevity",
    label: "Structural Balance & Mobility",
    description: "Controlled tempo, unilateral balance, and joint resilience",
  },
] as const;

export interface ProfileCardProps {
  token: string | null;
  profile: UserProfile | null;
  onProfileSaved: (profile: UserProfile) => void;
  onSavedWorkoutsChange?: (workouts: SavedWorkoutPreference[]) => void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function extractSavedWorkoutsFromProfile(
  profile: UserProfile | null,
): SavedWorkoutPreference[] {
  if (!profile) return [];
  return loadSavedWorkouts(
    profile.user_id,
    (profile as UserProfile & { saved_workouts?: unknown }).saved_workouts,
  );
}

export function ProfileCard({
  token,
  profile,
  onProfileSaved,
  onSavedWorkoutsChange,
  onStatusChange,
  onError,
}: ProfileCardProps) {
  const [prevProfile, setPrevProfile] = useState<UserProfile | null>(profile);
  const [goalSummary, setGoalSummary] = useState(profile?.goal_summary ?? "");
  const [preferredStyle, setPreferredStyle] = useState(
    profile?.preferred_style ?? "hypertrophy",
  );
  const [daysPerWeek, setDaysPerWeek] = useState(profile?.days_per_week ?? 4);
  const [equipmentInput, setEquipmentInput] = useState(
    (profile?.available_equipment ?? []).join(", "),
  );
  const [injuries, setInjuries] = useState(
    profile?.injuries_or_constraints ?? "",
  );

  const [savedWorkouts, setSavedWorkouts] = useState<SavedWorkoutPreference[]>(
    () => extractSavedWorkoutsFromProfile(profile),
  );
  const [newWorkoutName, setNewWorkoutName] = useState("");
  const [newWorkoutDesc, setNewWorkoutDesc] = useState("");

  const [saving, setSaving] = useState(false);

  if (profile !== prevProfile) {
    setPrevProfile(profile);
    if (profile) {
      setGoalSummary(profile.goal_summary ?? "");
      setPreferredStyle(profile.preferred_style ?? "hypertrophy");
      setDaysPerWeek(profile.days_per_week ?? 4);
      setEquipmentInput((profile.available_equipment ?? []).join(", "));
      setInjuries(profile.injuries_or_constraints ?? "");
      setSavedWorkouts(extractSavedWorkoutsFromProfile(profile));
    }
  }

  useEffect(() => {
    onSavedWorkoutsChange?.(savedWorkouts);
  }, [savedWorkouts, onSavedWorkoutsChange]);

  function handleAddSavedWorkout() {
    const trimmedName = newWorkoutName.trim();
    if (!trimmedName) return;

    const next: SavedWorkoutPreference[] = [
      ...savedWorkouts,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmedName,
        description: newWorkoutDesc.trim(),
      },
    ];

    setSavedWorkouts(next);
    persistSavedWorkouts(next, profile?.user_id);
    setNewWorkoutName("");
    setNewWorkoutDesc("");
  }

  function handleRemoveSavedWorkout(id: string) {
    const next = savedWorkouts.filter((item) => item.id !== id);
    setSavedWorkouts(next);
    persistSavedWorkouts(next, profile?.user_id);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!token || saving) return;

    setSaving(true);
    onError(null);
    onStatusChange("Saving profile...");

    try {
      const equipmentList = equipmentInput
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);

      const saved = await api.saveProfile(token, {
        goal_summary: goalSummary.trim() || "Build strength and conditioning",
        preferred_style: preferredStyle,
        days_per_week: Number(daysPerWeek) || 4,
        available_equipment: equipmentList,
        injuries_or_constraints: injuries.trim() || null,
        saved_workouts: savedWorkouts,
      });

      persistSavedWorkouts(savedWorkouts, saved.user_id);
      onSavedWorkoutsChange?.(savedWorkouts);
      onProfileSaved(saved);
      onStatusChange("Profile saved");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save profile");
      onStatusChange("Profile error");
    } finally {
      setSaving(false);
    }
  }

  const selectedStyleMeta = STYLE_OPTIONS.find(
    (s) => s.value === preferredStyle,
  );

  return (
    <section className="rounded-3xl border border-zinc-800/80 bg-zinc-900/50 p-6 sm:p-8 space-y-6">
      <div>
        <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-zinc-100">
          Training Profile
        </h2>
        <p className="text-sm text-zinc-400 mt-0.5">
          Your baseline goals, equipment, and the workouts you like to do.
        </p>
      </div>

      <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-6">
        <div className="space-y-4">
          <div>
            <label
              htmlFor="profile-goal"
              className="block text-xs font-medium text-zinc-400 mb-1.5"
            >
              Overall Goal &amp; Weekly Rules
            </label>
            <textarea
              id="profile-goal"
              rows={2}
              value={goalSummary}
              onChange={(e) => setGoalSummary(e.target.value)}
              placeholder="e.g. Build lean athletic muscle, keep conditioning sharp, include at least 1 running/sprint session per week"
              className="w-full rounded-2xl border border-zinc-800 bg-zinc-950/90 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="profile-style"
                className="block text-xs font-medium text-zinc-400 mb-1.5"
              >
                Default Loading Style
              </label>
              <select
                id="profile-style"
                value={preferredStyle}
                onChange={(e) => setPreferredStyle(e.target.value)}
                className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
              >
                {STYLE_OPTIONS.map((style) => (
                  <option key={style.value} value={style.value}>
                    {style.label}
                  </option>
                ))}
              </select>
              {selectedStyleMeta && (
                <p className="mt-1.5 text-xs text-zinc-400">
                  {selectedStyleMeta.description}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="profile-days"
                className="block text-xs font-medium text-zinc-400 mb-1.5"
              >
                Days / Week
              </label>
              <input
                id="profile-days"
                type="number"
                min={1}
                max={7}
                value={daysPerWeek}
                onChange={(e) => setDaysPerWeek(Number(e.target.value))}
                className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="profile-equipment"
                className="block text-xs font-medium text-zinc-400 mb-1.5"
              >
                Available Equipment &amp; Modalities
              </label>
              <input
                id="profile-equipment"
                type="text"
                value={equipmentInput}
                onChange={(e) => setEquipmentInput(e.target.value)}
                placeholder="e.g. Bodyweight, Pull-up bar, Barbell, Running track"
                className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="profile-injuries"
                className="block text-xs font-medium text-zinc-400 mb-1.5"
              >
                Injuries or Constraints
              </label>
              <input
                id="profile-injuries"
                type="text"
                value={injuries}
                onChange={(e) => setInjuries(e.target.value)}
                placeholder="None"
                className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* User-Defined Workouts Library */}
        <div className="border-t border-zinc-800/80 pt-6 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              Workouts You Like to Do
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Add your go-to session types and how you like to train them. They
              appear as one-tap choices on your Today screen.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <input
              type="text"
              value={newWorkoutName}
              onChange={(e) => setNewWorkoutName(e.target.value)}
              placeholder="Workout name (e.g. Runs & Sprints)"
              aria-label="Workout name"
              className="sm:col-span-2 min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
            <input
              type="text"
              value={newWorkoutDesc}
              onChange={(e) => setNewWorkoutDesc(e.target.value)}
              placeholder="How you do it (e.g. 50m sprint repeats + 3km steady pace)"
              aria-label="How you do it"
              className="sm:col-span-2 min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={!newWorkoutName.trim()}
              onClick={handleAddSavedWorkout}
              className="min-h-11 rounded-full border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 px-4 py-2 text-xs font-semibold text-zinc-100 transition cursor-pointer"
            >
              Add Workout
            </button>
          </div>

          {savedWorkouts.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {savedWorkouts.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-2xl border border-zinc-800/80 bg-zinc-950/75 p-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-sm font-medium text-zinc-100 truncate">
                      {item.name}
                    </div>
                    {item.description && (
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        {item.description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveSavedWorkout(item.id)}
                    className="rounded-full px-2.5 py-1 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-red-300 transition cursor-pointer shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">
              No saved workouts added yet. Add one above to make it a one-tap
              option on Today&apos;s session.
            </p>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!token || saving}
            className="min-h-11 rounded-full bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 text-sm font-semibold px-6 py-2.5 transition cursor-pointer"
          >
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </div>
      </form>
    </section>
  );
}
