import {
  api,
  type DailyWorkout,
  type PhotoAnalysis,
  type WorkoutTask,
} from "@/lib/api";

export type { DailyWorkout, PhotoAnalysis, WorkoutTask };

export type CoachingVerdict =
  | "stay_the_course"
  | "tighten_nutrition"
  | "increase_fuel"
  | "pivot_volume"
  | "deload_recover";

export interface WorkoutAdjustment {
  priority_muscle_groups: string[];
  volume_and_density_directive: string;
  next_session_focus_prompt: string;
}

export interface DietAdjustment {
  caloric_stance: string;
  protein_and_macro_priority: string;
  immediate_weekly_habit: string;
}

export interface PhysiqueAssessment {
  current_shape_summary: string;
  delta_since_last_checkin: string;
  gap_to_goal: string;
  verdict: CoachingVerdict;
  workout_adjustment: WorkoutAdjustment;
  diet_adjustment: DietAdjustment;
}

export interface PhotoCheckIn {
  id: string;
  user_id: string;
  pose_label: string;
  notes: string | null;
  preview_url: string;
  days_since_previous: number | null;
  created_at: string;
  assessment: PhysiqueAssessment;
}

export interface PhotoHistoryResponse {
  total: number;
  checkins: PhotoCheckIn[];
}

export type SortDirection = "asc" | "desc";

export interface FetchPhotoHistoryOptions {
  order?: SortDirection;
  limit?: number;
}

export interface UploadPhotoCheckInInput {
  file: File;
  poseLabel: string;
  notes?: string;
}

function resolveSortDirection(
  raw: unknown,
  fallback: SortDirection = "asc",
): SortDirection {
  if (raw === "asc" || raw === "desc") {
    return raw;
  }
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "asc" || normalized === "desc") {
      return normalized;
    }
  }
  return fallback;
}

function normalizeLimit(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.trunc(raw);
  }
  return fallback;
}

export async function fetchPhotoHistory(
  token: string,
  order: SortDirection | FetchPhotoHistoryOptions = "asc",
  limit = 50,
): Promise<PhotoHistoryResponse> {
  const isOptionsObject = typeof order === "object" && order !== null;
  const resolvedOrder = isOptionsObject
    ? resolveSortDirection(order.order, "desc")
    : resolveSortDirection(order, "asc");
  const resolvedLimit = isOptionsObject
    ? normalizeLimit(order.limit, limit)
    : normalizeLimit(limit, 50);

  const data = await api.fetchPhotoHistory(token, {
    order: resolvedOrder,
    limit: resolvedLimit,
  });
  return data as unknown as PhotoHistoryResponse;
}

export async function deletePhoto(
  token: string,
  photoId: string,
): Promise<void> {
  await api.deletePhoto(photoId, token);
}

export async function uploadPhotoCheckIn(
  token: string,
  input: UploadPhotoCheckInInput,
): Promise<PhotoCheckIn> {
  const formData = new FormData();
  formData.append("file", input.file);
  formData.append("pose_label", input.poseLabel.trim() || "checkin");

  const cleanNotes = input.notes?.trim();
  if (cleanNotes) {
    formData.append("notes", cleanNotes);
  }

  const res = await api.authedFetch(
    "/api/v1/photos/checkin",
    token,
    {
      method: "POST",
      body: formData,
    },
    60_000,
  );

  return (await res.json()) as PhotoCheckIn;
}

export async function generateWorkoutFromFocus(
  token: string,
  sessionRequest: string,
): Promise<DailyWorkout> {
  const trimmedRequest = sessionRequest.trim();
  if (!trimmedRequest) {
    throw new Error("Workout focus prompt cannot be empty.");
  }
  return api.generateWorkout(token, true, trimmedRequest);
}
