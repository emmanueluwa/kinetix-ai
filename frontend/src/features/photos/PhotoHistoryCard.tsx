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
    <section className="rounded-3xl border border-zinc-800/80 bg-zinc-900/50 p-6 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-zinc-100">
            Progress Archive
          </h2>
          <p className="text-sm text-zinc-400 mt-0.5">
            {totalCount} {totalCount === 1 ? "check-in" : "check-ins"} recorded
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => onOrderChange(order === "asc" ? "desc" : "asc")}
            className="rounded-full border border-zinc-800 bg-zinc-950 px-3.5 py-2 font-medium text-zinc-200 hover:bg-zinc-900 transition cursor-pointer"
          >
            {order === "desc" ? "Newest first" : "Oldest first"}
          </button>
          <button
            type="button"
            disabled={loading || !token}
            onClick={() => void onRefresh()}
            className="rounded-full border border-zinc-800 bg-zinc-950 px-3.5 py-2 font-medium text-zinc-200 hover:bg-zinc-900 disabled:opacity-40 transition cursor-pointer"
          >
            {loading ? "Syncing..." : "Refresh"}
          </button>
        </div>
      </div>

      {deleteError && (
        <div
          role="alert"
          className="rounded-2xl border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
        >
          {deleteError}
        </div>
      )}

      {checkins.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800/70 bg-zinc-950/60 p-8 text-center">
          <p className="text-sm text-zinc-400">
            No physique check-ins yet. Upload a baseline or progress photo to
            begin tracking visual changes.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {checkins.map((photo) => {
            const isDeleting = deletingId === photo.id;

            return (
              <article
                key={photo.id}
                className="overflow-hidden rounded-2xl border border-zinc-800/80 bg-zinc-950/80 flex flex-col justify-between"
              >
                <div className="aspect-[3/4] w-full overflow-hidden bg-zinc-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.preview_url}
                    alt={`${photo.pose_label} check-in`}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full bg-zinc-900 border border-zinc-800 px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-zinc-200">
                      {photo.pose_label}
                    </span>
                    <span className="text-xs font-mono text-zinc-400">
                      {formatUtcDate(photo.created_at)}
                    </span>
                  </div>

                  {photo.days_since_previous !== null && (
                    <p className="text-xs text-emerald-400/90 font-medium">
                      +{photo.days_since_previous}d since previous check-in
                    </p>
                  )}

                  {photo.notes && (
                    <p className="text-xs text-zinc-300 leading-relaxed break-words">
                      {photo.notes}
                    </p>
                  )}

                  <div className="pt-2 flex justify-end border-t border-zinc-900">
                    <button
                      type="button"
                      disabled={!token || isDeleting}
                      onClick={() => void handleDelete(photo)}
                      className="rounded-full px-3 py-1 text-xs font-medium text-red-300/90 hover:bg-red-950/60 hover:text-red-200 disabled:opacity-40 transition cursor-pointer"
                    >
                      {isDeleting ? "Removing..." : "Delete"}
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
