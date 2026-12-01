"use client";

import { useState } from "react";
import { useKinetixWorkspace } from "@/features/workspace/useKinetixWorkspace";
import { LandingView } from "@/features/workspace/views/LandingView";
import { TodayView } from "@/features/workspace/views/TodayView";
import { CheckinsView } from "@/features/workspace/views/CheckinsView";
import { ProfileView } from "@/features/workspace/views/ProfileView";

type ActiveTab = "today" | "checkins" | "profile";

export default function KinetixAppPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("today");
  const workspace = useKinetixWorkspace();

  if (!workspace.token) {
    return (
      <LandingView
        statusMessage={workspace.statusMessage}
        signedInEmail={workspace.signedInEmail}
        errorMessage={workspace.errorMessage}
        onTokenReceived={(appToken, email) => {
          workspace.applyAuthenticatedToken(appToken, email);
          setActiveTab("today");
        }}
        onStatusChange={workspace.setStatusMessage}
        onError={workspace.handleSignInError}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100">
      <header className="sticky top-0 z-20 border-b border-zinc-800/70 bg-[#09090b]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <span className="text-base font-semibold tracking-tight text-zinc-100">
              Kinetix
            </span>
            <span className="hidden sm:inline-block text-xs font-mono text-zinc-500">
              {workspace.statusMessage}
            </span>
          </div>

          <nav
            aria-label="Primary workspace sections"
            className="inline-flex rounded-full border border-zinc-800 bg-zinc-900/90 p-1 text-xs font-medium"
          >
            {(
              [
                { id: "today", label: "Today" },
                { id: "checkins", label: "Check-Ins" },
                { id: "profile", label: "Profile" },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-full px-4 py-1.5 transition cursor-pointer ${
                    active
                      ? "bg-zinc-100 text-zinc-950 font-semibold shadow-xs"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => {
              workspace.applyAuthenticatedToken("");
              setActiveTab("today");
            }}
            className="rounded-full border border-zinc-800 bg-zinc-900/70 hover:bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl space-y-8 px-5 py-8 sm:px-8 sm:py-10">
        {workspace.errorMessage && (
          <div
            role="alert"
            className="rounded-2xl border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
          >
            {workspace.errorMessage}
          </div>
        )}

        {activeTab === "today" && (
          <TodayView
            token={workspace.token}
            profile={workspace.profile}
            savedWorkouts={workspace.savedWorkouts}
            latestAnalysis={workspace.latestAnalysis}
            activeWorkout={workspace.activeWorkout}
            todayWorkouts={workspace.todayWorkouts}
            totalCount={workspace.totalCount}
            externalFocusRequest={workspace.externalFocusRequest}
            onUseSavedWorkoutDirectly={async (item, options) => {
              await workspace.handleUseSavedWorkoutDirectly(item, options);
              setActiveTab("today");
            }}
            onDeleteScheduledWorkout={workspace.handleDeleteScheduledWorkout}
            onDeleteSavedWorkout={workspace.handleDeleteSavedWorkout}
            onStatusChange={workspace.setStatusMessage}
            onError={workspace.setErrorMessage}
            onExternalFocusConsumed={(id) =>
              workspace.setExternalFocusRequest((curr) =>
                curr?.id === id ? null : curr,
              )
            }
            onWorkoutChange={workspace.setActiveWorkout}
            onSessionsChange={workspace.setTodayWorkouts}
          />
        )}

        {activeTab === "checkins" && (
          <CheckinsView
            token={workspace.token}
            checkins={workspace.checkins}
            totalCount={workspace.totalCount}
            order={workspace.order}
            loadingHistory={workspace.loadingHistory}
            onStatusChange={workspace.setStatusMessage}
            onError={workspace.setErrorMessage}
            onPhotoProcessed={async (analysis) => {
              if (analysis) {
                workspace.setLatestAnalysis(analysis);
              }
              await workspace.refreshProfileAndHistory(
                workspace.token!,
                workspace.order,
              );
            }}
            onApplyWorkoutFocus={async (focusPrompt) => {
              setActiveTab("today");
              return workspace.handleApplyWorkoutFocus(focusPrompt);
            }}
            onOrderChange={workspace.handleOrderChange}
            onRefresh={() =>
              workspace.token
                ? workspace.loadHistory(workspace.token, workspace.order)
                : Promise.resolve()
            }
            onPhotoDeleted={workspace.handlePhotoDeleted}
          />
        )}

        {activeTab === "profile" && (
          <ProfileView
            token={workspace.token}
            profile={workspace.profile}
            onProfileSaved={(updated) => {
              workspace.setProfile(updated);
              workspace.setStatusMessage("Profile updated");
            }}
            onSavedWorkoutsChange={workspace.setSavedWorkouts}
            onStatusChange={workspace.setStatusMessage}
            onError={workspace.setErrorMessage}
          />
        )}
      </main>
    </div>
  );
}
