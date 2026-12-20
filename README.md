# ReelGuide

ReelGuide turns narrated cooking, programming, and general tutorial videos into structured editorial guides — timestamped cookbook recipes, interactive LeetCode-style walkthroughs, or step-by-step field guides — with video playback linked to moments in the guide.

The project runs **locally with zero AWS account required** (default), and includes an optional **AWS deployment path** (Cognito, S3 with presigned URLs, DynamoDB, Step Functions, Transcribe, Bedrock, and an FFmpeg Lambda container) built with boto3-only scripts.

## Architecture at a glance

- **Local Tier 1 (default):** Hono/TypeScript backend (`backend/`) + Next.js 15 App Router frontend (`frontend/`). Local JSON store, filesystem uploads/assets, local bearer auth, and an asynchronous two-phase pipeline with real FFmpeg frame extraction and deterministic fallbacks.
- **Three guide templates:** `cookbook` (Cooking), `leetcode` (Programming), and `tutorial` (General) — each with its own editorial layout, placeholder artwork, category filter, and deterministic/AI-generated content shape.
- **AWS mode (opt-in, via `infra/`):** API Lambda behind API Gateway HTTP API, DynamoDB + GSIs, private S3 raw/assets buckets with presigned URLs, Cognito ID-token auth, Step Functions state machine + stage Lambdas, Bedrock planning/multimodal generation, Transcribe (fixture fallback by default), and an ECR-hosted FFmpeg container Lambda.
- **Two-phase pipeline:** transcript → planning pass selects key moments → extract frames at those moments → multimodal synthesis combining frames + transcript/context into the final guide. Status order: `uploaded → transcribing → planning → extracting_frames → generating → completed` (or `failed`, with retry).

## AWS technologies used

| AWS service | Role in ReelGuide |
| --- | --- |
| **AWS Amplify Hosting** | Git-connected Next.js 15 SSR frontend (`WEB_COMPUTE`) built from `main` via `amplify.yml` |
| **Amazon Cognito** | User pool + SPA app client (no secret) for email-verified sign-up/sign-in and ID-token auth |
| **Amazon API Gateway (HTTP API)** | `$default` HTTP API routing all REST calls to the API Lambda, with CORS for localhost + Amplify origin |
| **AWS Lambda** | Hono API handler + six pipeline handlers; `extract-frames` uses a container image with FFmpeg |
| **AWS Step Functions** | Orchestrates `Transcribe → PlanMoments → ExtractFrames → GenerateGuide → Finalize`, with a failure path |
| **Amazon S3** | Private raw-upload bucket (presigned PUT) and private assets bucket (API-signed presigned GET URLs) |
| **Amazon DynamoDB** | `guides` table with owner/public GSIs for explore and "My Guides" queries |
| **Amazon Transcribe** | Speech-to-text transcription of uploaded videos (with deterministic fixture fallback) |
| **Amazon Bedrock (Mantle)** | Planning and multimodal vision generation via a SigV4-authenticated Chat Completions endpoint |
| **Amazon ECR** | Stores the `extract-frames` Lambda container image |
| **Amazon CloudWatch Logs** | Lambda and Step Functions logs with 14-day retention |
| **AWS IAM** | Least-privilege roles for the API, pipeline Lambdas, Step Functions, and Amplify service role |
| **AWS STS** | Deployment-time account ID lookup in the boto3 deployment scripts |

### Architecture schematic

