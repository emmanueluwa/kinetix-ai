"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { BackendWakeOverlay } from "./BackendWakeOverlay";

export const BACKEND_WAKING_EVENT = "kinetix:backend-waking";

const DEFAULT_BOOTING_MESSAGE =
  "We are booting up the system to prepare for use. Hang tight for just a moment.";

export interface BackendWakeEventDetail {
  reason?: string;
}

interface BackendWakeContextValue {
  isWakingOverlayOpen: boolean;
  wakeReason: string | null;
  openWakeOverlay: (reason?: string) => void;
  closeWakeOverlay: () => void;
}

const BackendWakeContext = createContext<BackendWakeContextValue | null>(null);

export function useBackendWake(): BackendWakeContextValue {
  const ctx = useContext(BackendWakeContext);
  if (!ctx) {
    throw new Error("useBackendWake must be used within Providers.");
  }
  return ctx;
}

export function notifyBackendWaking(reason?: string): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<BackendWakeEventDetail>(BACKEND_WAKING_EVENT, {
      detail: { reason: reason?.trim() || DEFAULT_BOOTING_MESSAGE },
    }),
  );
}

function looksLikeColdStartError(value: unknown): string | null {
  const message =
    value instanceof Error
      ? value.message
      : typeof value === "string"
        ? value
        : "";
  const lower = message.toLowerCase();
  if (!lower) {
    return null;
  }
  if (
    lower.includes("server warm-up") ||
    lower.includes("starting up") ||
    lower.includes("took longer than expected") ||
    lower.includes("unable to reach the server") ||
    lower.includes("unable to reach the service") ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror")
  ) {
    return DEFAULT_BOOTING_MESSAGE;
  }
  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const clientId = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "").trim();
  const [isWakingOverlayOpen, setIsWakingOverlayOpen] = useState(false);
  const [wakeReason, setWakeReason] = useState<string | null>(
    DEFAULT_BOOTING_MESSAGE,
  );

  const openWakeOverlay = useCallback((reason?: string) => {
    setWakeReason(reason?.trim() || DEFAULT_BOOTING_MESSAGE);
    setIsWakingOverlayOpen(true);
  }, []);

  const closeWakeOverlay = useCallback(() => {
    setIsWakingOverlayOpen(false);
  }, []);

  useEffect(() => {
    const handleCustomWake = (event: Event) => {
      const customEvent = event as CustomEvent<BackendWakeEventDetail>;
      openWakeOverlay(customEvent.detail?.reason);
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const matchedReason = looksLikeColdStartError(event.reason);
      if (matchedReason) {
        openWakeOverlay(matchedReason);
      }
    };

    const handleWindowError = (event: ErrorEvent) => {
      const matchedReason = looksLikeColdStartError(
        event.error ?? event.message,
      );
      if (matchedReason) {
        openWakeOverlay(matchedReason);
      }
    };

    window.addEventListener(BACKEND_WAKING_EVENT, handleCustomWake);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);
    window.addEventListener("error", handleWindowError);

    return () => {
      window.removeEventListener(BACKEND_WAKING_EVENT, handleCustomWake);
      window.removeEventListener(
        "unhandledrejection",
        handleUnhandledRejection,
      );
      window.removeEventListener("error", handleWindowError);
    };
  }, [openWakeOverlay]);

  const wrappedContent = (
    <BackendWakeContext.Provider
      value={{
        isWakingOverlayOpen,
        wakeReason,
        openWakeOverlay,
        closeWakeOverlay,
      }}
    >
      {children}
      <BackendWakeOverlay
        open={isWakingOverlayOpen}
        reason={wakeReason}
        onDismiss={closeWakeOverlay}
      />
    </BackendWakeContext.Provider>
  );

  if (!clientId) {
    return wrappedContent;
  }

  return (
    <GoogleOAuthProvider clientId={clientId}>
      {wrappedContent}
    </GoogleOAuthProvider>
  );
}
