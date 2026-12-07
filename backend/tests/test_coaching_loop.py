from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Callable
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.v1.endpoints import (
    get_ai_coach,
    get_db_session,
    get_normalizer,
    get_storage,
)
from app.api.v1.endpoints import (
    router as v1_router,
)
from app.core.security import AuthenticatedUser, get_current_user
from app.db.models import DailyWorkoutPlan, PhotoRole, PhysiquePhoto, UserProfile
from app.services.ai_coach import (
    AICoachService,
    CoachingVerdict,
    DietAdjustment,
    PhysiqueAssessment,
    WorkoutAdjustment,
    WorkoutPlanOutput,
    WorkoutTaskOutput,
)
from app.services.vision_align import AlignmentResult


class _FakeExecuteResult:
    def __init__(self, items: list[Any], scalar_value: Any = None) -> None:
        self._items = items
        self._scalar_value = scalar_value

    def scalar_one(self) -> Any:
        if self._scalar_value is not None:
            return self._scalar_value
        if len(self._items) != 1:
            raise AssertionError(f"Expected exactly 1 item for scalar_one(), got {len(self._items)}")
        return self._items[0]

    def scalar_one_or_none(self) -> Any:
        if self._scalar_value is not None:
            return self._scalar_value
        return self._items[0] if self._items else None

    def scalar(self) -> Any:
        return self.scalar_one_or_none()

    def scalars(self) -> _FakeExecuteResult:
        return self

    def all(self) -> list[Any]:
        return list(self._items)


class _InMemoryStore:
    def __init__(self) -> None:
        self.profiles: dict[uuid.UUID, UserProfile] = {}
        self.photos: dict[uuid.UUID, PhysiquePhoto] = {}
        self.plans: dict[uuid.UUID, DailyWorkoutPlan] = {}


class _FakeAsyncSession:
    def __init__(self, store: _InMemoryStore) -> None:
        self._store = store
        self._pending: list[Any] = []

    async def __aenter__(self) -> _FakeAsyncSession:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if exc_type is not None:
            self._pending.clear()

    def add(self, obj: Any) -> None:
        self._pending.append(obj)

    async def flush(self) -> None:
        now = datetime.now(UTC)
        for obj in self._pending:
            if isinstance(obj, UserProfile):
                if getattr(obj, "created_at", None) is None:
                    obj.created_at = now
                if getattr(obj, "saved_workouts", None) is None:
                    obj.saved_workouts = []
                obj.updated_at = now
                self._store.profiles[obj.user_id] = obj
            elif isinstance(obj, PhysiquePhoto):
                if getattr(obj, "id", None) is None:
                    obj.id = uuid.uuid4()
                if getattr(obj, "created_at", None) is None:
                    obj.created_at = now
                self._store.photos[obj.id] = obj
            elif isinstance(obj, DailyWorkoutPlan):
                if getattr(obj, "id", None) is None:
                    obj.id = uuid.uuid4()
                if getattr(obj, "session_number", None) is None:
                    obj.session_number = 1
                if getattr(obj, "created_at", None) is None:
                    obj.created_at = now
                self._store.plans[obj.id] = obj
        self._pending.clear()

    async def commit(self) -> None:
        await self.flush()

    async def refresh(self, obj: Any) -> None:
        return None

    async def get(self, model: type[Any], ident: Any) -> Any:
        if model is UserProfile:
            return self._store.profiles.get(ident)
        if model is PhysiquePhoto:
            return self._store.photos.get(ident)
        if model is DailyWorkoutPlan:
            return self._store.plans.get(ident)
        return None

    async def execute(self, stmt: Any) -> _FakeExecuteResult:
        col_desc = stmt.column_descriptions[0]["entity"] if getattr(stmt, "column_descriptions", None) else None
        bound_values = set()
        if hasattr(stmt, "compile"):
            compiled = stmt.compile()
            params = getattr(compiled, "params", {}) or {}
            for val in params.values():
                bound_values.add(str(val))
                if isinstance(val, uuid.UUID):
                    bound_values.add(val.hex)

        stmt_str = str(stmt)
        requires_ai_analysis = "ai_analysis IS NOT NULL" in stmt_str

        if col_desc is PhysiquePhoto:
            photo_items: list[PhysiquePhoto] = [
                p
                for p in self._store.photos.values()
                if (str(p.user_id) in bound_values or p.user_id.hex in bound_values or str(p.user_id) in stmt_str)
                and (not requires_ai_analysis or p.ai_analysis is not None)
            ]
            photo_items.sort(key=lambda p: p.created_at or datetime.min.replace(tzinfo=UTC))
            if "DESC" in stmt_str.upper():
                photo_items.reverse()
            return _FakeExecuteResult(photo_items)

        if col_desc is DailyWorkoutPlan:
            plan_items: list[DailyWorkoutPlan] = [
                w
                for w in self._store.plans.values()
                if (str(w.user_id) in bound_values or w.user_id.hex in bound_values or str(w.user_id) in stmt_str)
            ]
            plan_items.sort(key=lambda w: w.plan_date, reverse=True)
            max_session_num = max(
                (int(getattr(w, "session_number", 0) or 0) for w in plan_items),
                default=0,
            )
            return _FakeExecuteResult(plan_items, scalar_value=max_session_num)

        return _FakeExecuteResult([], scalar_value=0)


