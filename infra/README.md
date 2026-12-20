# ReelGuide AWS deployment (`infra/`)

Idempotent, boto3-only deployment scripts for the AWS stack. No SAM/CDK/Terraform is required and nothing is deployed automatically.

```text
infra/
├── config.py              # stage/region/account config, naming, state helpers
├── deploy.py              # plan / apply / status / destroy
├── deploy_frontend.py     # Amplify Hosting deploy / status / delete
├── smoke_test.py          # read-only live API smoke checks
├── requirements.txt       # boto3 / botocore
├── modules/
│   ├── iam.py             # API Lambda, pipeline Lambda, Step Functions roles
│   ├── s3.py              # private raw/assets buckets, CORS, placeholders
│   ├── dynamodb.py        # guides table + 2 GSIs
│   ├── cognito.py         # user pool + SPA app client (no secret)
│   ├── amplify.py         # Amplify Hosting app/branch, release jobs, delete
│   ├── lambda_build.py    # esbuild bundles + deterministic zips + ECR image
│   ├── lambdas.py         # Lambda function create/update/delete
│   ├── stepfunctions.py   # ASL rendering + state machine
│   ├── apigateway.py      # HTTP API ($default, AWS_PROXY, CORS, permission)
│   ├── logs.py            # CloudWatch log groups + retention
│   ├── ecr.py             # extract-frames container repository
│   └── common.py          # shared helpers
└── lambdas/
    ├── build.mjs          # esbuild bundler for 7 Lambda handlers
    └── Dockerfile.extract # FFmpeg container image (static ffmpeg/ffprobe)
```

## Resources created

All resources are stage-prefixed (`reelguide-<stage>-...`), tagged
`Project=reelguide`, `Stage=<stage>`, `ManagedBy=reelguide-infra`, and use
`PAY_PER_REQUEST` / on-demand pricing.

