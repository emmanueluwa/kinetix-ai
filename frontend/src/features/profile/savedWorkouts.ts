export interface SavedWorkoutPreference {
  id: string;
  name: string;
  description: string;
}

const STORAGE_PREFIX = "kinetix_saved_workouts_v1";

function storageKey(userId?: string | null): string {
  return userId ? `${STORAGE_PREFIX}:${userId}` : STORAGE_PREFIX;
}

export function loadSavedWorkouts(
  userId?: string | null,
  profileWorkouts?: unknown,
): SavedWorkoutPreference[] {
  if (Array.isArray(profileWorkouts)) {
    const valid = profileWorkouts.filter(
      (item): item is SavedWorkoutPreference =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SavedWorkoutPreference).id === "string" &&
        (item as SavedWorkoutPreference).id.trim().length > 0 &&
        typeof (item as SavedWorkoutPreference).name === "string" &&
        (item as SavedWorkoutPreference).name.trim().length > 0,
    );
    persistSavedWorkouts(valid, userId);
    return valid;
  }

  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedWorkoutPreference =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SavedWorkoutPreference).id === "string" &&
        typeof (item as SavedWorkoutPreference).name === "string",
    );
  } catch {
    return [];
  }
}

export function persistSavedWorkouts(
  workouts: SavedWorkoutPreference[],
  userId?: string | null,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(workouts));
  } catch {
    // Ignore storage quota errors
  }
}

export function removeSavedWorkoutById(
  workouts: SavedWorkoutPreference[],
  workoutId: string,
): SavedWorkoutPreference[] {
  const targetId = workoutId.trim();
  if (!targetId) return workouts;
  return workouts.filter((item) => item.id.trim() !== targetId);
}

export function formatSavedWorkoutPrompt(item: SavedWorkoutPreference): string {
  const name = item.name.trim();
  const desc = item.description.trim();
  return desc ? `${name} — ${desc}` : name;
}
