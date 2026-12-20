# ReelGuide

ReelGuide turns narrated cooking and programming videos into structured editorial guides — timestamped cookbook recipes or interactive LeetCode-style walkthroughs — with video playback linked to moments in the guide.

The project runs **locally with zero AWS account required** (default), and includes an optional **AWS deployment path** (Cognito, S3 with presigned URLs, DynamoDB, Step Functions, Transcribe, Bedrock, and an FFmpeg Lambda container) built with boto3-only scripts.

## Architecture at a glance

- **Local Tier 1 (default):** Hono/TypeScript backend (`backend/`) + Next.js 15 App Router frontend (`frontend/`). Local JSON store, filesystem uploads/assets, local bearer auth, and an asynchronous two-phase pipeline with real FFmpeg frame extraction and deterministic fallbacks.
- **AWS mode (opt-in, via `infra/`):** API Lambda behind API Gateway HTTP API, DynamoDB + GSIs, private S3 raw/assets buckets with presigned URLs, Cognito ID-token auth, Step Functions state machine + stage Lambdas, Bedrock planning/multimodal generation, Transcribe (fixture fallback by default), and an ECR-hosted FFmpeg container Lambda.
- **Two-phase pipeline:** transcript → planning pass selects key moments → extract frames at those moments → multimodal synthesis combining frames + transcript/context into the final guide. Status order: `uploaded → transcribing → planning → extracting_frames → generating → completed` (or `failed`, with retry).

## Prerequisites

For local development:

- Node.js 18.18+ (Node.js 20+ recommended) with `npm`
- `curl`
- FFmpeg (`ffmpeg` and `ffprobe` on `PATH`) for video probing and frame extraction

For optional AWS deployment:

- Python 3.10+ with `boto3` / `botocore` (`python3 -m pip install -r infra/requirements.txt`)
- Docker (needed when `apply` builds/pushes the FFmpeg extract container image)
- AWS credentials with permissions to manage IAM, S3, DynamoDB, Cognito, ECR, Lambda, Step Functions, API Gateway, CloudWatch Logs, and STS

## Run locally (default)

From the repository root:

```bash
./scripts/dev.sh
```

The script will:

1. Install missing `backend/` and `frontend/` npm dependencies.
2. Create `frontend/.env.local` with local API URL + dev auth defaults if missing.
3. Seed demo guides (`homemade-ramen`, `binary-search`) unless `SKIP_SEED=1`.
4. Start the backend and wait for `GET /api/health`.
5. Start the Next.js frontend and shut both processes down cleanly on Ctrl+C.

Then open:

- **App:** <http://localhost:3000>
- **API:** <http://localhost:3001> (health: <http://localhost:3001/api/health>)

Demo guides are owned by `dev-user`; the local backend accepts any non-empty `Authorization: Bearer <token>` and maps plain tokens directly to a `userId`. Use tokens like `dev-user`, `alice`, or `bob` to test ownership.

### Local dev options

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `BACKEND_PORT` | `3001` | Local backend port |
| `FRONTEND_PORT` | `3000` | Next.js frontend port |
| `SKIP_SEED` | `0` | Set to `1` to skip demo seeding |
| `NEXT_PUBLIC_DEV_AUTH_TOKEN` | `dev-user` | Dev bearer token used by the frontend |
| `SEED_OWNER_ID` | equals dev token | Owner id for seeded demo guides |

Logs are written to `.dev-logs/backend.log` and `.dev-logs/frontend.log` (gitignored).

Example with custom ports and no seeding:

```bash
BACKEND_PORT=3101 FRONTEND_PORT=3100 SKIP_SEED=1 ./scripts/dev.sh
```

### Run backend and frontend manually

```bash
# Backend
cd backend
npm install
npm run seed       # optional demo guides (idempotent)
npm run dev        # http://localhost:3001

# Frontend (in another terminal, from repo root)
cd frontend
cp .env.example .env.local   # if needed; defaults point to localhost:3001
npm install
npm run dev                  # http://localhost:3000
```

Useful local commands:

```bash
cd backend && npm test          # backend test suite
cd backend && npm run typecheck
cd backend && npm run reset     # wipe backend/.data (guides + uploads + assets)
cd frontend && npm run lint
cd frontend && npx tsc --noEmit
cd frontend && npm run build
```

Optional environment overrides live in `backend/.env.example` and `frontend/.env.example` (copy to `.env` / `.env.local`). Local data is stored under `backend/.data/` (gitignored).

## Optional: AWS deployment

> Nothing is deployed automatically, and no AWS resources are required for local development. Review `infra/README.md` before running against a real account.

```bash
# Install deployment dependencies
python3 -m pip install -r infra/requirements.txt

# Read-only plan (no AWS resources changed)
python3 infra/deploy.py plan --stage dev

# Create/update the stack (explicit confirmation required)
python3 infra/deploy.py apply --stage dev --yes

# Read-only status / live resource checks
python3 infra/deploy.py status --stage dev

# Deploy/update the frontend with AWS Amplify Hosting (requires backend apply;
# export AMPLIFY_GITHUB_TOKEN when creating the Amplify app for the first time)
python3 infra/deploy_frontend.py deploy --stage dev --yes

# Re-apply CORS with the persisted Amplify frontend origin
python3 infra/deploy.py apply --stage dev --yes

# Delete all stage resources (including the Amplify app; typed confirmation required)
python3 infra/deploy.py destroy --stage dev
```

