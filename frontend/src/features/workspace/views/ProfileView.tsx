// frontend/src/features/workspace/views/ProfileView.tsx
"use client";

import type { UserProfile } from "@/lib/api";
import { ProfileCard } from "@/features/profile/ProfileCard";
import type { SavedWorkoutPreference } from "@/features/profile/savedWorkouts";

export interface ProfileViewProps {
  token: string;
  profile: UserProfile | null;
  onProfileSaved: (updated: UserProfile) => void;
  onSavedWorkoutsChange: (workouts: SavedWorkoutPreference[]) => void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function ProfileView({
  token,
  profile,
  onProfileSaved,
  onSavedWorkoutsChange,
  onStatusChange,
  onError,
}: ProfileViewProps) {
  return (
    <div className="space-y-8">
      <ProfileCard
        token={token}
        profile={profile}
        onProfileSaved={onProfileSaved}
        onSavedWorkoutsChange={onSavedWorkoutsChange}
        onStatusChange={onStatusChange}
        onError={onError}
      />
    </div>
  );
}