@pytest.fixture
def session_factory() -> Callable[[], _FakeAsyncSession]:
    store = _InMemoryStore()

    def _factory() -> _FakeAsyncSession:
        return _FakeAsyncSession(store)

    return _factory


@pytest.fixture
def fake_storage() -> MagicMock:
    storage = MagicMock()
    storage.download_bytes.return_value = b"fake-raw-bytes"
    storage.strip_exif_and_encode_webp.return_value = b"fake-sanitized-webp"
    storage.upload_bytes.return_value = None
    storage.create_presigned_read_url.side_effect = lambda key, expires_in=300: f"https://example.test/{key}"
    return storage


@pytest.fixture
def fake_normalizer() -> MagicMock:
    normalizer = MagicMock()
    normalizer.normalize_and_measure.return_value = AlignmentResult(
        aligned_image_bytes=b"fake-aligned-webp",
        pose_detected=True,
        shoulder_to_waist_ratio=1.48,
        waist_to_hip_ratio=0.82,
        landmarks_summary={"detected": True, "landmark_count": 33},
    )
    return normalizer


@pytest.fixture
def fake_coach() -> MagicMock:
    coach = MagicMock(spec=AICoachService)
    coach.settings = SimpleNamespace(ai_timeout_seconds=24.0)
    coach.normalize_assessment_payload = AICoachService.normalize_assessment_payload
    coach.build_fallback_assessment = AICoachService.build_fallback_assessment
    coach.build_workout_coaching_context = AICoachService.build_workout_coaching_context
    coach.evaluate_checkin = AsyncMock(
        return_value=PhysiqueAssessment(
            current_shape_summary="Lean torso with visible core definition.",
            delta_since_last_checkin="3 days since previous check-in; tighter midsection.",
            gap_to_goal="Increase upper-back density and conditioning repeatability.",
            verdict=CoachingVerdict.STAY_THE_COURSE,
            workout_adjustment=WorkoutAdjustment(
                priority_muscle_groups=["Upper Back", "Core", "Shoulders"],
                volume_and_density_directive="Add 2 density sets of rows and 45s rests.",
                next_session_focus_prompt=("Prioritize upper-back density and conditioning with controlled rests."),
            ),
            diet_adjustment=DietAdjustment(
                caloric_stance="Lean surplus (+200 kcal)",
                protein_and_macro_priority="1.8g/kg protein with steady hydration.",
                immediate_weekly_habit="Hit protein target on all 7 days.",
            ),
        )
    )
    coach.generate_daily_workout = AsyncMock(
        return_value=WorkoutPlanOutput(
            focus_area="Upper Back & Conditioning",
            rationale="Aligned with assessment priorities and training style.",
            tasks=[
                WorkoutTaskOutput(
                    exercise_name="Chest-Supported Row",
                    target_muscle="Upper Back",
                    equipment_used="Dumbbells + Bench",
                    sets=4,
                    rep_range="10-12",
                    rest_seconds=60,
                    execution_cue="Pause 1s at peak contraction.",
                    completed=False,
                ),
                WorkoutTaskOutput(
                    exercise_name="Burpee Conditioning Block",
                    target_muscle="Full Body",
                    equipment_used="Bodyweight",
                    sets=4,
                    rep_range="45s work / 45s rest",
                    rest_seconds=45,
                    execution_cue="Steady pace without form breakdown.",
                    completed=False,
                ),
                WorkoutTaskOutput(
                    exercise_name="Hollow Body Hold",
                    target_muscle="Core",
                    equipment_used="Bodyweight",
                    sets=3,
                    rep_range="30-45s",
                    rest_seconds=45,
                    execution_cue="Keep lower back pressed to floor.",
                    completed=False,
                ),
            ],
        )
    )
    return coach