```mermaid
flowchart TB
    Browser["Browser<br/>Next.js client UI"]
    GitHub["GitHub<br/>RxJP/ReelGuide · main"]

    subgraph AWS["AWS · us-east-1"]
        Amplify["AWS Amplify Hosting<br/>WEB_COMPUTE · Next.js 15 SSR"]
        Cognito["Amazon Cognito<br/>User Pool + SPA Client"]
        APIGW["Amazon API Gateway<br/>HTTP API · CORS"]
        APILambda["AWS Lambda<br/>API handler (Hono)"]
        DDB[("Amazon DynamoDB<br/>guides table + GSIs")]
        S3Raw[("Amazon S3<br/>raw uploads")]
        S3Assets[("Amazon S3<br/>private assets")]
        SFN["AWS Step Functions<br/>pipeline orchestration"]
        TranscribeFn["AWS Lambda<br/>transcribe"]
        PlanFn["AWS Lambda<br/>plan-moments"]
        ExtractFn["AWS Lambda container<br/>extract-frames"]
        GenerateFn["AWS Lambda<br/>generate"]
        FinalizeFn["AWS Lambda<br/>finalize"]
        FailFn["AWS Lambda<br/>fail"]
        ECR[("Amazon ECR<br/>extract-frames image")]
        Transcribe["Amazon Transcribe"]
        Bedrock["Amazon Bedrock Mantle<br/>planning + vision models"]
        Logs["Amazon CloudWatch Logs"]
        IAM["AWS IAM<br/>least-privilege roles"]
    end

    GitHub -->|"push → build & deploy"| Amplify
    Browser -->|"HTTPS"| Amplify
    Browser -->|"sign-up / sign-in"| Cognito
    Browser -->|"REST + Bearer ID token"| APIGW
    Browser -->|"presigned PUT"| S3Raw
    Browser -->|"presigned GET media"| S3Assets

    APIGW --> APILambda
    APILambda -.->|"JWKS / JWT verification"| Cognito
    APILambda --> DDB
    APILambda -->|"presign upload"| S3Raw
    APILambda -->|"presign asset GET"| S3Assets
    APILambda -->|"start execution"| SFN

    SFN --> TranscribeFn
    TranscribeFn --> PlanFn
    PlanFn --> ExtractFn
    ExtractFn --> GenerateFn
    GenerateFn --> FinalizeFn
    SFN -.->|"catch / failure"| FailFn

    TranscribeFn --> Transcribe
    PlanFn --> Bedrock
    GenerateFn --> Bedrock
    ECR -.->|"container image"| ExtractFn
    ExtractFn --> S3Raw
    ExtractFn --> S3Assets
    FinalizeFn --> DDB
    FailFn --> DDB
    APILambda --> Logs
    SFN --> Logs
    IAM -.-> APILambda
    IAM -.-> SFN
    IAM -.-> Amplify
```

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
3. Seed demo guides (`homemade-ramen`, `binary-search`, `watercolor-basics`) unless `SKIP_SEED=1`.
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

### Live dev deployment

The current `dev` stack (`us-east-1`) is deployed:

- **Frontend (AWS Amplify Hosting):** <https://main.d2a57m156zoyu8.amplifyapp.com>
- **API (API Gateway HTTP API):** <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com> — health check: <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com/api/health>

These values are also persisted in `infra/.state.dev.json` (gitignored) and may change if the stack is recreated.

```bash
# Install deployment dependencies
python3 -m pip install -r infra/requirements.txt

# Read-only plan (no AWS resources changed)
python3 infra/deploy.py plan --stage dev

# Create/update the stack (explicit confirmation required)
python3 infra/deploy.py apply --stage dev --yes

# Read-only status / live resource checks
python3 infra/deploy.py status --stage dev

# Deploy/update the frontend with AWS Amplify Hosting (requires backend apply).
# One-time prerequisite: install the AWS Amplify GitHub App for us-east-1 and
# grant it access to RxJP/ReelGuide:
# https://github.com/apps/aws-amplify-us-east-1/installations/new
# Export AMPLIFY_GITHUB_TOKEN when creating the Amplify app for the first time.
python3 infra/deploy_frontend.py deploy --stage dev --yes

# Re-apply CORS with the persisted Amplify frontend origin
python3 infra/deploy.py apply --stage dev --yes

# Delete all stage resources (including the Amplify app; typed confirmation required)
python3 infra/deploy.py destroy --stage dev
```

Common options: `--stage`, `--region`, `--account-id`, `--profile`. `apply` also supports `--rebuild-extract` and `--skip-extract-image`.

After `apply`, the command prints a ready-to-paste frontend environment snippet (`NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_ASSETS_BASE_URL`, `NEXT_PUBLIC_COGNITO_USER_POOL_ID`, `NEXT_PUBLIC_COGNITO_CLIENT_ID`, `NEXT_PUBLIC_COGNITO_REGION`, `NEXT_PUBLIC_AUTH_MODE=cognito`) and saves outputs in `infra/.state.<stage>.json` (gitignored). For AWS hosting, `infra/deploy_frontend.py deploy --stage dev --yes` builds the frontend from the Git-connected repo via the root `amplify.yml` (Next.js SSR, `WEB_COMPUTE`) using those values, records `frontendUrl`/`amplifyAppId` in state, and the next `infra/deploy.py apply` automatically includes that origin in API/Lambda/S3 CORS. CLI/SDK-created apps use `repositoryCloneMethod=TOKEN` and require the regional AWS Amplify GitHub App to be installed and granted access to `RxJP/ReelGuide`; without it, builds fail with a misleading `Unable to assume specified IAM Role` error even when the IAM service role is correct. For local production testing, add those values to `frontend/.env.local`, then rebuild/start the frontend:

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
- The frontend is hosted on AWS Amplify Hosting (live dev: <https://main.d2a57m156zoyu8.amplifyapp.com>; generic form `https://main.<amplify-app-id>.amplifyapp.com`) and its origin is persisted in state and auto-merged into CORS on every backend apply. Manual zip deployments are static-only and are not used for Next.js SSR.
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
