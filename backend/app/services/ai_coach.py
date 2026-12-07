from __future__ import annotations

import logging
import os
from datetime import date
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field
from pydantic_ai import Agent, BinaryContent
from pydantic_ai.models.xai import XaiModel
from pydantic_ai.providers.xai import XaiProvider
from pydantic_ai.settings import ModelSettings

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)

_ASSESSMENT_MAX_TOKENS = 520
_CRITIQUE_MAX_TOKENS = 320
_WORKOUT_MAX_TOKENS = 720
_MAX_SAVED_WORKOUTS_IN_CONTEXT = 6
_MAX_SAVED_WORKOUT_DESC_CHARS = 90


class CoachingVerdict(StrEnum):
    STAY_THE_COURSE = "stay_the_course"
    TIGHTEN_NUTRITION = "tighten_nutrition"
    INCREASE_FUEL = "increase_fuel"
    PIVOT_VOLUME = "pivot_volume"
    DELOAD_RECOVER = "deload_recover"


_VALID_VERDICTS = {member.value for member in CoachingVerdict}


class WorkoutAdjustment(BaseModel):
    priority_muscle_groups: list[str] = Field(min_length=1, max_length=3)
    volume_and_density_directive: str
    next_session_focus_prompt: str


class DietAdjustment(BaseModel):
    caloric_stance: str
    protein_and_macro_priority: str
    immediate_weekly_habit: str


class PhysiqueAssessment(BaseModel):
    current_shape_summary: str
    delta_since_last_checkin: str
    gap_to_goal: str
    verdict: CoachingVerdict
    workout_adjustment: WorkoutAdjustment
    diet_adjustment: DietAdjustment


class PhysiqueCritique(BaseModel):
    summary: str
    proportion_observations: list[str] = Field(default_factory=list, max_length=5)
    recommended_training_focus: list[str] = Field(default_factory=list, max_length=4)


class WorkoutTaskOutput(BaseModel):
    exercise_name: str
    target_muscle: str
    equipment_used: str
    sets: int = Field(ge=1, le=10)
    rep_range: str
    rest_seconds: int = Field(ge=15, le=240)
    execution_cue: str
    completed: bool = Field(default=False)


class WorkoutPlanOutput(BaseModel):
    focus_area: str
    rationale: str
    tasks: list[WorkoutTaskOutput] = Field(min_length=3, max_length=7)


def _same_bytes(a: bytes | None, b: bytes | None) -> bool:
    if a is None or b is None:
        return False
    if a is b:
        return True
    return len(a) == len(b) and a == b


def _resolve_xai_api_key(settings: Settings) -> str:
    if settings.xai_api_key is not None:
        secret = settings.xai_api_key.get_secret_value().strip()
        if secret:
            return secret
    env_key = (os.environ.get("XAI_API_KEY") or "").strip()
    if env_key:
        return env_key
    raise RuntimeError("XAI_API_KEY is not configured. Set XAI_API_KEY in backend/.env or your environment.")


def _build_xai_model(settings: Settings) -> XaiModel:
    api_key = _resolve_xai_api_key(settings)
    provider = XaiProvider(
        api_key=api_key,
        timeout=settings.ai_timeout_seconds,
    )
    return XaiModel(settings.xai_model, provider=provider)


def _model_settings_with_cap(timeout_s: float, max_tokens: int) -> ModelSettings:
    try:
        return ModelSettings(request_timeout=timeout_s, max_tokens=max_tokens)
    except TypeError:
        return ModelSettings(request_timeout=timeout_s)


