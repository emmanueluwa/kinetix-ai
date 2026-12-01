"use client";

import React, { useId, useState } from "react";
import { api, type DailyWorkout, type PhotoAnalysis } from "@/lib/api";
import type {
  CoachingVerdict,
  DietAdjustment,
  PhysiqueAssessment,
  WorkoutAdjustment,
} from "./api";

interface LegacyCritiquePayload {
  overall_trajectory_score?: number;
  body_composition_summary?: string;
  recommended_training_focus?: string[];
  current_shape_summary?: string;
  delta_since_last_checkin?: string;
  gap_to_goal?: string;
  verdict?: CoachingVerdict;
  workout_adjustment?: Partial<WorkoutAdjustment>;
  diet_adjustment?: Partial<DietAdjustment>;
}

const VALID_VERDICTS: ReadonlySet<CoachingVerdict> = new Set([
  "stay_the_course",
  "tighten_nutrition",
  "increase_fuel",
  "pivot_volume",
  "deload_recover",
]);

const VERDICT_LABELS: Record<CoachingVerdict, string> = {
  stay_the_course: "Stay The Course",
  tighten_nutrition: "Tighten Nutrition",
  increase_fuel: "Increase Fuel",
  pivot_volume: "Pivot Volume",
  deload_recover: "Deload & Recover",
};

export function extractStructuredAssessment(
  raw: Record<string, unknown> | null,
): PhysiqueAssessment | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const data = raw as LegacyCritiquePayload;
  const workoutRaw = data.workout_adjustment;
  const dietRaw = data.diet_adjustment;

  const priorityGroups = Array.isArray(workoutRaw?.priority_muscle_groups)
    ? workoutRaw.priority_muscle_groups.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : Array.isArray(data.recommended_training_focus)
      ? data.recommended_training_focus.filter(
          (item): item is string =>
            typeof item === "string" && item.trim().length > 0,
        )
      : [];

  const volumeDirective =
    typeof workoutRaw?.volume_and_density_directive === "string" &&
    workoutRaw.volume_and_density_directive.trim().length > 0
      ? workoutRaw.volume_and_density_directive.trim()
      : priorityGroups.length > 0
        ? `Prioritize ${priorityGroups.join(", ")} with disciplined rest and progressive overload.`
        : "";

  const focusPrompt =
    typeof workoutRaw?.next_session_focus_prompt === "string" &&
    workoutRaw.next_session_focus_prompt.trim().length > 0
      ? workoutRaw.next_session_focus_prompt.trim()
      : priorityGroups.length > 0
        ? `Focus next session on ${priorityGroups.join(", ")} aligned with current physique check-in.`
        : "";

  const caloricStance =
    typeof dietRaw?.caloric_stance === "string" &&
    dietRaw.caloric_stance.trim().length > 0
      ? dietRaw.caloric_stance.trim()
      : "";

  const macroPriority =
    typeof dietRaw?.protein_and_macro_priority === "string" &&
    dietRaw.protein_and_macro_priority.trim().length > 0
      ? dietRaw.protein_and_macro_priority.trim()
      : "";

  const weeklyHabit =
    typeof dietRaw?.immediate_weekly_habit === "string" &&
    dietRaw.immediate_weekly_habit.trim().length > 0
      ? dietRaw.immediate_weekly_habit.trim()
      : "";

  const hasWorkout =
    priorityGroups.length > 0 ||
    volumeDirective.length > 0 ||
    focusPrompt.length > 0;
  const hasDiet =
    caloricStance.length > 0 ||
    macroPriority.length > 0 ||
    weeklyHabit.length > 0;

  if (!hasWorkout && !hasDiet && !data.body_composition_summary) {
    return null;
  }

  const verdict: CoachingVerdict =
    data.verdict && VALID_VERDICTS.has(data.verdict)
      ? data.verdict
      : "stay_the_course";

  return {
    current_shape_summary:
      typeof data.current_shape_summary === "string" &&
      data.current_shape_summary.trim().length > 0
        ? data.current_shape_summary.trim()
        : typeof data.body_composition_summary === "string" &&
            data.body_composition_summary.trim().length > 0
          ? data.body_composition_summary.trim()
          : "Current check-in evaluated.",
    delta_since_last_checkin:
      typeof data.delta_since_last_checkin === "string" &&
      data.delta_since_last_checkin.trim().length > 0
        ? data.delta_since_last_checkin.trim()
        : "Compared against prior check-in and baseline.",
    gap_to_goal:
      typeof data.gap_to_goal === "string" && data.gap_to_goal.trim().length > 0
        ? data.gap_to_goal.trim()
        : "Aligned with stated physique goal.",
    verdict,
    workout_adjustment: {
      priority_muscle_groups:
        priorityGroups.length > 0 ? priorityGroups : ["Full Body"],
      volume_and_density_directive:
        volumeDirective ||
        "Maintain structured compound sets and clean rest intervals.",
      next_session_focus_prompt:
        focusPrompt ||
        "Generate a focused session targeting current physique priorities.",
    },
    diet_adjustment: {
      caloric_stance: caloricStance || "Goal-aligned energy balance",
      protein_and_macro_priority:
        macroPriority ||
        "Prioritize daily protein target and steady hydration.",
      immediate_weekly_habit:
        weeklyHabit ||
        "Keep consistent meal timing and whole-food portions this week.",
    },
  };
}

