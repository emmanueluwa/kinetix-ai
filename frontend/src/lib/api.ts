import { notifyBackendWaking } from "@/components/Providers";
import { notifyUnauthorized } from "./authSession";

export type PhotoRole = "baseline" | "progress" | "goal";

export interface SavedWorkoutItem {
  id: string;
  name: string;
  description: string;
}

export interface UserProfile {
  user_id: string;
  goal_summary: string;
  preferred_style: string;
  available_equipment: string[];
  injuries_or_constraints: string | null;
  days_per_week: number;
  saved_workouts?: SavedWorkoutItem[];
  baseline_photo_id: string | null;
  goal_photo_id: string | null;
}

export interface SaveProfileInput {
  goal_summary: string;
  preferred_style: string;
  available_equipment: string[];
  injuries_or_constraints: string | null;
  days_per_week: number;
  saved_workouts?: SavedWorkoutItem[];
}

export interface PhotoAnalysis {
  id: string;
  user_id: string;
  role: PhotoRole | string;
  pose_detected: boolean;
  shoulder_to_waist_ratio: number | null;
  waist_to_hip_ratio: number | null;
  aligned_preview_url: string;
  ai_analysis: Record<string, unknown> | null;
  created_at: string;
}

export interface PresignedPhotoResponse {
  object_key: string;
  upload_url: string;
  expires_in: number;
}

export interface DirectPhotoUploadResponse {
  object_key: string;
}

export interface ProcessPhotoInput {
  object_key: string;
  role: PhotoRole;
  weight_kg?: number | null;
  user_notes?: string | null;
}

export interface PhotoHistoryEntry {
  id: string;
  user_id: string;
  pose_label: PhotoRole | string;
  notes: string | null;
  preview_url: string;
  days_since_previous: number | null;
  created_at: string;
  assessment: Record<string, unknown>;
}

export interface PhotoHistoryResponse {
  total: number;
  checkins: PhotoHistoryEntry[];
}

export interface WorkoutTask {
  exercise_name: string;
  target_muscle: string;
  equipment_used: string;
  sets: number;
  rep_range: string;
  rest_seconds: number;
  execution_cue: string;
  completed: boolean;
}

export interface DailyWorkout {
  id?: string;
  plan_id?: string;
  plan_date: string;
  session_number?: number;
  focus_area: string;
  rationale: string;
  tasks: WorkoutTask[];
  completed: boolean;
}

export class UnauthorizedError extends Error {
  constructor(message = "Invalid or expired authentication token.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";
const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, "");

const DEFAULT_TIMEOUT_MS = 15_000;
const COLD_START_HINT_DELAY_MS = 4_000;

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.detail === "string" && data.detail.trim()) {
      return data.detail.trim();
    }
    if (typeof data?.message === "string" && data.message.trim()) {
      return data.message.trim();
    }
  } catch {
    // Non-JSON error body
  }
  return `Request failed with status ${response.status}`;
}

export async function issueDevToken(userId?: string): Promise<string> {
  const coldStartTimer = setTimeout(() => {
    notifyBackendWaking("Backend is waking up from Render idle state...");
  }, COLD_START_HINT_DELAY_MS);

  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/auth/dev-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(userId ? { user_id: userId } : {}),
    });
    if (!response.ok) {
      if (TRANSIENT_GATEWAY_STATUSES.has(response.status)) {
        notifyBackendWaking("Render backend is spinning up...");
      }
      throw new Error(await parseErrorDetail(response));
    }
    const data = (await response.json()) as { access_token: string };
    return data.access_token;
  } catch (err) {
    if (isTransientNetworkError(err)) {
      notifyBackendWaking(
        "Unable to reach backend yet — waiting for Render to boot...",
      );
    }
    throw err;
  } finally {
    clearTimeout(coldStartTimer);
  }
}

export async function getProfile(token: string): Promise<UserProfile | null> {
  const response = await authedFetch("/api/v1/profile", token, {
    method: "GET",
  });
  if (response.status === 404) {
    return null;
  }
  return response.json() as Promise<UserProfile>;
}

