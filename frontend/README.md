# ReelGuide Frontend

Next.js 15 App Router frontend for ReelGuide — turns narrated cooking and programming videos into structured editorial cookbooks and interactive LeetCode guides.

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
- `npm run build` — production build (`output: 'standalone'`)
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
| `components/VideoCompanionPlayer.tsx` | Plays `guide.videoUrl` (Range-capable local backend or presigned S3 URL) |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:3001` | Backend API origin |
| `NEXT_PUBLIC_DEV_AUTH_TOKEN` | `dev-user` | Local bearer token |
| `NEXT_PUBLIC_COGNITO_USER_POOL_ID` | — | Reserved for AWS deployment |
| `NEXT_PUBLIC_COGNITO_CLIENT_ID` | — | Reserved for AWS deployment |

Sample clips for the upload presets live in `public/samples/` and are generated from the backend placeholder images with FFmpeg.