export interface PhotoCheckinCardProps {
  token: string | null;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
  onPhotoProcessed: (analysis?: PhotoAnalysis) => Promise<void> | void;
  onApplyWorkoutFocus?: (focusPrompt: string) => Promise<DailyWorkout | void>;
}

export function PhotoCheckinCard({
  token,
  onStatusChange,
  onError,
  onPhotoProcessed,
  onApplyWorkoutFocus,
}: PhotoCheckinCardProps) {
  const titleId = useId();
  const [photoRole, setPhotoRole] = useState<"baseline" | "goal" | "progress">(
    "progress",
  );
  const [weightKg, setWeightKg] = useState("");
  const [userNotes, setUserNotes] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [applyingWorkout, setApplyingWorkout] = useState(false);
  const [photoResult, setPhotoResult] = useState<PhotoAnalysis | null>(null);

  async function handleProcessPhoto(e: React.FormEvent) {
    e.preventDefault();
    if (processingPhoto) return;

    if (!token) {
      onError("Sign in first before uploading a check-in photo.");
      return;
    }
    if (!selectedFile) {
      onError("Select a JPEG, PNG, or WebP photo to continue.");
      return;
    }

    setProcessingPhoto(true);
    onError(null);
    setPhotoResult(null);

    try {
      const contentType =
        selectedFile.type === "image/png" || selectedFile.type === "image/webp"
          ? selectedFile.type
          : "image/jpeg";

      onStatusChange("Requesting upload URL...");
      const presigned = await api.presignPhoto(token, contentType);

      onStatusChange("Uploading photo...");
      const uploadRes = await fetch(presigned.upload_url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: selectedFile,
      });
      if (!uploadRes.ok) {
        throw new Error(
          `Upload failed (${uploadRes.status}). Verify storage CORS and credentials.`,
        );
      }

      onStatusChange("Aligning pose & analyzing...");
      const parsedWeight = weightKg.trim() ? Number(weightKg) : null;
      const validWeight =
        parsedWeight !== null &&
        Number.isFinite(parsedWeight) &&
        parsedWeight > 0
          ? parsedWeight
          : null;

      const analysis = await api.processPhoto(token, {
        object_key: presigned.object_key,
        role: photoRole,
        weight_kg: validWeight,
        user_notes: userNotes.trim() || null,
      });

      setPhotoResult(analysis);
      await onPhotoProcessed(analysis);
      onStatusChange("Check-in analyzed");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Photo processing failed");
      onStatusChange("Check-in error");
    } finally {
      setProcessingPhoto(false);
    }
  }

  async function handleApplyFocus(focusPrompt: string) {
    if (!onApplyWorkoutFocus || applyingWorkout) return;

    setApplyingWorkout(true);
    onError(null);
    onStatusChange("Applying focus to workout...");

    try {
      const updated = await onApplyWorkoutFocus(focusPrompt);
      onStatusChange(
        updated?.focus_area
          ? `Workout updated: ${updated.focus_area}`
          : "Workout focus updated",
      );
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Failed to apply check-in focus to workout",
      );
      onStatusChange("Workout error");
    } finally {
      setApplyingWorkout(false);
    }
  }

  const rawCritique = (photoResult?.ai_analysis ??
    null) as LegacyCritiquePayload | null;
  const structuredAssessment = extractStructuredAssessment(
    photoResult?.ai_analysis ?? null,
  );

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-3xl border border-zinc-800/80 bg-zinc-900/50 p-6 sm:p-8 space-y-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2
            id={titleId}
            className="text-lg sm:text-xl font-semibold tracking-tight text-zinc-100"
          >
            New Physique Check-In
          </h2>
          <p className="text-sm text-zinc-400 mt-0.5">
            Pose alignment, proportion ratios, and coaching adjustments.
          </p>
        </div>
        <span className="rounded-full border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs font-mono text-zinc-400">
          Pose + Vision
        </span>
      </div>

      <form onSubmit={(e) => void handleProcessPhoto(e)} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="checkin-photo-role"
              className="block text-xs font-medium text-zinc-400 mb-1.5"
            >
              Check-In Type
            </label>
            <select
              id="checkin-photo-role"
              value={photoRole}
              onChange={(e) =>
                setPhotoRole(e.target.value as "baseline" | "goal" | "progress")
              }
              className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
            >
              <option value="progress">Progress Check-In</option>
              <option value="baseline">Baseline</option>
              <option value="goal">Goal Reference</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="checkin-weight-kg"
              className="block text-xs font-medium text-zinc-400 mb-1.5"
            >
              Body Weight (kg)
            </label>
            <input
              id="checkin-weight-kg"
              type="number"
              inputMode="decimal"
              step="0.1"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              placeholder="78.5"
              className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="checkin-notes"
            className="block text-xs font-medium text-zinc-400 mb-1.5"
          >
            Notes
          </label>
          <input
            id="checkin-notes"
            type="text"
            value={userNotes}
            onChange={(e) => setUserNotes(e.target.value)}
            placeholder="Fasted morning lighting, relaxed stance"
            className="w-full min-h-11 rounded-2xl border border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="checkin-file-input"
            className="block text-xs font-medium text-zinc-400 mb-1.5"
          >
            Photo File
          </label>
          <input
            id="checkin-file-input"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="w-full text-xs text-zinc-400 file:mr-4 file:min-h-10 file:rounded-full file:border file:border-zinc-700 file:bg-zinc-900 file:px-4 file:py-2 file:text-xs file:font-medium file:text-zinc-100 hover:file:bg-zinc-800 cursor-pointer"
            required
          />
        </div>

        <button
          type="submit"
          disabled={!token || !selectedFile || processingPhoto}
          className="w-full min-h-12 rounded-full bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 text-sm font-semibold px-5 py-2.5 transition cursor-pointer"
        >
          {processingPhoto
            ? "Aligning & Analyzing..."
            : "Upload & Analyze Check-In"}
        </button>
      </form>

      {photoResult && (
        <div className="border-t border-zinc-800/80 pt-6 space-y-5">
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/80 p-3.5">
              <div className="text-xs text-zinc-400">Pose</div>
              <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
                {photoResult.pose_detected ? "Aligned" : "Fallback"}
              </div>
            </div>
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/80 p-3.5">
              <div className="text-xs text-zinc-400">Shoulder : Waist</div>
              <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
                {photoResult.shoulder_to_waist_ratio ?? "—"}
              </div>
            </div>
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/80 p-3.5">
              <div className="text-xs text-zinc-400">Waist : Hip</div>
              <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
                {photoResult.waist_to_hip_ratio ?? "—"}
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-5 items-start">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photoResult.aligned_preview_url}
              alt="Pose-aligned physique preview"
              className="w-full max-w-52 sm:w-36 aspect-[3/4] object-cover rounded-2xl border border-zinc-800 bg-zinc-950 shrink-0"
            />

            {structuredAssessment && (
              <div className="space-y-4 text-sm flex-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-emerald-500/10 border border-emerald-500/30 px-3 py-1 text-xs font-medium text-emerald-300">
                    {VERDICT_LABELS[structuredAssessment.verdict]}
                  </span>
                  {typeof rawCritique?.overall_trajectory_score ===
                    "number" && (
                    <span className="font-mono text-xs text-zinc-300">
                      Trajectory {rawCritique.overall_trajectory_score}/100
                    </span>
                  )}
                </div>

                <p className="text-zinc-300 leading-relaxed">
                  {structuredAssessment.current_shape_summary}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/70 p-4 space-y-1.5">
                    <div className="font-semibold text-zinc-100">Training</div>
                    <p className="text-zinc-300 leading-relaxed">
                      {
                        structuredAssessment.workout_adjustment
                          .volume_and_density_directive
                      }
                    </p>
                  </div>

                  <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/70 p-4 space-y-1.5">
                    <div className="font-semibold text-zinc-100">Nutrition</div>
                    <p className="text-sky-300 font-medium">
                      {structuredAssessment.diet_adjustment.caloric_stance}
                    </p>
                    <p className="text-zinc-300 leading-relaxed">
                      {
                        structuredAssessment.diet_adjustment
                          .protein_and_macro_priority
                      }
                    </p>
                  </div>
                </div>

                {onApplyWorkoutFocus && (
                  <button
                    type="button"
                    disabled={!token || applyingWorkout}
                    onClick={() =>
                      void handleApplyFocus(
                        structuredAssessment.workout_adjustment
                          .next_session_focus_prompt,
                      )
                    }
                    className="rounded-full border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 px-4 py-2 text-xs font-medium text-zinc-100 transition cursor-pointer"
                  >
                    {applyingWorkout
                      ? "Applying Focus..."
                      : "Apply Focus to Next Workout"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