export async function saveProfile(
  token: string,
  payload: SaveProfileInput,
): Promise<UserProfile> {
  const response = await authedFetch("/api/v1/profile", token, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return response.json() as Promise<UserProfile>;
}

export async function deleteSavedWorkout(
  token: string,
  workoutId: string,
): Promise<UserProfile> {
  const trimmedId = workoutId.trim();
  if (!trimmedId) {
    throw new Error("Saved workout ID is required.");
  }
  const response = await authedFetch(
    `/api/v1/profile/saved-workouts/${encodeURIComponent(trimmedId)}`,
    token,
    { method: "DELETE" },
  );
  return response.json() as Promise<UserProfile>;
}

export async function uploadPhoto(
  token: string,
  file: File,
  timeoutMs = 60_000,
): Promise<DirectPhotoUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const response = await authedFetch(
    "/api/v1/photos/upload",
    token,
    {
      method: "POST",
      body: formData,
    },
    timeoutMs,
  );
  return response.json() as Promise<DirectPhotoUploadResponse>;
}

export async function presignPhoto(
  token: string,
  contentType: string,
): Promise<PresignedPhotoResponse> {
  const response = await authedFetch("/api/v1/photos/presign", token, {
    method: "POST",
    body: JSON.stringify({ content_type: contentType }),
  });
  return response.json() as Promise<PresignedPhotoResponse>;
}

export async function processPhoto(
  token: string,
  payload: ProcessPhotoInput,
  timeoutMs = 60_000,
): Promise<PhotoAnalysis> {
  const response = await authedFetch(
    "/api/v1/photos/process",
    token,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    timeoutMs,
  );
  return response.json() as Promise<PhotoAnalysis>;
}

type PhotoOrderParam = "asc" | "desc";

export interface FetchPhotoHistoryOptions {
  order?: PhotoOrderParam;
  limit?: number;
}

function normalizeSortOrder(
  raw: unknown,
  fallback: PhotoOrderParam = "asc",
): PhotoOrderParam {
  if (raw === "asc" || raw === "desc") {
    return raw;
  }
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "asc" || lower === "desc") {
      return lower;
    }
  }
  return fallback;
}

export async function fetchPhotoHistory(
  token: string,
  orderOrOptions: PhotoOrderParam | FetchPhotoHistoryOptions = {},
  limitArg?: number,
): Promise<PhotoHistoryResponse> {
  const isObjectParam =
    typeof orderOrOptions === "object" && orderOrOptions !== null;

  const resolvedOrder = isObjectParam
    ? normalizeSortOrder(orderOrOptions.order, "desc")
    : normalizeSortOrder(orderOrOptions, "asc");

  const resolvedLimit = isObjectParam ? orderOrOptions.limit : limitArg;

  const params = new URLSearchParams();
  params.set("order", resolvedOrder);
  if (
    typeof resolvedLimit === "number" &&
    Number.isFinite(resolvedLimit) &&
    resolvedLimit > 0
  ) {
    params.set("limit", String(Math.trunc(resolvedLimit)));
  }

  const query = params.toString();
  const response = await authedFetch(
    `/api/v1/photos${query ? `?${query}` : ""}`,
    token,
    { method: "GET" },
  );
  return response.json() as Promise<PhotoHistoryResponse>;
}

export async function deletePhoto(
  photoId: string,
  token: string,
): Promise<void> {
  const trimmedId = photoId.trim();
  if (!trimmedId) {
    throw new Error("Photo ID is required.");
  }
  await authedFetch(`/api/v1/photos/${encodeURIComponent(trimmedId)}`, token, {
    method: "DELETE",
  });
}

export async function getTodayWorkouts(token: string): Promise<DailyWorkout[]> {
  const response = await authedFetch("/api/v1/workouts/today", token, {
    method: "GET",
  });
  return response.json() as Promise<DailyWorkout[]>;
}

export async function deleteWorkout(
  token: string,
  planId: string,
): Promise<void> {
  const trimmedId = planId.trim();
  if (!trimmedId) {
    throw new Error("Workout plan ID is required.");
  }
  await authedFetch(
    `/api/v1/workouts/${encodeURIComponent(trimmedId)}`,
    token,
    {
      method: "DELETE",
    },
  );
}

export async function generateWorkout(
  token: string,
  regenerate = false,
  sessionRequest?: string | null,
  timeoutMs = 60_000,
  newSession = false,
): Promise<DailyWorkout> {
  const response = await authedFetch(
    "/api/v1/workouts/generate",
    token,
    {
      method: "POST",
      body: JSON.stringify({
        regenerate,
        new_session: newSession,
        session_request: sessionRequest ?? null,
      }),
    },
    timeoutMs,
  );
  return response.json() as Promise<DailyWorkout>;
}

