"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";
const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, "");
const HEALTH_URL = `${API_BASE_URL}/health`;
const LOCAL_VIDEO_SRC = "/wake-preview.mp4";

const POLL_INTERVAL_MS = 2500;
const HEALTH_TIMEOUT_MS = 4000;
const MAX_CHECKS = 40;

type OverlayState = "booting" | "ready" | "slow";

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
  const [state, setState] = useState<OverlayState>("booting");
  const [checks, setChecks] = useState(0);
  const [videoAvailable, setVideoAvailable] = useState(true);
  const [runId, setRunId] = useState(0);

  const readyNotifiedRef = useRef(false);
  const onReadyRef = useRef(onReady);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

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

  const restartChecks = useCallback(() => {
    readyNotifiedRef.current = false;
    setChecks(0);
    setState("booting");
    setRunId((prev) => prev + 1);
  }, []);

  const handleDismiss = useCallback(() => {
    readyNotifiedRef.current = false;
    setChecks(0);
    setState("booting");
    onDismiss();
  }, [onDismiss]);

  useEffect(() => {
    if (!open) {
      return;
    }

    readyNotifiedRef.current = false;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;
    let attempt = 0;

    const poll = async () => {
      if (cancelled) {
        return;
      }

      if (attempt === 0) {
        setState("booting");
      }

      attempt += 1;
      setChecks(attempt);

      activeController = new AbortController();
      const timeoutId = setTimeout(() => {
        activeController?.abort();
      }, HEALTH_TIMEOUT_MS);

      const healthy = await checkHealth(activeController.signal);
      clearTimeout(timeoutId);

      if (cancelled) {
        return;
      }

      if (healthy) {
        setState("ready");
        if (!readyNotifiedRef.current) {
          readyNotifiedRef.current = true;
          onReadyRef.current?.();
        }
        return;
      }

      if (attempt >= MAX_CHECKS) {
        setState("slow");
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
    };
  }, [open, runId, checkHealth]);

  if (!open) {
    return null;
  }

  const pillLabel =
    state === "ready"
      ? "Ready"
      : state === "slow"
        ? "Still starting"
        : "Preparing your workspace";

  const title =
    state === "ready"
      ? "Everything is ready"
      : state === "slow"
        ? "Taking a little longer than usual"
        : "We are booting up the system to prepare for use";

  const subtitle =
    state === "ready"
      ? "Your session is ready. Continue to the website whenever you're set."
      : state === "slow"
        ? "The system is still finishing startup. You can continue to the website now or check again."
        : reason ||
          "We are booting up the system to prepare for use. Hang tight for just a moment.";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wake-overlay-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/95 p-4 text-zinc-100 backdrop-blur-md"
    >
      <div className="w-full max-w-xl rounded-2xl border border-zinc-800 bg-zinc-900/95 p-6 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-800/80 px-3 py-1 text-xs font-medium text-zinc-200">
            <span
              className={`h-2 w-2 rounded-full ${
                state === "ready"
                  ? "bg-emerald-400"
                  : state === "slow"
                    ? "bg-amber-400"
                    : "animate-pulse bg-sky-400"
              }`}
            />
            {pillLabel}
          </span>

          <span className="font-mono text-xs text-zinc-400">
            {state === "ready"
              ? "Ready"
              : `Checks: ${Math.min(checks, MAX_CHECKS)}/${MAX_CHECKS}`}
          </span>
        </div>

        <h2
          id="wake-overlay-title"
          className="mt-3 text-xl font-semibold tracking-tight text-white"
        >
          {title}
        </h2>

        <p className="mt-2 text-sm leading-relaxed text-zinc-300">{subtitle}</p>

        {videoAvailable && (
          <div className="mt-5 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
            <div className="aspect-video w-full">
              <video
                src={LOCAL_VIDEO_SRC}
                autoPlay
                loop
                muted
                playsInline
                onError={() => setVideoAvailable(false)}
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={restartChecks}
            className="rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700 cursor-pointer"
          >
            Check again
          </button>

          <button
            type="button"
            onClick={handleDismiss}
            className={`rounded-lg px-5 py-2.5 text-sm font-semibold transition cursor-pointer ${
              state === "ready"
                ? "bg-emerald-400 text-zinc-950 hover:bg-emerald-300"
                : "bg-sky-500 text-zinc-950 hover:bg-sky-400"
            }`}
          >
            Continue to website
          </button>
        </div>
      </div>
    </div>
  );
}