class AICoachService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._model = _build_xai_model(self.settings)
        timeout_s = max(5.0, float(self.settings.ai_timeout_seconds))
        self._model_settings = _model_settings_with_cap(timeout_s, _WORKOUT_MAX_TOKENS)

        self._assessment_agent = Agent(
            self._model,
            output_type=PhysiqueAssessment,
            model_settings=_model_settings_with_cap(timeout_s, _ASSESSMENT_MAX_TOKENS),
            system_prompt=(
                "Direct physique and strength coach. Output concise, factual JSON.\n"
                "- Tie workout_adjustment to visible proportions, posture, and goals.\n"
                "- Tie diet_adjustment to physique vs. goal and adherence (no aggressive deficits on low adherence).\n"
                "- Make next_session_focus_prompt a direct workout directive."
            ),
        )

        self._physique_agent = Agent(
            self._model,
            output_type=PhysiqueCritique,
            model_settings=_model_settings_with_cap(timeout_s, _CRITIQUE_MAX_TOKENS),
            system_prompt=(
                "Direct physique and biomechanics coach. Analyze check-in/reference images and metrics. "
                "Output concise observations and priority training focus areas."
            ),
        )

        self._workout_agent = Agent(
            self._model,
            output_type=WorkoutPlanOutput,
            model_settings=_model_settings_with_cap(timeout_s, _WORKOUT_MAX_TOKENS),
            system_prompt=(
                "Elite strength and physique coach. Output a concise daily workout matching style, goal, "
                "equipment, injury limits, saved workouts, physique priorities, and focus request. "
                "Use only available equipment, honor injury constraints, keep cues short, set completed=false."
            ),
        )

    @staticmethod
    def build_fallback_assessment(
        *,
        role_label: str,
        goal_summary: str,
        preferred_style: str,
        days_since_previous: int | None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "current_shape_summary": (
                f"{role_label.capitalize()} physique check-in aligned and saved; "
                "AI coaching summary temporarily unavailable."
            ),
            "delta_since_last_checkin": (
                f"{days_since_previous} day(s) since prior check-in."
                if days_since_previous is not None
                else "Initial check-in in series."
            ),
            "gap_to_goal": f"Continue progressing toward: {goal_summary}",
            "verdict": CoachingVerdict.STAY_THE_COURSE.value,
            "workout_adjustment": {
                "priority_muscle_groups": ["Full Body"],
                "volume_and_density_directive": (
                    "Maintain planned sets, clean technique, and consistent rest periods."
                ),
                "next_session_focus_prompt": (f"Generate a {preferred_style} session aligned with: {goal_summary}."),
            },
            "diet_adjustment": {
                "caloric_stance": "Goal-aligned energy balance",
                "protein_and_macro_priority": ("Prioritize daily protein target and steady hydration."),
                "immediate_weekly_habit": ("Stay consistent with meals and sleep over the next 7 days."),
            },
        }
        payload["body_composition_summary"] = payload["current_shape_summary"]
        payload["recommended_training_focus"] = payload["workout_adjustment"]["priority_muscle_groups"]
        return payload

    @staticmethod
    def build_fallback_workout(
        *,
        plan_date: date,
        goal_summary: str,
        preferred_style: str,
        available_equipment: list[str],
        session_request: str | None = None,
        saved_workouts: list[dict[str, Any]] | None = None,
    ) -> WorkoutPlanOutput:
        equipment_label = ", ".join(available_equipment) if available_equipment else "Bodyweight"
        saved_name = ""
        if saved_workouts and isinstance(saved_workouts[0], dict):
            saved_name = str(saved_workouts[0].get("name") or "").strip()

        raw_focus = (
            (session_request or "").strip() or saved_name or f"{preferred_style.replace('_', ' ').title()} Session"
        )
        focus_label = (raw_focus or "Full Body Session")[:120]

        return WorkoutPlanOutput(
            focus_area=focus_label,
            rationale=(
                f"Prepared using a fallback template for {plan_date.isoformat()} "
                f"because the AI coach timed out. Aligned with: {goal_summary}."
            ),
            tasks=[
                WorkoutTaskOutput(
                    exercise_name="Dynamic Warm-Up & Mobility Flow",
                    target_muscle="Full Body",
                    equipment_used="Bodyweight",
                    sets=2,
                    rep_range="45s per movement",
                    rest_seconds=30,
                    execution_cue="Move smoothly through full range without rushing.",
                    completed=False,
                ),
                WorkoutTaskOutput(
                    exercise_name=f"Primary Session Block: {focus_label[:60]}",
                    target_muscle="Primary Focus",
                    equipment_used=equipment_label,
                    sets=4,
                    rep_range="8-12 reps or 40s work",
                    rest_seconds=60,
                    execution_cue="Control eccentric tempo and maintain clean form.",
                    completed=False,
                ),
                WorkoutTaskOutput(
                    exercise_name="Core & Conditioning Finisher",
                    target_muscle="Core & Conditioning",
                    equipment_used="Bodyweight",
                    sets=3,
                    rep_range="30-45s work / 30s rest",
                    rest_seconds=30,
                    execution_cue="Breathe steadily and keep core braced.",
                    completed=False,
                ),
            ],
        )

    @staticmethod
    def normalize_assessment_payload(
        raw_analysis: dict[str, Any] | None,
        *,
        role_label: str,
        days_delta: int | None,
    ) -> dict[str, Any]:
        raw = raw_analysis if isinstance(raw_analysis, dict) else {}
        workout_raw = raw.get("workout_adjustment")
        diet_raw = raw.get("diet_adjustment")

        priority_groups: list[str] = []
        if isinstance(workout_raw, dict) and isinstance(workout_raw.get("priority_muscle_groups"), list):
            priority_groups = [str(m).strip() for m in workout_raw["priority_muscle_groups"] if str(m).strip()]
        if not priority_groups and isinstance(raw.get("recommended_training_focus"), list):
            priority_groups = [str(m).strip() for m in raw["recommended_training_focus"] if str(m).strip()]
        if not priority_groups:
            priority_groups = ["Compound strength & conditioning"]

        default_focus_prompt = (
            f"Prioritize {', '.join(priority_groups[:3])} with disciplined rest and progressive compound overload."
        )

        workout_adjustment = {
            "priority_muscle_groups": priority_groups[:3],
            "volume_and_density_directive": (
                workout_raw.get("volume_and_density_directive")
                if isinstance(workout_raw, dict) and workout_raw.get("volume_and_density_directive")
                else "Complete structured compound sets with controlled rest intervals."
            ),
            "next_session_focus_prompt": (
                workout_raw.get("next_session_focus_prompt")
                if isinstance(workout_raw, dict) and workout_raw.get("next_session_focus_prompt")
                else default_focus_prompt
            ),
        }

        diet_adjustment = {
            "caloric_stance": (
                diet_raw.get("caloric_stance")
                if isinstance(diet_raw, dict) and diet_raw.get("caloric_stance")
                else "Goal-aligned energy balance"
            ),
            "protein_and_macro_priority": (
                diet_raw.get("protein_and_macro_priority")
                if isinstance(diet_raw, dict) and diet_raw.get("protein_and_macro_priority")
                else "Prioritize daily protein target and steady hydration."
            ),
            "immediate_weekly_habit": (
                diet_raw.get("immediate_weekly_habit")
                if isinstance(diet_raw, dict) and diet_raw.get("immediate_weekly_habit")
                else "Maintain consistent meal timing and whole-food portions this week."
            ),
        }

        raw_verdict = str(raw.get("verdict") or "").strip().lower()
        verdict = raw_verdict if raw_verdict in _VALID_VERDICTS else CoachingVerdict.STAY_THE_COURSE.value

        return {
            "current_shape_summary": (
                raw.get("current_shape_summary")
                or raw.get("body_composition_summary")
                or raw.get("summary")
                or f"{role_label.capitalize()} physique check-in recorded."
            ),
            "delta_since_last_checkin": (
                raw.get("delta_since_last_checkin")
                or (
                    f"{days_delta} day(s) since prior check-in."
                    if days_delta is not None
                    else "Initial check-in in series."
                )
            ),
            "gap_to_goal": (raw.get("gap_to_goal") or "Align proportions and conditioning with target goal."),
            "verdict": verdict,
            "workout_adjustment": workout_adjustment,
            "diet_adjustment": diet_adjustment,
        }

    @staticmethod
    def build_workout_coaching_context(
        *,
        plan_date: date,
        goal_summary: str,
        preferred_style: str,
        days_per_week: int,
        available_equipment: list[str],
        injuries_or_constraints: str | None,
        adherence_summary: str,
        latest_assessment: dict[str, Any] | None,
        session_request: str | None,
        regenerate: bool,
        saved_workouts: list[dict[str, Any]] | None = None,
    ) -> str:
        lines: list[str] = [
            f"Date: {plan_date.isoformat()}",
            f"Goal: {goal_summary}",
            f"Style: {preferred_style} ({days_per_week}d/wk)",
            f"Equipment: {', '.join(available_equipment) or 'Bodyweight only'}",
            f"Adherence: {adherence_summary}",
        ]
        if injuries_or_constraints:
            lines.append(f"Injuries: {injuries_or_constraints}")

        saved_lines: list[str] = []
        for item in (saved_workouts or [])[:_MAX_SAVED_WORKOUTS_IN_CONTEXT]:
            if isinstance(item, dict) and item.get("name"):
                name = str(item["name"]).strip()
                desc = str(item.get("description") or "").strip()[:_MAX_SAVED_WORKOUT_DESC_CHARS]
                saved_lines.append(f"- {name}: {desc}" if desc else f"- {name}")
        if saved_lines:
            lines.append("Saved Workouts:\n" + "\n".join(saved_lines))

        if latest_assessment is not None:
            wa = latest_assessment["workout_adjustment"]
            lines.append(
                "Latest Assessment:\n"
                f"Verdict: {latest_assessment['verdict']} | "
                f"Focus: {', '.join(wa['priority_muscle_groups'])}\n"
                f"Shape: {latest_assessment['current_shape_summary']}\n"
                f"Gap: {latest_assessment['gap_to_goal']}\n"
                f"Directive: {wa['volume_and_density_directive']}\n"
                f"Focus Prompt: {wa['next_session_focus_prompt']}"
            )

        if session_request:
            lines.append(f"Session Request: {session_request}")
        if regenerate:
            lines.append("Regenerate: Yes")

        return "\n".join(lines)

    async def evaluate_checkin(
        self,
        *,
        current_webp: bytes,
        previous_webp: bytes | None = None,
        baseline_webp: bytes | None = None,
        goal_summary: str,
        preferred_style: str,
        adherence_summary: str,
        days_since_previous: int | None = None,
    ) -> PhysiqueAssessment:
        if not current_webp:
            raise ValueError("current_webp must be non-empty.")

        days_label = str(days_since_previous) if days_since_previous is not None else "Baseline"
        context_block = (
            f"Goal: {goal_summary}\n"
            f"Style: {preferred_style}\n"
            f"Adherence: {adherence_summary}\n"
            f"Days Since Last Check-in: {days_label}"
        )

        content: list[str | BinaryContent] = [
            context_block,
            "Current photo:",
            BinaryContent(data=current_webp, media_type="image/webp"),
        ]

        if previous_webp and not _same_bytes(previous_webp, current_webp):
            content.extend(
                [
                    "Previous photo:",
                    BinaryContent(data=previous_webp, media_type="image/webp"),
                ]
            )

        if (
            baseline_webp
            and not _same_bytes(baseline_webp, current_webp)
            and not _same_bytes(baseline_webp, previous_webp)
        ):
            content.extend(
                [
                    "Baseline photo:",
                    BinaryContent(data=baseline_webp, media_type="image/webp"),
                ]
            )

        result = await self._assessment_agent.run(content)
        return result.output

    async def analyze_physique(
        self,
        *,
        current_webp: bytes,
        baseline_webp: bytes | None = None,
        goal_webp: bytes | None = None,
        metrics_context: str,
    ) -> PhysiqueCritique:
        if not current_webp:
            raise ValueError("current_webp must be non-empty.")

        content: list[str | BinaryContent] = [
            metrics_context,
            "Current photo:",
            BinaryContent(data=current_webp, media_type="image/webp"),
        ]

        if baseline_webp and not _same_bytes(baseline_webp, current_webp):
            content.extend(
                [
                    "Baseline photo:",
                    BinaryContent(data=baseline_webp, media_type="image/webp"),
                ]
            )

        if goal_webp and not _same_bytes(goal_webp, current_webp) and not _same_bytes(goal_webp, baseline_webp):
            content.extend(
                [
                    "Goal photo:",
                    BinaryContent(data=goal_webp, media_type="image/webp"),
                ]
            )

        result = await self._physique_agent.run(content)
        return result.output

    async def generate_daily_workout(
        self,
        *,
        coaching_context: str,
    ) -> WorkoutPlanOutput:
        result = await self._workout_agent.run(coaching_context)
        return result.output