| Resource | Name(s) / notes |
| --- | --- |
| S3 raw bucket | `reelguide-<stage>-raw-<account>` — private, SSE-S3, CORS for presigned browser PUTs |
| S3 assets bucket | `reelguide-<stage>-assets-<account>` — private, SSE-S3; objects served via short-lived API-signed presigned GET URLs |
| DynamoDB table | `reelguide-<stage>-guides` — PK `id`; GSIs `ownerId-createdAt-index`, `isPublic-createdAt-index` (`isPublic` stored as `"true"`/`"false"` string keys; API still exposes boolean) |
| Cognito | user pool `reelguide-<stage>-users`, SPA client `reelguide-<stage>-spa` (no secret; public self-signup with email verification, SRP + password + refresh flows) |
| ECR | `reelguide-<stage>-extract` — stores FFmpeg Lambda container images |
| Step Functions | `reelguide-<stage>-pipeline` — two-phase pipeline + `MarkFailed` catch path |
| Lambda (zip) | `reelguide-<stage>-api`, `-transcribe`, `-plan-moments`, `-generate`, `-finalize`, `-fail` |
| Lambda (image) | `reelguide-<stage>-extract-frames` — FFmpeg/ffprobe container image |
| API Gateway | HTTP API `reelguide-<stage>-api` with `$default` auto-deploy stage and `$default` route → API Lambda |
| Amplify Hosting | `reelguide-<stage>-web` app (`WEB_COMPUTE`, Git-connected `RxJP/ReelGuide`), branch `main` stage `PRODUCTION`, framework `Next.js - SSR`, build env from state outputs; public URL `https://main.<app-id>.amplifyapp.com` (dev: <https://main.d2a57m156zoyu8.amplifyapp.com>) |
| CloudWatch Logs | `/aws/lambda/<function>` for 7 functions + `/aws/vendedlogs/states/reelguide-<stage>-pipeline` |
| IAM | `reelguide-<stage>-api-role`, `-pipeline-role`, `-sfn-role` with inline least-privilege policies |

Placeholder JPEGs (`backend/assets/placeholders/{cookbook,leetcode,tutorial}.jpg`) are uploaded to `s3://<assets>/placeholders/` during `apply` for fallback frame extraction and playback cover fallbacks.

### Pipeline definition

The state machine is rendered from `backend/src/aws/state-machine.asl.json`,
substituting `__<STAGE>_FUNCTION_ARN__` tokens with the Lambdas in this stack:

```text
Transcribe → PlanMoments → ExtractFrames → GenerateGuide → Finalize
                  └────────────── catch → MarkFailed ←─────────┘
```

API Lambda starts executions with `stateMachineArn` from `STATE_MACHINE_ARN`.
API failures to start an execution return `503 PIPELINE_START_FAILED` and mark
the guide failed; retry restarts a fresh execution from `transcribing`.

## Prerequisites

- Python 3.10+ with `boto3` (`python3 -m pip install -r infra/requirements.txt`)
- Node.js 20+ with backend dependencies installed (`npm --prefix backend install`)
  and FFmpeg available locally for local dev/tests (`ffmpeg`, `ffprobe`)
- Docker (only when `apply` needs to build/push the extract container image)
- AWS credentials with permissions to manage IAM, S3, DynamoDB, Cognito, ECR,
  Lambda, Step Functions, API Gateway, CloudWatch Logs, and STS.
  Use `--profile` or standard AWS env/profile configuration.
- A region where your chosen Bedrock Mantle models are available (default
  region `us-east-1`; defaults `qwen.qwen3-coder-next` for planning and
  `qwen.qwen3-vl-235b-a22b-instruct` for vision). The backend calls the
  `bedrock-mantle` OpenAI-compatible endpoint using SigV4 and the pipeline
  role's `bedrock-mantle:CreateInference` permission (no API keys stored).
  Transcribe defaults to `aws`; set `TRANSCRIBE_PROVIDER=fixture` only if you
  want to avoid Transcribe usage or your account lacks Transcribe access
  (runtime failures also fall back to the deterministic fixture transcript).

## Usage

Run from the repository root. `--stage` defaults to `REELGUIDE_STAGE` or `dev`.

```bash
# Read-only plan (calls STS for the account id unless --account-id/AWS_ACCOUNT_ID is set)
python3 infra/deploy.py plan --stage dev

# Create/update the stack. Refuses to mutate AWS without --yes.
python3 infra/deploy.py apply --stage dev --yes

# Show stored state + live read-only resource checks
python3 infra/deploy.py status --stage dev

# Deploy/update the Amplify Hosting frontend (requires prior backend apply).
# One-time: install the regional AWS Amplify GitHub App and grant access to
# RxJP/ReelGuide (us-east-1: https://github.com/apps/aws-amplify-us-east-1/installations/new).
# Export AMPLIFY_GITHUB_TOKEN first when the app does not exist yet.
python3 infra/deploy_frontend.py deploy --stage dev --yes

# Apply CORS with the persisted Amplify origin (automatic after frontend deploy)
python3 infra/deploy.py apply --stage dev --yes

# Frontend status / delete (Amplify app only)
python3 infra/deploy_frontend.py status --stage dev
python3 infra/deploy_frontend.py delete --stage dev --confirm-stage dev

# Destroy everything for the stage (requires explicit typed confirmation)
python3 infra/deploy.py destroy --stage dev
# Non-interactive explicit confirmation:
python3 infra/deploy.py destroy --stage dev --confirm-stage dev
```

`apply` is idempotent: it looks up existing resources by deterministic names
(and state file hints), updates only what changed, and skips unchanged Lambda
code/configs and the extract container when its content-addressed tag already
exists in ECR. State is written atomically after each resource group to
`infra/.state.<stage>.json` (gitignored, includes resource IDs and outputs). If
an apply fails partway, fix the issue and re-run; partial progress is reused.

`destroy` deletes in reverse dependency order and keeps the state file if any
step fails so the command can be re-run. It removes the Amplify app (if
present), buckets, table, pool, log groups, and IAM roles.

### Options

| Option | Applies to | Purpose |
| --- | --- | --- |
| `--stage NAME` | all | Stage name (`^[a-z][a-z0-9-]{0,15}$`), default `REELGUIDE_STAGE` or `dev` |
| `--region REGION` | all | AWS region, default `AWS_REGION` / `AWS_DEFAULT_REGION` / `us-east-1` |
| `--account-id ID` | all | Override STS account lookup |
| `--profile NAME` | all | AWS CLI profile for boto3 sessions |
| `--yes` | `apply` | Explicitly confirm creating/updating resources |
| `--skip-extract-image` | `apply` | Do not build/push if the image tag is not already in ECR (fails instead) |
| `--rebuild-extract` | `apply` | Force a Docker build + ECR push of the extract image |
| `--confirm-stage NAME` | `destroy`, `delete` | Non-interactive explicit confirmation; must exactly equal `--stage` |
| `--yes` | `deploy_frontend.py deploy` | Confirm creating/updating Amplify resources and starting a release build |
| `--no-build` | `deploy_frontend.py deploy` | Create/update app and branch only; skip the release job |
| `--job-timeout SECONDS` | `deploy_frontend.py deploy` | Wait timeout for the release job (default `AMPLIFY_JOB_TIMEOUT_SECONDS` or 1800) |
| `--poll-interval SECONDS` | `deploy_frontend.py deploy` | Poll interval for job status (default `AMPLIFY_JOB_POLL_SECONDS` or 10) |

## Environment configuration

`deploy.py` reads these optional env vars (all have dev-safe defaults):

| Env var | Default | Purpose |
| --- | --- | --- |
| `REELGUIDE_STAGE` | `dev` | Default stage |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | `us-east-1` | Default region |
| `AWS_ACCOUNT_ID` | STS caller identity | Account id override |
| `FRONTEND_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated SPA origins for API Gateway/S3/Lambda CORS; merged with the persisted Amplify frontend URL from state (persisted origin is never dropped) |
| `AMPLIFY_GITHUB_TOKEN` | — | GitHub PAT used only when `deploy_frontend.py deploy` creates the Amplify app (read from env, never written to state/logs; requires the regional AWS Amplify GitHub App to be installed and granted repo access) |
| `AMPLIFY_JOB_TIMEOUT_SECONDS` | `1800` | Max wait for an Amplify `RELEASE` job |
| `AMPLIFY_JOB_POLL_SECONDS` | `10` | Amplify job status poll interval |
| `BEDROCK_PLAN_MODEL_ID` | `qwen.qwen3-coder-next` | Bedrock Mantle model for planning pass |
| `BEDROCK_VISION_MODEL_ID` | `qwen.qwen3-vl-235b-a22b-instruct` | Bedrock Mantle multimodal model for generation pass |
| `BEDROCK_MAX_TOKENS` | `2500` | Max output tokens per Bedrock call |
| `TRANSCRIBE_PROVIDER` | `aws` | `aws` (real Amazon Transcribe, runtime fixture fallback on job failure) or `fixture` (deterministic, offline/no charges) |
| `TRANSCRIBE_POLL_INTERVAL_MS` | `3000` | Transcribe polling interval |
| `TRANSCRIBE_MAX_POLLS` | `100` | Transcribe poll cap |
| `PLAN_MAX_MOMENTS` | `8` | Max moments selected by the planning pass |
| `MAX_EXTRACT_FRAMES` | `10` | Frame cap (planned moments + cover/anchor) |
| `UPLOAD_URL_TTL_SECONDS` | `900` | Presigned PUT URL lifetime |
| `LOG_RETENTION_DAYS` | `14` | CloudWatch log group retention |
| `SFN_LOG_LEVEL` | `ERROR` | `ALL`, `ERROR`, or `OFF` |

## Packaging

- **Node Lambdas** (`api`, `transcribe`, `plan`, `extract`, `generate`, `finalize`, `fail`)
  are bundled with esbuild by `infra/lambdas/build.mjs` from
  `backend/src/aws/lambda/*.ts` into `infra/.build/<key>/index.mjs`. Zip
  functions use deterministic `index.mjs` zips with SHA-256 comparisons so
  unchanged code is not re-uploaded.
- **Extract container** (`extract-frames`): `backend/assets/placeholders` and
  the esbuild bundle are staged into `infra/.build/extract-context/`, then
  built from `infra/lambdas/Dockerfile.extract`. The base image is
  `public.ecr.aws/lambda/nodejs:20`; static `ffmpeg`/`ffprobe` binaries are
  copied from `mwader/static-ffmpeg:latest` because Amazon Linux 2023's Lambda
  Node base does not ship an `ffmpeg` package in its repositories. The image
  tag is content-addressed (`v1-<source-hash>` from the extract bundle source
  inputs); `apply` builds/pushes only when the tag is missing from ECR or
  `--rebuild-extract` is passed.
- Manual bundle only (no AWS calls):
  `node infra/lambdas/build.mjs --out infra/.build`

## Outputs and frontend environment

### Live dev deployment

The current `dev` stack (`us-east-1`) is live:

- **Frontend (Amplify Hosting):** <https://main.d2a57m156zoyu8.amplifyapp.com>
- **API (API Gateway HTTP API):** <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com> — health check: <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com/api/health>
- **Amplify app/branch:** `reelguide-dev-web` (`d2a57m156zoyu8`) / `main`

These endpoints are recorded in `infra/.state.dev.json` (gitignored) and may
change if the stack is recreated.

After `apply` (and in `infra/.state.<stage>.json`), endpoints and a ready-to-paste
frontend env snippet are printed:

```text
NEXT_PUBLIC_API_BASE_URL="https://<api-id>.execute-api.<region>.amazonaws.com"
NEXT_PUBLIC_ASSETS_BASE_URL="https://<assets-bucket>.s3.<region>.amazonaws.com"
NEXT_PUBLIC_COGNITO_USER_POOL_ID="<region>_XXXXXXXXX"
NEXT_PUBLIC_COGNITO_CLIENT_ID="<spa-client-id>"
NEXT_PUBLIC_COGNITO_REGION="<region>"
NEXT_PUBLIC_AUTH_MODE="cognito"
```

Paste these into `frontend/.env.local` (replacing the local dev API URL/token),
then run the frontend with `npm --prefix frontend run build` /
`npm --prefix frontend run start`. The frontend auto-enables Cognito when both
Cognito IDs are present; local mode (`./scripts/dev.sh`) remains unchanged.

### Amplify Hosting frontend

`deploy_frontend.py deploy` manages the Git-connected Amplify app using the
classic `amplify` API (`WEB_COMPUTE`, framework `Next.js - SSR`, branch `main`
stage `PRODUCTION`, monorepo root `frontend`). It reads the six `NEXT_PUBLIC_*`
variables from `state.outputs.frontendEnv`, sets them plus
`AMPLIFY_MONOREPO_APP_ROOT=frontend` on the branch, triggers a `RELEASE` job,
polls it until `SUCCEED`, and persists app/branch/domain/URL under
`resources.amplify` and in outputs (`amplifyAppId`, `amplifyBranch`,
`amplifyDefaultDomain`, `frontendUrl`). The repository builds from the root
`amplify.yml`; manual zip deployments are static-only and not used for Next.js
SSR.

- One-time GitHub setup: install the AWS Amplify GitHub App for the target
  region (`https://github.com/apps/aws-amplify-us-east-1/installations/new` for
  `us-east-1`) and grant it access to `RxJP/ReelGuide`. CLI/SDK-created apps
  using a fine-grained PAT connect with `repositoryCloneMethod=TOKEN` and
  require this installation; without it, builds fail immediately with the
  misleading `Unable to assume specified IAM Role` error even when the IAM
  service role and trust policy are correct.
- `AMPLIFY_GITHUB_TOKEN` must be set in the environment only when creating a
  new app. A fine-grained PAT scoped to `RxJP/ReelGuide` with Contents read,
  Metadata read, Webhooks read/write, and Administration read is recommended.
  The token is passed as `access_token` to Amplify and is never stored in
  state, logs, or git. Rotate the PAT after deployment.
- `deploy_frontend.py deploy` also ensures the app's IAM service role
  (`reelguide-<stage>-amplify-role`, trust `amplify.amazonaws.com`, managed
  policy `AdministratorAccess-Amplify`) exists and is attached. If a push has
  already auto-triggered a pending/running build, the script waits for that job
  instead of failing to start a second one.
- Future `deploy.py apply` runs automatically merge the persisted
  `resources.amplify.frontend_url` into `frontend_origins`, updating API
  Gateway CORS, the API Lambda `CORS_ORIGINS`, and both S3 bucket CORS rules.
- `deploy_frontend.py delete --stage <stage> --confirm-stage <stage>` deletes
  the Amplify app and its IAM service role and clears its state entry; re-run
  `deploy.py apply` to drop the old origin from CORS. A full `deploy.py destroy`
  also deletes the Amplify app and its IAM service role.
- Amplify Hosting incurs charges while the app exists.

## Smoke test

`infra/smoke_test.py` is read-only except for the optional temporary Cognito
user flow:

```bash
# Health, public explore, unauthenticated 401 check
python3 infra/smoke_test.py --stage dev

# Include authenticated /api/guides + presign checks with an ID token
REELGUIDE_SMOKE_TOKEN="<id-token>" python3 infra/smoke_test.py --stage dev

# Or create/sign in/delete a temporary Cognito smoke user entirely via boto3
python3 infra/smoke_test.py --stage dev --create-smoke-user
```

It never creates or deletes guides and performs no S3 uploads.

## Cost and safety notes

- **No automatic deployment:** `apply` requires `--yes`; `destroy` requires a
  typed stage confirmation (`--confirm-stage` for non-interactive use).
- **Dev caps:** on-demand DynamoDB, 14-day log retention, capped
  frames/moments/tokens, private buckets.
- **Transcribe:** default `TRANSCRIBE_PROVIDER=aws` invokes Amazon Transcribe
  per guide; set `TRANSCRIBE_PROVIDER=fixture` to avoid Transcribe charges or
  when the account lacks access (runtime job failures still fall back to the
  deterministic fixture transcript).
- **Bedrock:** invokes Bedrock Mantle (`https://bedrock-mantle.<region>.api.aws/v1/chat/completions`)
  from the pipeline Lambda role using SigV4 and `bedrock-mantle:CreateInference`
  in `bedrock-mantle:<region>:<account>:project/*`; no API keys are stored in
  the stack. Override `BEDROCK_PLAN_MODEL_ID` / `BEDROCK_VISION_MODEL_ID` if
  needed and watch usage. If `bedrock-runtime` is account-restricted,
  `ValidationException: Operation not allowed` only affects the classic
  endpoint; Mantle remains available for the configured models. Runtime errors
  fall back to the deterministic planner/generator.
- **Private assets:** the assets bucket stays private. Pipeline records store
  direct S3 object URLs and the API returns short-lived presigned S3 GET URLs.
- **Amplify Hosting:** `deploy_frontend.py deploy` requires `--yes` and starts a
  build job (or waits for one already triggered by a push); Amplify hosting
  incurs charges while the app exists. Delete it with
  `deploy_frontend.py delete --stage <stage> --confirm-stage <stage>` or
  `deploy.py destroy`. `AMPLIFY_GITHUB_TOKEN` is only needed for app creation;
  rotate that PAT after deployment.
- **State file:** `infra/.state.<stage>.json` and `infra/.build/` are
  gitignored. State contains account resource IDs (not secrets); do not commit
  it.
- **Container build:** requires Docker and network access to pull base/static
  FFmpeg images; the extracted frame binary is ~147 MB per ffmpeg/ffprobe,
  producing a large but valid Lambda container image.
