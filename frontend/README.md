# ReelGuide Frontend

Next.js 15 App Router frontend for ReelGuide — turns narrated cooking, programming, and general tutorial videos into structured editorial cookbooks, interactive LeetCode guides, and step-by-step field guides.

The frontend talks to the local ReelGuide backend (`../backend`, default `http://localhost:3001`) through `lib/api-client.ts`. There is no `localStorage` guide store; guides, uploads, frames, and playback all come from the backend API.

## Quick start (from the repository root)

```bash
./scripts/dev.sh
```

The script installs missing dependencies, creates `frontend/.env.local` if needed, seeds demo guides, starts the backend and frontend, and cleans both up on Ctrl+C. Override ports with `BACKEND_PORT` / `FRONTEND_PORT`, or set `SKIP_SEED=1` to skip demo seeding.

- App: <http://localhost:3000>
- API: <http://localhost:3001>
- Dev auth: requests send `Authorization: Bearer dev-user` (override with `NEXT_PUBLIC_DEV_AUTH_TOKEN`). The local backend maps the token directly to a `userId`, so `alice` / `bob` can be used to test ownership.

## Manual setup

```bash
cp .env.example .env.local   # set NEXT_PUBLIC_API_BASE_URL / NEXT_PUBLIC_DEV_AUTH_TOKEN
npm install
npm run dev
```

## Scripts

- `npm run dev` — Next.js dev server
- `npm run build` — production build (standard `.next` output for Amplify `WEB_COMPUTE`)
- `npm run lint` — ESLint
- `npm start` — serve the production build

## Key files

| File | Role |
| --- | --- |
| `lib/api-client.ts` | Fetch wrapper, `ApiError`, XHR upload with progress, all 8 API calls |
| `lib/auth.ts` | Local dev token helpers + `useCurrentUser` (Cognito-ready seam) |
| `lib/use-guides.ts` | Data hooks: `useExploreGuides`, `useMyGuides`, `useGuide` |
| `lib/types.ts` | `GuideRecord` + request/response types matching the backend |
| `lib/video-utils.ts` | Client-side video inspection for metadata and keyframe preview |
| `lib/guide-store.ts` | Tiny in-memory session video-URL cache (legacy fallback) |
| `components/UploadClient.tsx` | Presign → XHR PUT with real progress → `POST /api/guides` → processing page |
| `components/ProcessingClient.tsx` | 2 s polling of `GET /api/guides/:id`, retry, completion redirect |
| `components/ExploreClient.tsx` | Public Explore gallery with category filters, loading/error/empty states |
| `components/MyGuidesClient.tsx` | Owner library with status filters, retry, delete |
| `components/GuideDetailClient.tsx` | Guide fetch, ownership checks, visibility toggle, delete |
| `components/TutorialGuideView.tsx` | General tutorial layout: overview, key takeaways, timestamped steps, and tips |
| `components/VideoCompanionPlayer.tsx` | Plays `guide.videoUrl` (Range-capable local backend or presigned S3 URL) |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:3001` | Backend API origin |
| `NEXT_PUBLIC_ASSETS_BASE_URL` | — | Private S3 assets bucket REST URL used to render frames/video via presigned URLs |
| `NEXT_PUBLIC_DEV_AUTH_TOKEN` | `dev-user` | Local bearer token (local auth mode only) |
| `NEXT_PUBLIC_COGNITO_USER_POOL_ID` | — | Cognito user pool ID (enables Cognito when paired with the client ID) |
| `NEXT_PUBLIC_COGNITO_CLIENT_ID` | — | Cognito SPA app client ID (no secret) |
| `NEXT_PUBLIC_COGNITO_REGION` | region prefix of pool ID | Cognito region (e.g. `us-east-1`) |
| `NEXT_PUBLIC_AUTH_MODE` | auto | `local` or `cognito`; auto-enables Cognito when both Cognito IDs are set |

`NEXT_PUBLIC_*` values are inlined at build time. For deployed builds set them in the Amplify branch environment variables; `frontend/.env.local` is gitignored and local-only.

## AWS Amplify Hosting deployment

The production frontend is hosted by AWS Amplify Hosting using the classic `amplify` API (`WEB_COMPUTE` platform, Git-connected to `RxJP/ReelGuide`, branch `main`).

- **Live dev frontend:** <https://main.d2a57m156zoyu8.amplifyapp.com>
- **Live dev API:** <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com> (health: <https://3qi8ra8980.execute-api.us-east-1.amazonaws.com/api/health>)
- Amplify app `reelguide-dev-web` (`d2a57m156zoyu8`), branch `main`

Next.js SSR cannot use Amplify's manual zip/drag-and-drop deployment; Amplify builds from Git using the root `amplify.yml`:

- `appRoot: frontend`, with `AMPLIFY_MONOREPO_APP_ROOT=frontend` set on the app/branch.
- `npm ci` → `npm run build`, artifacts from `frontend/.next`.
- Six `NEXT_PUBLIC_*` build variables from `infra/.state.<stage>.json` (`outputs.frontendEnv`).

One-time GitHub prerequisite: install the AWS Amplify GitHub App for `us-east-1` at <https://github.com/apps/aws-amplify-us-east-1/installations/new> and grant it access to `RxJP/ReelGuide`. Programmatic creates with a fine-grained `AMPLIFY_GITHUB_TOKEN` connect using `repositoryCloneMethod=TOKEN`; without the GitHub App, builds fail immediately with the misleading `Unable to assume specified IAM Role` message even when IAM is configured correctly.

Deploy/update after `python3 infra/deploy.py apply --stage dev --yes`:

```bash
python3 infra/deploy_frontend.py deploy --stage dev --yes
```

The script creates/updates the app and branch, starts a `RELEASE` job (or waits for an auto-triggered pending/running job), polls until completion, records the app ID/branch/default domain/frontend URL in state, and you then re-run `infra/deploy.py apply` so the Amplify origin is included in API Gateway, Lambda, and S3 CORS (persisted automatically on future applies). See `infra/README.md` for details, status/delete commands, and the `AMPLIFY_GITHUB_TOKEN` requirement for first-time app creation (rotate the token after deployment).

Sample clips for the upload presets live in `public/samples/` (`sample-cooking.mp4`, `sample-leetcode.mp4`, `sample-tutorial.mp4`) and are generated from the backend placeholder images with FFmpeg. The General template card uses `public/images/general_tutorial.jpg`.
