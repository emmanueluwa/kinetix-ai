// frontend/src/features/workspace/views/CheckinsView.tsx
"use client";

import type { DailyWorkout, PhotoAnalysis } from "@/lib/api";
import {
  PhotoCheckinCard,
  PhotoHistoryCard,
  type PhotoCheckIn,
  type SortDirection,
} from "@/features/photos";

export interface CheckinsViewProps {
  token: string;
  checkins: PhotoCheckIn[];
  totalCount: number;
  order: SortDirection;
  loadingHistory: boolean;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
  onPhotoProcessed: (analysis: PhotoAnalysis | null) => Promise<void> | void;
  onApplyWorkoutFocus: (focusPrompt: string) => Promise<DailyWorkout | void>;
  onOrderChange: (nextOrder: SortDirection) => Promise<void> | void;
  onRefresh: () => Promise<void>;
  onPhotoDeleted: (deletedPhotoId: string) => Promise<void> | void;
}

export function CheckinsView({
  token,
  checkins,
  totalCount,
  order,
  loadingHistory,
  onStatusChange,
  onError,
  onPhotoProcessed,
  onApplyWorkoutFocus,
  onOrderChange,
  onRefresh,
  onPhotoDeleted,
}: CheckinsViewProps) {
  return (
    <div className="space-y-8">
      <PhotoCheckinCard
        token={token}
        onStatusChange={onStatusChange}
        onError={onError}
        onPhotoProcessed={onPhotoProcessed}
        onApplyWorkoutFocus={onApplyWorkoutFocus}
      />

      <PhotoHistoryCard
        token={token}
        checkins={checkins}
        totalCount={totalCount}
        order={order}
        loading={loadingHistory}
        onOrderChange={onOrderChange}
        onRefresh={onRefresh}
        onPhotoDeleted={onPhotoDeleted}
      />
    </div>
  );
}
