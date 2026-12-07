# kinetix-ai

An AI physique tracking and adaptive training engine that compares your progress photos against your goal physique and builds daily workout tasks around whatever equipment you have.

I built this to track my own body transformation using deterministic computer vision alongside multimodal AI. I've wondered for a while if AI can replace a personal trainer, so this app tests that in production.

**Live App:** `https://kinetix-web.fulonline1.workers.dev`

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/screenshot-1.png" width="32%" alt="Onboarding" />
  <img src="docs/screenshots/screenshot-2.png" width="32%" alt="Physique Analysis" />
  <img src="docs/screenshots/screenshot-3.png" width="32%" alt="Daily Workout" />
</p>

---

## How it works

1. **Normalizes the photos before the LLM sees them:** MediaPipe and OpenCV detect and judge between your baseline, current, and goal photos, and compute deterministic shoulder-to-waist and waist-to-hip ratios.
2. **Compares real visual changes:** PydanticAI sends the aligned images and measurements to a vision-language model for honest feedback on what is actually changing.
3. **Adapts your daily training:** Combines your latest physique assessment, logged check-in history, injury constraints, and available equipment to generate concrete daily sets, reps, rest times, and execution cues.

---

## Architecture & Engineering Decisions

- **Deterministic CV + VLM pipeline:** Separating geometric normalization (MediaPipe/OpenCV) from qualitative reasoning (PydanticAI) stops lighting, distance, and posture shifts from hallucinating progress.
- **Direct-to-object-storage uploads:** Photos upload via presigned URLs to Cloudflare R2 / S3 with EXIF metadata stripped before processing.
- **Production observability & protection:** Full OpenTelemetry tracing and token/latency telemetry via Pydantic Logfire, backed by PostgreSQL persistence and Redis/Valkey rate limiting.
- **Automated CI/CD:** GitHub Actions runs linting, type-checking, and test suites on every push before deploying the frontend to Cloudflare Workers and the backend to Render.
- **Split-edge deployment:** Next.js frontend deployed on Cloudflare Workers (`@opennextjs/cloudflare`) talking to an async FastAPI backend on Render, complete with cold-start detection and health-polling recovery.

---

## Stack

- **Frontend:** Next.js 16, React, TypeScript, Tailwind CSS, Cloudflare Workers (OpenNext)
- **Backend:** Python 3.12, FastAPI (async), PydanticAI, MediaPipe, OpenCV
- **Data & Infra:** PostgreSQL, Redis / Valkey, Cloudflare R2 (S3-compatible), Docker, `uv`
- **CI/CD & Observability:** GitHub Actions, Pydantic Logfire (OpenTelemetry)

---

## Run locally

### 1. Clone and configure environment

```bash
git clone [https://github.com/emmanueluwa/kinetix-ai.git](https://github.com/emmanueluwa/kinetix-ai.git)
cd kinetix-ai
cp backend/.env.example backend/.env
```

### 2. Start the backend

```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload
```

### 3. Start the frontend

```bash
cd frontend
npm install
npm run dev
```
