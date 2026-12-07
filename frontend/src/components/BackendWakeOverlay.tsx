"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";
const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, "");
const HEALTH_URL = `${API_BASE_URL}/health`;
const YOUTUBE_EMBED_URL =
  "https://www.youtube.com/embed/pctetuh6GZI?autoplay=1&mute=1&playsinline=1";
const POLL_INTERVAL_MS = 2500;
const HEALTH_TIMEOUT_MS = 4000;

export interface BackendWakeOverlayProps {
  open: boolean;
  onDismiss: () => void;
  onReady?: () => void;
  reason?: string | null;
}

export function BackendWakeOverlay({
  open,
  onDismiss,
  onReady,
  reason,
}: BackendWakeOverlayProps) {
  const [isAwake, setIsAwake] = useState(false);
  const [pollCount, setPollCount] = useState(0);
  const readyNotifiedRef = useRef(false);

  const checkHealth = useCallback(
    async (signal: AbortSignal): Promise<boolean> => {
      try {
        const response = await fetch(HEALTH_URL, {
          method: "GET",
          cache: "no-store",
          signal,
        });
        return response.ok;
      } catch {
        return false;
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    readyNotifiedRef.current = false;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;

    const poll = async () => {
      if (cancelled) {
        return;
      }
      activeController = new AbortController();
      const timeoutId = setTimeout(() => {
        activeController?.abort();
      }, HEALTH_TIMEOUT_MS);

      const healthy = await checkHealth(activeController.signal);
      clearTimeout(timeoutId);

      if (cancelled) {
        return;
      }

      setPollCount((prev) => prev + 1);

      if (healthy) {
        setIsAwake(true);
        if (!readyNotifiedRef.current) {
          readyNotifiedRef.current = true;
          onReady?.();
        }
        return;
      }

      timerId = setTimeout(poll, POLL_INTERVAL_MS);
    };

    timerId = setTimeout(poll, 0);

    return () => {
      cancelled = true;
      activeController?.abort();
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
      readyNotifiedRef.current = false;
      setIsAwake(false);
      setPollCount(0);
    };
  }, [open, checkHealth, onReady]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wake-overlay-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/95 p-4 text-zinc-100 backdrop-blur-md"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900/95 p-6 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-800/80 px-3 py-1 text-xs font-medium text-zinc-200">
              <span
                className={`h-2 w-2 rounded-full ${
                  isAwake ? "bg-emerald-400" : "animate-pulse bg-amber-400"
                }`}
              />
              {isAwake ? "Backend Online" : "Render Spun Down — Waking Up"}
            </span>
            <h2
              id="wake-overlay-title"
              className="mt-3 text-xl font-semibold tracking-tight text-white"
            >
              {isAwake
                ? "Kinetix AI backend is ready"
                : "Spinning up the Kinetix AI backend..."}
            </h2>
          </div>

          <span className="font-mono text-xs text-zinc-400">
            {isAwake ? "200 OK" : `Checks: ${pollCount}`}
          </span>
        </div>

        <p className="mt-2 text-sm text-zinc-300">
          {isAwake
            ? "Startup checks passed. Click Return to site to continue."
            : reason ||
              "Idle Render instances spin down automatically. Watch while the server boots."}
        </p>

        <div className="mt-5 overflow-hidden rounded-xl border border-zinc-800 bg-black">
          <div className="aspect-video w-full">
            <iframe
              src={YOUTUBE_EMBED_URL}
              title="Waking up Kinetix AI"
              className="h-full w-full border-0"
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
            />
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700"
          >
            Continue in background
          </button>

          <button
            type="button"
            disabled={!isAwake}
            onClick={onDismiss}
            className="rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
          >
            {isAwake ? "Return to site" : "Waiting for server..."}
          </button>
        </div>
      </div>
    </div>
  );
}
