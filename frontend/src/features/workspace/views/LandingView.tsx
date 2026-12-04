"use client";

import { useEffect, useState } from "react";
import { GoogleSignInCard } from "@/features/auth/GoogleSignInCard";

export interface LandingViewProps {
  statusMessage: string;
  signedInEmail: string | null;
  errorMessage: string | null;
  onTokenReceived: (appToken: string, email: string | null) => void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
}

const PILLARS = [
  {
    index: "01",
    title: "Saved Workout Library",
    detail:
      "Store recurring templates—runs, sprints, strength blocks, or conditioning—and launch them straight into today's session.",
  },
  {
    index: "02",
    title: "Pose-Aligned Check-Ins",
    detail:
      "Capture baseline, progress, and goal photos with objective proportion ratios and structured coaching adjustments.",
  },
  {
    index: "03",
    title: "Adherence-Aware Plans",
    detail:
      "Daily sessions adapt around your weekly schedule, available equipment, injury constraints, and completed tasks.",
  },
] as const;

export function LandingView({
  statusMessage,
  signedInEmail,
  errorMessage,
  onTokenReceived,
  onStatusChange,
  onError,
}: LandingViewProps) {
  const [manualSheetOpen, setManualSheetOpen] = useState(false);
  const authSheetOpen = manualSheetOpen || Boolean(errorMessage);

  const closeSheet = () => {
    setManualSheetOpen(false);
    if (errorMessage) {
      onError(null);
    }
  };

  useEffect(() => {
    if (!authSheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setManualSheetOpen(false);
        if (errorMessage) {
          onError(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authSheetOpen, errorMessage, onError]);

  const handleTokenReceived = (appToken: string, email: string | null) => {
    setManualSheetOpen(false);
    onError(null);
    onTokenReceived(appToken, email);
  };

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#09090b] text-zinc-100 selection:bg-zinc-100 selection:text-zinc-950">
      {/* Subtle architectural top glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_65%_45%_at_50%_-10%,rgba(244,244,245,0.08),transparent)]"
      />

      {/* Minimal Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#09090b]/75 backdrop-blur-2xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6 sm:px-10">
          <div className="flex items-center gap-3">
            <span className="h-2 w-2 rounded-full bg-zinc-100" />
            <span className="text-[15px] font-medium tracking-[-0.02em] text-zinc-100">
              Kinetix
            </span>
            <span className="hidden rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-block">
              {statusMessage}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <a
              href="#capabilities"
              className="hidden text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-100 sm:inline-block"
            >
              Capabilities
            </a>
            <button
              type="button"
              onClick={() => {
                onError(null);
                setManualSheetOpen(true);
              }}
              className="rounded-full bg-zinc-100 px-4 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white active:scale-[0.99]"
            >
              {signedInEmail ? "Resume session" : "Sign in"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Editorial Stage */}
      <main className="relative mx-auto flex max-w-6xl flex-col px-6 pt-16 pb-24 sm:px-10 sm:pt-24 sm:pb-32">
        <section className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3.5 py-1 text-[11px] font-medium tracking-[0.08em] uppercase text-zinc-400">
            Training &amp; Physique System
          </p>

          <h1 className="text-4xl font-semibold tracking-[-0.035em] text-zinc-50 leading-[1.06] sm:text-6xl lg:text-[64px]">
            Daily training shaped by how you actually show up.
          </h1>

          <p className="mt-6 max-w-xl text-[15px] leading-relaxed text-zinc-400 sm:text-[17px]">
            Pair pose-aligned check-ins and your saved workout library with
            adaptive daily sessions tuned to your equipment, constraints, and
            real completion history.
          </p>

          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                onError(null);
                setManualSheetOpen(true);
              }}
              className="rounded-full bg-zinc-100 px-6 py-3 text-sm font-medium text-zinc-950 shadow-[0_1px_24px_rgba(255,255,255,0.12)] transition hover:bg-white active:scale-[0.99]"
            >
              Continue with Google
            </button>
            <a
              href="#capabilities"
              className="rounded-full border border-white/[0.1] bg-transparent px-6 py-3 text-sm font-medium text-zinc-300 transition hover:border-white/[0.2] hover:text-zinc-100"
            >
              Explore workspace
            </a>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="mt-6 w-full max-w-md rounded-2xl border border-red-500/25 bg-red-950/35 px-4 py-3 text-left text-xs leading-relaxed text-red-200 backdrop-blur-md"
            >
              {errorMessage}
            </div>
          )}
        </section>

        {/* Quiet Hairline Divider */}
        <div
          id="capabilities"
          className="mt-20 border-t border-white/[0.07] pt-14 sm:mt-28 sm:pt-16"
        >
          <div className="grid grid-cols-1 divide-y divide-white/[0.07] md:grid-cols-3 md:divide-x md:divide-y-0">
            {PILLARS.map((pillar, idx) => (
              <div
                key={pillar.index}
                className={[
                  "flex flex-col justify-between py-8 md:py-2",
                  idx === 0 ? "md:pr-8" : "",
                  idx === 1 ? "md:px-8" : "",
                  idx === 2 ? "md:pl-8" : "",
                ].join(" ")}
              >
                <div className="space-y-3">
                  <span className="font-mono text-[11px] tracking-widest text-zinc-500">
                    {pillar.index}
                  </span>
                  <h2 className="text-lg font-medium tracking-[-0.02em] text-zinc-100">
                    {pillar.title}
                  </h2>
                  <p className="text-sm leading-relaxed text-zinc-400">
                    {pillar.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      {/* Single-Instance Google Auth Modal / Sheet */}
      {authSheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Sign in to Kinetix"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              closeSheet();
            }
          }}
        >
          <div className="relative max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-[28px] border border-white/[0.1] bg-[#111114] p-2 shadow-2xl">
            <div className="flex items-center justify-between px-4 pt-3 pb-1">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                {statusMessage}
              </span>
              <button
                type="button"
                onClick={closeSheet}
                aria-label="Close sign in dialog"
                className="rounded-full px-2.5 py-1 text-xs text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              >
                Esc
              </button>
            </div>

            <GoogleSignInCard
              signedInEmail={signedInEmail}
              onTokenReceived={handleTokenReceived}
              onStatusChange={onStatusChange}
              onError={onError}
            />

            {errorMessage && (
              <div
                role="alert"
                className="mx-2 mb-2 rounded-2xl border border-red-500/25 bg-red-950/40 px-4 py-2.5 text-xs text-red-200"
              >
                {errorMessage}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
