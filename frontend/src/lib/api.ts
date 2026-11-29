export type PhotoRole = "baseline" | "progress" | "goal";

export interface UserProfile {
  user_id: string;
  goal_summary: string;
  preferred_style: string;
  available_equipment: string[];
  injuries_or_constraints: string | null;
  days_per_week: number;
  baseline_photo_id: string | null;
  goal_photo_id: string | null;
}

export interface SaveProfileInput {
  goal_summary: string;
  preferred_style: string;
  available_equipment: string[];
  injuries_or_constraints: string | null;
  days_per_week: number;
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
  focus_area: string;
  rationale: string;
  tasks: WorkoutTask[];
  completed: boolean;
}

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";
const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, "");

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.detail === "string") {
      return data.detail;
    }
  } catch {
    // Non-JSON error body
  }
  return `Request failed with status ${response.status}`;
}

export async function issueDevToken(userId?: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/dev-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(userId ? { user_id: userId } : {}),
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  const data = (await response.json()) as { access_token: string };
  return data.access_token;
}

export async function getProfile(token: string): Promise<UserProfile | null> {
  const response = await fetch(`${API_BASE_URL}/api/v1/profile`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<UserProfile>;
}

export async function saveProfile(
  token: string,
  payload: SaveProfileInput,
): Promise<UserProfile> {
  const response = await fetch(`${API_BASE_URL}/api/v1/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<UserProfile>;
}

export async function presignPhoto(
  token: string,
  contentType: string,
): Promise<PresignedPhotoResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/photos/presign`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ content_type: contentType }),
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<PresignedPhotoResponse>;
}

export async function processPhoto(
  token: string,
  payload: ProcessPhotoInput,
): Promise<PhotoAnalysis> {
  const response = await fetch(`${API_BASE_URL}/api/v1/photos/process`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<PhotoAnalysis>;
}

export async function fetchPhotoHistory(
  token: string,
  options: { order?: "asc" | "desc"; limit?: number } = {},
): Promise<PhotoHistoryResponse> {
  const params = new URLSearchParams();
  if (options.order) params.set("order", options.order);
  if (options.limit) params.set("limit", String(options.limit));

  const query = params.toString();
  const url = `${API_BASE_URL}/api/v1/photos${query ? `?${query}` : ""}`;

  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<PhotoHistoryResponse>;
}

export async function deletePhoto(
  photoId: string,
  token: string,
): Promise<void> {
  const response = await fetch(
    `${API_BASE_URL}/api/v1/photos/${encodeURIComponent(photoId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (response.status === 204 || response.ok) {
    return;
  }
  throw new Error(await parseErrorDetail(response));
}

export async function generateWorkout(
  token: string,
  regenerate = false,
  sessionRequest?: string | null,
): Promise<DailyWorkout> {
  const response = await fetch(`${API_BASE_URL}/api/v1/workouts/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      regenerate,
      session_request: sessionRequest ?? null,
    }),
  });
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<DailyWorkout>;
}

export async function patchWorkoutTask(
  token: string,
  planId: string,
  taskIndex: number,
  completed: boolean,
): Promise<DailyWorkout> {
  const response = await fetch(
    `${API_BASE_URL}/api/v1/workouts/${encodeURIComponent(planId)}/tasks/${taskIndex}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ completed }),
    },
  );
  if (!response.ok) {
    throw new Error(await parseErrorDetail(response));
  }
  return response.json() as Promise<DailyWorkout>;
}

export const api = {
  issueDevToken,
  getProfile,
  saveProfile,
  presignPhoto,
  processPhoto,
  fetchPhotoHistory,
  deletePhoto,
  generateWorkout,
  patchWorkoutTask,
};
