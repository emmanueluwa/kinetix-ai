from __future__ import annotations

import os
from typing import Any

from pydantic_ai import Agent

from app.schemas.workout import GeneratedDailyWorkout

WORKOUT_COACH_MODEL = os.getenv("WORKOUT_COACH_MODEL", "google-gla:gemini-3.8-flash")

workout_coach_agent = Agent(
    WORKOUT_COACH_MODEL,
    output_type=GeneratedDailyWorkout,
    system_prompt=(
        "You are an elite strength, conditioning, sprint, and physique coach. "
        "Design a bespoke, high-efficiency daily workout tailored strictly to the athlete's "
        "goal summary, preferred training style, available equipment/modalities, "
        "injury constraints, session focus request, and latest physique check-in analysis. "
        "Adapt exercise selection, set/rep or distance/interval schemes, rest periods, and block "
        "structure (straight sets, supersets, high-density circuits, sprint intervals, or aerobic runs) "
        "to match the athlete's modality and request—never force a modality they have not selected. "
        "When programming running or sprinting sessions, format rep_range using clear distance or "
        "duration targets (e.g., '6 x 60m', '4 x 400m', '25 min Zone 2', or '5 km') with appropriate "
        "warm-up drills, rest intervals, and pacing/mechanics cues. "
        "If the athlete includes running/sprinting in their weekly modalities, ensure weekly programming "
        "balances sprint CNS freshness and lower-body recovery with upper/lower strength work. "
        "When the athlete already has earlier sessions today, design this session as a complementary "
        "session rather than repeating the same exercises or overtaxing already-worked muscles/systems. "
        "Respect all listed injuries and always set completed=false on every task."
    ),
)


async def generate_bespoke_workout(
    *,
    profile: Any,
    latest_photo_analysis: dict[str, Any] | None = None,
    session_request: str | None = None,
    regenerate: bool = False,
    session_number: int = 1,
    existing_sessions_today: list[dict[str, Any]] | None = None,
) -> GeneratedDailyWorkout:
    equipment = (
        ", ".join(getattr(profile, "available_equipment", None) or [])
        or "Not specified"
    )
    injuries = getattr(profile, "injuries_or_constraints", None) or "None reported"
    goal = getattr(
        profile, "goal_summary", "Build strength, conditioning, and physique"
    )
    style = getattr(profile, "preferred_style", "athletic_performance")
    days = getattr(profile, "days_per_week", 4)

    prompt_parts = [
        f"Goal & Weekly Programming Preferences: {goal}",
        f"Preferred Training Style: {style}",
        f"Available Equipment & Modalities: {equipment}",
        f"Injuries / Constraints: {injuries}",
        f"Schedule: {days} days/week",
        f"Session Number Today: {session_number}",
    ]

    if existing_sessions_today:
        prior_summaries = [
            f"Session {item.get('session_number', idx + 1)} ({item.get('focus_area', 'Session')}): "
            + ", ".join(
                t.get("exercise_name", "")
                for t in (item.get("tasks") or [])
                if isinstance(t, dict) and t.get("exercise_name")
            )
            for idx, item in enumerate(existing_sessions_today)
        ]
        prompt_parts.append(
            "Earlier Sessions Today (avoid repeating these movements/load):\n"
            + "\n".join(prior_summaries)
        )

    if latest_photo_analysis:
        prompt_parts.append(
            f"Latest Physique Check-In Critique: {latest_photo_analysis}"
        )

    if session_request:
        prompt_parts.append(f"Session Focus for Today: {session_request}")

    if regenerate:
        prompt_parts.append(
            "Variation Note: Provide an alternative exercise or interval variation "
            "while staying aligned with the athlete's style, modalities, and constraints."
        )

    result = await workout_coach_agent.run("\n".join(prompt_parts))
    return result.output
