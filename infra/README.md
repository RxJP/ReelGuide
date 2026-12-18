# ReelGuide AWS deployment (`infra/`)

Idempotent, boto3-only deployment scripts for the AWS stack. No SAM/CDK/Terraform is required and nothing is deployed automatically.

```text
infra/
├── config.py              # stage/region/account config, naming, state helpers
├── deploy.py              # plan / apply / status / destroy
├── smoke_test.py          # read-only live API smoke checks
├── requirements.txt       # boto3 / botocore
├── modules/
│   ├── iam.py             # API Lambda, pipeline Lambda, Step Functions roles
│   ├── s3.py              # private raw/assets buckets, CORS, OAC bucket policy
│   ├── dynamodb.py        # guides table + 2 GSIs
│   ├── cognito.py         # user pool + SPA app client (no secret)
│   ├── lambda_build.py    # esbuild bundles + deterministic zips + ECR image
│   ├── lambdas.py         # Lambda function create/update/delete
│   ├── stepfunctions.py   # ASL rendering + state machine
│   ├── apigateway.py      # HTTP API ($default, AWS_PROXY, CORS, permission)
│   ├── cloudfront.py      # CloudFront distribution + OAC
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
| S3 assets bucket | `reelguide-<stage>-assets-<account>` — private, SSE-S3; readable only through CloudFront OAC |
| DynamoDB table | `reelguide-<stage>-guides` — PK `id`; GSIs `ownerId-createdAt-index`, `isPublic-createdAt-index` |
| Cognito | user pool `reelguide-<stage>-users`, SPA client `reelguide-<stage>-spa` (no secret; SRP + password + refresh flows) |
| CloudFront | distribution + origin access control `reelguide-<stage>-assets-oac`; serves assets bucket via HTTPS |
| ECR | `reelguide-<stage>-extract` — stores FFmpeg Lambda container images |
| Step Functions | `reelguide-<stage>-pipeline` — two-phase pipeline + `MarkFailed` catch path |
| Lambda (zip) | `reelguide-<stage>-api`, `-transcribe`, `-plan-moments`, `-generate`, `-finalize`, `-fail` |
| Lambda (image) | `reelguide-<stage>-extract-frames` — FFmpeg/ffprobe container image |
| API Gateway | HTTP API `reelguide-<stage>-api` with `$default` auto-deploy stage and `$default` route → API Lambda |
| CloudWatch Logs | `/aws/lambda/<function>` for 7 functions + `/aws/vendedlogs/states/reelguide-<stage>-pipeline` |
| IAM | `reelguide-<stage>-api-role`, `-pipeline-role`, `-sfn-role` with inline least-privilege policies |

Placeholder JPEGs (`backend/assets/placeholders/{cookbook,leetcode}.jpg`) are uploaded to `s3://<assets>/placeholders/` during `apply` for fallback frame extraction and playback cover fallbacks.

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
  CloudFront, Lambda, Step Functions, API Gateway, CloudWatch Logs, and STS.
  Use `--profile` or standard AWS env/profile configuration.
- A region where your chosen Bedrock models are enabled (default region
  `us-east-1`, default model `amazon.nova-lite-v1:0`). Transcribe defaults to
  the deterministic `fixture` provider because Transcribe access may require a
  separate subscription; set `TRANSCRIBE_PROVIDER=aws` only when confirmed.

## Usage

Run from the repository root. `--stage` defaults to `REELGUIDE_STAGE` or `dev`.

```bash
# Read-only plan (calls STS for the account id unless --account-id/AWS_ACCOUNT_ID is set)
python3 infra/deploy.py plan --stage dev

# Create/update the stack. Refuses to mutate AWS without --yes.
python3 infra/deploy.py apply --stage dev --yes

# Show stored state + live read-only resource checks
python3 infra/deploy.py status --stage dev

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
step fails so the command can be re-run. It removes the CloudFront distribution
(disabling it first), then buckets, table, pool, log groups, and IAM roles.
CloudFront disable/delete and initial distribution deploys can take several
minutes.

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
| `--confirm-stage NAME` | `destroy` | Non-interactive explicit confirmation; must exactly equal `--stage` |

## Environment configuration

`deploy.py` reads these optional env vars (all have dev-safe defaults):

| Env var | Default | Purpose |
| --- | --- | --- |
| `REELGUIDE_STAGE` | `dev` | Default stage |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | `us-east-1` | Default region |
| `AWS_ACCOUNT_ID` | STS caller identity | Account id override |
| `FRONTEND_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated SPA origins for API Gateway/S3 CORS |
| `BEDROCK_PLAN_MODEL_ID` | `amazon.nova-lite-v1:0` | Bedrock text model for planning pass |
| `BEDROCK_VISION_MODEL_ID` | `amazon.nova-lite-v1:0` | Bedrock multimodal model for generation pass |
| `BEDROCK_MAX_TOKENS` | `2500` | Max output tokens per Bedrock call |
| `TRANSCRIBE_PROVIDER` | `fixture` | `fixture` (deterministic, offline) or `aws` (requires Transcribe access) |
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

After `apply` (and in `infra/.state.<stage>.json`), endpoints and a ready-to-paste
frontend env snippet are printed:

```text
NEXT_PUBLIC_API_BASE_URL="https://<api-id>.execute-api.<region>.amazonaws.com"
NEXT_PUBLIC_COGNITO_USER_POOL_ID="<region>_XXXXXXXXX"
NEXT_PUBLIC_COGNITO_CLIENT_ID="<spa-client-id>"
NEXT_PUBLIC_COGNITO_REGION="<region>"
NEXT_PUBLIC_AUTH_MODE="cognito"
```

Paste these into `frontend/.env.local` (replacing the local dev API URL/token),
then run the frontend with `npm --prefix frontend run build` /
`npm --prefix frontend run start`. The frontend auto-enables Cognito when both
Cognito IDs are present; local mode (`./scripts/dev.sh`) remains unchanged.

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
- **Dev caps:** on-demand DynamoDB, 14-day log retention, `PriceClass_100`
  CloudFront, capped frames/moments/tokens, private buckets.
- **Transcribe:** default `TRANSCRIBE_PROVIDER=fixture` avoids Transcribe
  charges and works even when the account lacks Transcribe subscription access
  (observed in the dev account as `SubscriptionRequiredException` on
  `ListVocabularies`). Switch to `aws` after confirming access in the region.
- **Bedrock:** invokes models per guide (planning + generation); keep model IDs
  within enabled models in the target region and watch usage.
- **CloudFront private assets:** the development setup uses public CloudFront
  URLs with OAC-protected S3 origin (no direct S3 access, no signed URLs yet).
  For private guides in production, add CloudFront signed URLs/cookies.
- **State file:** `infra/.state.<stage>.json` and `infra/.build/` are
  gitignored. State contains account resource IDs (not secrets); do not commit
  it.
- **Container build:** requires Docker and network access to pull base/static
  FFmpeg images; the extracted frame binary is ~147 MB per ffmpeg/ffprobe,
  producing a large but valid Lambda container image.