def _build_test_app(
    session_factory: Any,
    current_user: AuthenticatedUser,
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> FastAPI:
    app = FastAPI()
    app.state.session_factory = session_factory
    app.state.storage = fake_storage
    app.state.normalizer = fake_normalizer
    app.state.ai_coach = fake_coach
    app.include_router(v1_router)

    async def _override_db() -> AsyncIterator[Any]:
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[get_current_user] = lambda: current_user
    app.dependency_overrides[get_storage] = lambda: fake_storage
    app.dependency_overrides[get_normalizer] = lambda: fake_normalizer
    app.dependency_overrides[get_ai_coach] = lambda: fake_coach
    return app


@pytest_asyncio.fixture
async def _async_test_context(
    session_factory: Callable[[], _FakeAsyncSession],
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> tuple[Callable[[], _FakeAsyncSession], MagicMock, MagicMock, MagicMock]:
    return session_factory, fake_storage, fake_normalizer, fake_coach


@pytest.mark.asyncio
async def test_photo_process_history_and_tenant_isolation(
    session_factory: Callable[[], _FakeAsyncSession],
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> None:
    user_a = AuthenticatedUser(user_id=uuid.uuid4())
    user_b = AuthenticatedUser(user_id=uuid.uuid4())

    app_a = _build_test_app(session_factory, user_a, fake_storage, fake_normalizer, fake_coach)
    app_b = _build_test_app(session_factory, user_b, fake_storage, fake_normalizer, fake_coach)

    raw_key_a = f"users/{user_a.user_id}/raw/{uuid.uuid4()}.jpg"
    foreign_key_attempt = f"users/{user_b.user_id}/raw/{uuid.uuid4()}.jpg"
    traversal_attempt = f"users/{user_a.user_id}/raw/../aligned/{uuid.uuid4()}.webp"

    async with AsyncClient(transport=ASGITransport(app=app_a), base_url="http://test") as client_a:
        for bad_key in (foreign_key_attempt, traversal_attempt):
            forbidden = await client_a.post(
                "/api/v1/photos/process",
                json={"object_key": bad_key, "role": "progress"},
            )
            assert forbidden.status_code == 403

        resp = await client_a.post(
            "/api/v1/photos/process",
            json={
                "object_key": raw_key_a,
                "role": "baseline",
                "weight_kg": 76.5,
                "user_notes": "Morning fasted check-in",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["shoulder_to_waist_ratio"] == 1.48
        assert body["ai_analysis"]["verdict"] == "stay_the_course"

        history = await client_a.get("/api/v1/photos?order=desc&limit=10")
        assert history.status_code == 200
        hist_data = history.json()
        assert hist_data["total"] == 1
        assert hist_data["checkins"][0]["pose_label"] == "baseline"

    async with AsyncClient(transport=ASGITransport(app=app_b), base_url="http://test") as client_b:
        other_history = await client_b.get("/api/v1/photos")
        assert other_history.status_code == 200
        assert other_history.json()["total"] == 0


@pytest.mark.asyncio
async def test_photo_process_uses_fallback_when_vlm_fails(
    session_factory: Callable[[], _FakeAsyncSession],
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> None:
    user = AuthenticatedUser(user_id=uuid.uuid4())
    fake_coach.evaluate_checkin.side_effect = RuntimeError("Upstream VLM timeout")
    app = _build_test_app(session_factory, user, fake_storage, fake_normalizer, fake_coach)

    raw_key = f"users/{user.user_id}/raw/{uuid.uuid4()}.jpg"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/photos/process",
            json={"object_key": raw_key, "role": "progress"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["pose_detected"] is True
        assert "temporarily unavailable" in data["ai_analysis"]["current_shape_summary"].lower()


@pytest.mark.asyncio
async def test_workout_generate_injects_latest_assessment_and_adherence(
    session_factory: Callable[[], _FakeAsyncSession],
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> None:
    user = AuthenticatedUser(user_id=uuid.uuid4())

    async with session_factory() as db:
        db.add(
            UserProfile(
                user_id=user.user_id,
                goal_summary="Lean athletic physique",
                preferred_style="calisthenics",
                available_equipment=["pull-up bar", "dumbbells"],
                days_per_week=4,
            )
        )
        db.add(
            PhysiquePhoto(
                user_id=user.user_id,
                role=PhotoRole.PROGRESS,
                raw_storage_key=f"users/{user.user_id}/raw/{uuid.uuid4()}.jpg",
                aligned_storage_key=f"users/{user.user_id}/aligned/{uuid.uuid4()}.webp",
                ai_analysis={
                    "current_shape_summary": "Solid base, needs upper back thickness.",
                    "verdict": "pivot_volume",
                    "workout_adjustment": {
                        "priority_muscle_groups": ["Upper Back", "Rear Delts"],
                        "volume_and_density_directive": "Add 2 sets of horizontal rows.",
                        "next_session_focus_prompt": "Focus on rows and rear delts.",
                    },
                },
            )
        )
        db.add(
            DailyWorkoutPlan(
                user_id=user.user_id,
                plan_date=date.today() - timedelta(days=2),
                focus_area="Prior Session",
                rationale="Test history",
                tasks=[
                    {"exercise_name": "Pull-Ups", "completed": True},
                    {"exercise_name": "Push-Ups", "completed": False},
                ],
                completed=False,
            )
        )
        await db.commit()

    app = _build_test_app(session_factory, user, fake_storage, fake_normalizer, fake_coach)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/workouts/generate",
            json={
                "regenerate": True,
                "session_request": "Focus on rows and rear delts.",
            },
        )
        assert resp.status_code == 200
        assert resp.json()["focus_area"] == "Upper Back & Conditioning"

    prompt_sent = fake_coach.generate_daily_workout.call_args.kwargs["coaching_context"]
    assert "Upper Back, Rear Delts" in prompt_sent
    assert "1/2 tasks completed (50% adherence)" in prompt_sent
    assert "Focus on rows and rear delts." in prompt_sent


@pytest.mark.asyncio
async def test_profile_saved_workouts_persist_and_inject_into_workout_generation(
    session_factory: Callable[[], _FakeAsyncSession],
    fake_storage: MagicMock,
    fake_normalizer: MagicMock,
    fake_coach: MagicMock,
) -> None:
    user = AuthenticatedUser(user_id=uuid.uuid4())
    app = _build_test_app(session_factory, user, fake_storage, fake_normalizer, fake_coach)

    saved_workouts_payload = [
        {
            "id": "sw-runs",
            "name": "Runs & Sprints",
            "description": "6 x 50m sprint repeats plus 3 km steady aerobic pace",
        },
        {
            "id": "sw-barbell",
            "name": "Upper Barbell",
            "description": "Heavy bench press and weighted pull-ups with 2-3 min rest",
        },
    ]

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        put_resp = await client.put(
            "/api/v1/profile",
            json={
                "goal_summary": "Build strength and sprint speed",
                "preferred_style": "athletic_performance",
                "available_equipment": ["barbell", "pull-up bar", "running track"],
                "injuries_or_constraints": None,
                "days_per_week": 4,
                "saved_workouts": saved_workouts_payload,
            },
        )
        assert put_resp.status_code == 200
        assert put_resp.json()["saved_workouts"] == saved_workouts_payload

        get_resp = await client.get("/api/v1/profile")
        assert get_resp.status_code == 200
        assert get_resp.json()["saved_workouts"] == saved_workouts_payload

        gen_resp = await client.post(
            "/api/v1/workouts/generate",
            json={
                "regenerate": False,
                "session_request": "Runs & Sprints — 6 x 50m sprint repeats plus 3 km steady aerobic pace",
            },
        )
        assert gen_resp.status_code == 200

    prompt_sent = fake_coach.generate_daily_workout.call_args.kwargs["coaching_context"]
    assert "Saved Workouts:" in prompt_sent
    assert "- Runs & Sprints: 6 x 50m sprint repeats plus 3 km steady aerobic pace" in prompt_sent
    assert "- Upper Barbell: Heavy bench press and weighted pull-ups with 2-3 min rest" in prompt_sent