Common options: `--stage`, `--region`, `--account-id`, `--profile`. `apply` also supports `--rebuild-extract` and `--skip-extract-image`.

After `apply`, the command prints a ready-to-paste frontend environment snippet (`NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_ASSETS_BASE_URL`, `NEXT_PUBLIC_COGNITO_USER_POOL_ID`, `NEXT_PUBLIC_COGNITO_CLIENT_ID`, `NEXT_PUBLIC_COGNITO_REGION`, `NEXT_PUBLIC_AUTH_MODE=cognito`) and saves outputs in `infra/.state.<stage>.json` (gitignored). For AWS hosting, `infra/deploy_frontend.py deploy --stage dev --yes` builds the frontend from the Git-connected repo via the root `amplify.yml` (Next.js SSR, `WEB_COMPUTE`) using those values, records `frontendUrl`/`amplifyAppId` in state, and the next `infra/deploy.py apply` automatically includes that origin in API/Lambda/S3 CORS. For local production testing, add those values to `frontend/.env.local`, then rebuild/start the frontend:

```bash
npm --prefix frontend run build
npm --prefix frontend run start
```

Cognito mode activates automatically when the Cognito pool ID and client ID are set; without them the frontend keeps using local dev auth.

Optional smoke checks against a deployed API:

```bash
python3 infra/smoke_test.py --stage dev
# authenticated checks with an ID token:
REELGUIDE_SMOKE_TOKEN="<id-token>" python3 infra/smoke_test.py --stage dev
# or create/sign in/delete a temporary Cognito test user:
python3 infra/smoke_test.py --stage dev --create-smoke-user
```

Notes for AWS mode:

- `TRANSCRIBE_PROVIDER` defaults to `aws` (live-verified in `us-east-1`); set `TRANSCRIBE_PROVIDER=fixture` for deterministic offline transcripts without Transcribe charges. If a Transcribe job fails, the transcriber falls back to the deterministic fixture transcript at runtime.
- Bedrock planning + vision generation use the Amazon Bedrock Mantle OpenAI-compatible Chat Completions endpoint with SigV4 (existing pipeline role, no API keys stored). Default models are `qwen.qwen3-coder-next` (planning) and `qwen.qwen3-vl-235b-a22b-instruct` (vision). If calls fail, the pipeline falls back to deterministic planning/generation.
- Assets are delivered from the private S3 assets bucket: pipeline records store direct S3 URLs and the API returns short-lived presigned GET URLs. `NEXT_PUBLIC_ASSETS_BASE_URL` is set to the assets bucket REST URL.
- The frontend is hosted on AWS Amplify Hosting (`https://main.<amplify-app-id>.amplifyapp.com`) and its origin is persisted in state and auto-merged into CORS on every backend apply. Manual zip deployments are static-only and are not used for Next.js SSR.
- The extract-frames Lambda uses a container image with static `ffmpeg`/`ffprobe` binaries (~293 MB combined), so the first `apply` requires Docker and takes longer.
- See `infra/README.md` for all resources, environment variables, packaging details, outputs, cost notes, and safety behavior.

## Project structure

```text
.
├── backend/                  # Hono + TypeScript + Zod backend
│   ├── src/                  # API routes, local + AWS adapters, two-phase pipeline
│   ├── src/aws/              # DynamoDB/S3/Cognito/Transcribe/Bedrock/SFN adapters + Lambda handlers
│   ├── assets/placeholders/  # Bundled fallback frame/cover images
│   └── test/                 # API, pipeline plan, AWS adapter, Lambda handler tests
├── frontend/                 # Next.js 15 App Router frontend
│   ├── app/                  # Pages including /signin, /upload, /my-guides, /processing/[id], /guides/[id]
│   ├── components/           # Upload, processing, explore, guide detail, auth UI, player
│   ├── lib/                  # API client, local + Cognito auth, hooks, types
│   └── public/               # Sample videos and static images
├── infra/                    # Idempotent boto3 AWS deployment scripts + packaging
│   ├── deploy.py             # plan / apply / status / destroy
│   ├── smoke_test.py         # Read-only API smoke checks
│   ├── config.py             # Naming, config, state helpers
│   ├── modules/              # IAM, S3, DynamoDB, Cognito, API Gateway, Lambda, etc.
│   └── lambdas/              # esbuild bundler + FFmpeg extract container Dockerfile
└── scripts/
    └── dev.sh                # One-command local dev launcher
```

## Documentation

- Local backend details and API endpoints: `backend/README.md`
- Frontend setup and structure: `frontend/README.md`
- AWS deployment, resources, and safety/cost notes: `infra/README.md`