export async function patchWorkoutTask(
  token: string,
  planId: string,
  taskIndex: number,
  completed: boolean,
): Promise<DailyWorkout> {
  const response = await authedFetch(
    `/api/v1/workouts/${encodeURIComponent(planId)}/tasks/${taskIndex}`,
    token,
    {
      method: "PATCH",
      body: JSON.stringify({ completed }),
    },
  );
  return response.json() as Promise<DailyWorkout>;
}

function toUserFriendlyNetworkError(err: unknown): Error {
  if (err instanceof UnauthorizedError) {
    return err;
  }
  if (
    err instanceof DOMException &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    const message =
      "The request took longer than expected (possibly due to server warm-up). Please try again.";
    notifyBackendWaking(message);
    return new Error(message);
  }
  if (err instanceof TypeError) {
    const message =
      "Unable to reach the server right now. Check your connection and try again.";
    notifyBackendWaking(message);
    return new Error(message);
  }
  if (
    err instanceof Error &&
    err.message.toLowerCase().includes("networkerror")
  ) {
    const message =
      "Unable to reach the server right now. Check your connection and try again.";
    notifyBackendWaking(message);
    return new Error(message);
  }
  return err instanceof Error
    ? err
    : new Error("Something went wrong while contacting the server.");
}

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

function isTransientNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) {
    return true;
  }
  return (
    err instanceof Error && err.message.toLowerCase().includes("networkerror")
  );
}

async function handleFailedResponse(response: Response): Promise<never> {
  const detail = await parseErrorDetail(response);
  if (response.status === 401) {
    notifyUnauthorized(detail);
    throw new UnauthorizedError(detail);
  }
  if (TRANSIENT_GATEWAY_STATUSES.has(response.status)) {
    notifyBackendWaking(
      "Render backend is spinning up from idle. Hang tight while it finishes starting.",
    );
  }
  if (response.status >= 500) {
    throw new Error(
      "The workout coach is busy right now. Please try again in a moment.",
    );
  }
  throw new Error(detail);
}

export async function authedFetch(
  path: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const trimmedToken = token.trim();
  const headers = new Headers(init.headers);
  if (trimmedToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${trimmedToken}`);
  }
  if (
    init.body &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const method = (init.method ?? "GET").toUpperCase();
  const maxAttempts = method === "GET" && !init.signal ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const coldStartTimer = setTimeout(() => {
      notifyBackendWaking(
        "Render backend is waking up from idle. Watch while the server boots.",
      );
    }, COLD_START_HINT_DELAY_MS);

    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        credentials: init.credentials ?? "include",
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt < maxAttempts && isTransientNetworkError(err)) {
        notifyBackendWaking(
          "Render backend is waking up from idle. Watch while the server boots.",
        );
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
      throw toUserFriendlyNetworkError(err);
    } finally {
      clearTimeout(coldStartTimer);
    }

    if (response.ok) {
      return response;
    }

    if (
      attempt < maxAttempts &&
      TRANSIENT_GATEWAY_STATUSES.has(response.status)
    ) {
      notifyBackendWaking(
        "Render backend is spinning up from idle. Watch while the server boots.",
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      continue;
    }

    await handleFailedResponse(response);
  }

  throw new Error(
    "Unable to reach the server right now. Check your connection and try again.",
  );
}

export interface ActivateSavedWorkoutInput {
  saved_workout_id?: string | null;
  name?: string | null;
  description?: string | null;
  new_session?: boolean;
}

export async function activateSavedWorkout(
  token: string,
  payload: ActivateSavedWorkoutInput,
): Promise<DailyWorkout> {
  const response = await authedFetch(
    "/api/v1/workouts/from-saved",
    token,
    {
      method: "POST",
      body: JSON.stringify({
        new_session: true,
        ...payload,
      }),
    },
    15_000,
  );
  return response.json() as Promise<DailyWorkout>;
}

export async function logout(): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    // Ignore network errors during logout; local session state is cleared regardless
  }
}

export const api = {
  issueDevToken,
  getProfile,
  saveProfile,
  deleteSavedWorkout,
  uploadPhoto,
  presignPhoto,
  processPhoto,
  fetchPhotoHistory,
  deletePhoto,
  getTodayWorkouts,
  deleteWorkout,
  generateWorkout,
  patchWorkoutTask,
  authedFetch,
  activateSavedWorkout,
  logout,
};
