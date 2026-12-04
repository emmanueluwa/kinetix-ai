// frontend/src/features/workspace/views/LandingView.tsx
"use client";

import { GoogleSignInCard } from "@/features/auth/GoogleSignInCard";

export interface LandingViewProps {
  statusMessage: string;
  signedInEmail: string | null;
  errorMessage: string | null;
  onTokenReceived: (appToken: string, email: string | null) => void;
  onStatusChange: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function LandingView({
  statusMessage,
  signedInEmail,
  errorMessage,
  onTokenReceived,
  onStatusChange,
  onError,
}: LandingViewProps) {
  const handleTokenReceived = (appToken: string, email: string | null) => {
    onError(null);
    onTokenReceived(appToken, email);
  };

  const handleStatusChange = (msg: string) => {
    onStatusChange(msg);
  };

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="border-b border-zinc-800/70 bg-[#09090b]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <span className="text-base font-semibold tracking-tight text-zinc-100">
            Kinetix
          </span>
          <span aria-live="polite" className="text-xs font-mono text-zinc-500">
            {statusMessage}
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-col justify-center gap-10 px-5 py-12 sm:px-8 sm:py-16">
        <section className="max-w-2xl space-y-4">
          <p className="text-xs font-semibold uppercase tracking-widest text-zinc-400">
            Kinetix Training &amp; Physique
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-100 leading-tight sm:text-5xl">
            Adaptive daily workouts shaped by your check-ins, adherence, and
            saved sessions.
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed sm:text-base">
            Track pose-aligned progress check-ins, store your personal workout
            library, and generate daily sessions that respect your available
            equipment, constraints, and recent execution.
          </p>
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5 space-y-1.5">
            <h2 className="text-sm font-semibold text-zinc-100">
              Saved Workout Library
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Define your recurring session types and descriptions—runs,
              sprints, strength blocks, or conditioning—and load them directly
              into today&apos;s session.
            </p>
          </div>

          <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5 space-y-1.5">
            <h2 className="text-sm font-semibold text-zinc-100">
              Pose-Aligned Check-Ins
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Log baseline, progress, and goal photos with proportion metrics
              and structured training and nutrition adjustments.
            </p>
          </div>

          <div className="rounded-3xl border border-zinc-800/80 bg-zinc-900/45 p-5 space-y-1.5">
            <h2 className="text-sm font-semibold text-zinc-100">
              Adherence-Aware Plans
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Every plan accounts for your weekly cadence, equipment, injury
              constraints, and recent task completion.
            </p>
          </div>
        </section>

        <section className="max-w-xl space-y-4">
          <GoogleSignInCard
            signedInEmail={signedInEmail}
            onTokenReceived={handleTokenReceived}
            onStatusChange={handleStatusChange}
            onError={onError}
          />

          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
            >
              {errorMessage}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
