"use client";

import { useState } from "react";
import { deletePhoto, type PhotoCheckIn, type SortDirection } from "./api";

export interface PhotoHistoryCardProps {
  token: string | null;
  checkins: PhotoCheckIn[];
  totalCount: number;
  order: SortDirection;
  loading?: boolean;
  onOrderChange: (nextOrder: SortDirection) => void;
  onRefresh: () => Promise<void> | void;
  onPhotoDeleted?: (deletedPhotoId: string) => Promise<void> | void;
}

function formatUtcDate(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp;
  return parsed.toISOString().slice(0, 10);
}

export function PhotoHistoryCard({
  token,
  checkins,
  totalCount,
  order,
  loading = false,
  onOrderChange,
  onRefresh,
  onPhotoDeleted,
}: PhotoHistoryCardProps) {
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleDelete(photo: PhotoCheckIn) {
    if (!token || deletingId) return;

    const confirmed = window.confirm(
      `Delete this ${photo.pose_label} check-in photo?`,
    );
    if (!confirmed) return;

    setDeleteError(null);
    setDeletingId(photo.id);

    try {
      await deletePhoto(token, photo.id);
      if (onPhotoDeleted) {
        await onPhotoDeleted(photo.id);
      } else {
        await onRefresh();
      }
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete photo.",
      );
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base sm:text-lg font-semibold">
          Check-In History ({totalCount})
        </h2>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => onOrderChange(order === "asc" ? "desc" : "asc")}
            className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-zinc-200 hover:bg-zinc-700 cursor-pointer"
          >
            Order: {order.toUpperCase()}
          </button>
          <button
            type="button"
            disabled={loading || !token}
            onClick={() => void onRefresh()}
            className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-zinc-200 hover:bg-zinc-700 disabled:opacity-50 cursor-pointer"
          >
            {loading ? "Loading..." : "Refresh"}
          </button>
        </div>
      </div>

      {deleteError && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-950/50 px-4 py-2.5 text-xs sm:text-sm text-red-200"
        >
          {deleteError}
        </div>
      )}

      {checkins.length === 0 ? (
        <p className="text-sm text-zinc-400">
          No check-in photos recorded yet.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {checkins.map((photo) => {
            const isDeleting = deletingId === photo.id;

            return (
              <article
                key={photo.id}
                className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/80 flex flex-col justify-between"
              >
                <div className="aspect-[3/4] w-full overflow-hidden bg-zinc-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.preview_url}
                    alt={`${photo.pose_label} check-in`}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs font-medium uppercase text-zinc-200">
                      {photo.pose_label}
                    </span>
                    <span className="text-xs text-zinc-400">
                      {formatUtcDate(photo.created_at)}
                    </span>
                  </div>

                  {photo.days_since_previous !== null && (
                    <p className="text-xs text-zinc-400">
                      +{photo.days_since_previous}d since previous
                    </p>
                  )}

                  {photo.notes && (
                    <p className="text-xs text-zinc-300 break-words">
                      {photo.notes}
                    </p>
                  )}

                  <div className="pt-1 flex justify-end">
                    <button
                      type="button"
                      disabled={!token || isDeleting}
                      onClick={() => void handleDelete(photo)}
                      className="rounded-lg border border-red-500/30 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/60 disabled:opacity-50 cursor-pointer"
                    >
                      {isDeleting ? "Deleting..." : "Delete"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
