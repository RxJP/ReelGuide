# ReelGuide Postman checks

These collection checks cover the local backend that is implemented now: health, auth and validation errors, signed local upload, guide creation and processing, My Guides, owner visibility changes, private guide access, Explore, and deleting the guide created by the run.

## Start the project

From the repository root, run `./scripts/dev.sh` and leave it running. The default API is `http://localhost:3001`. Local auth accepts any non-empty bearer token; the supplied environment uses `dev-user`.

## Import and configure Postman

1. Import `ReelGuide Local API.postman_collection.json` and `ReelGuide Local.postman_environment.json` into the Postman **desktop app**.
2. Select the **ReelGuide Local** environment.
3. In the collection, open **05 · Upload video file (select a file in Postman)**. Under **Body**, choose **binary** and select the video you already uploaded through the app (or another supported local video). Save the request if Postman prompts you.
4. Confirm the selected file's MIME type matches `contentType`. Supported types are `video/mp4`, `video/quicktime`, and `video/webm`. The supplied 1024-byte `fileSizeBytes` is used only when requesting a local upload URL; the backend independently enforces its 500 MiB maximum while receiving the upload.

The collection captures `guideId`, `s3Key`, and `uploadUrl` from the presign response. The selected video is PUT to the returned local signed URL, then the guide is created against that upload.

## Run the suite

Choose **Run collection** and set a request delay of **1000–2000 ms**. Run requests in order. The status request loops until processing reaches `completed`; it stops the run if processing reaches `failed`. The later requests verify ownership, visibility, public Explore behavior, and deletion. The suite deletes the guide it creates at the end.

To exercise the LeetCode path instead, change the `template` environment value to `leetcode` and `guideTitle` to an appropriate programming walkthrough title. Use a video that matches the selected template for meaningful generated content.

If a run stops before cleanup, use the captured `guideId` to delete that guide with `DELETE {{baseUrl}}/api/guides/{{guideId}}` and `Authorization: Bearer {{token}}`, or leave it in **My Guides** for later inspection.

## Current scope

This collection targets the local API. Its processing pipeline uses deterministic local content generation, not Bedrock or Amazon Transcribe. It does not exercise Cognito, AWS resources, or the frontend UI. The Postman suite complements the backend's existing automated tests; it does not replace them.

## Test Cognito signup

Import `ReelGuide Cognito Auth.postman_collection.json` and `ReelGuide Cognito.postman_environment.json`. Select the **ReelGuide Cognito** environment and set `clientId` to the Cognito app client ID from `frontend/.env.local` (do not export or share that environment with credentials). Enter a unique `email` you can access and a password with at least 8 characters, including uppercase, lowercase, and a number.

Send **01 · Sign up**. Check that email for the Cognito code, paste it into `confirmationCode`, then send **02 · Confirm email code**. Finally send **04 · Sign in after confirmation**. **03 · Resend confirmation code** is optional. These requests go directly to the configured AWS Cognito pool; they do not call the local ReelGuide API. Each signup creates a real Cognito account.

The deployed pool must allow public self-signup before request 01 can succeed. The infrastructure code now enables that setting for new pools and changes an existing pool during `python infra/deploy.py apply --stage dev`. Until that change is applied, Cognito may reject the signup request even though the frontend and Postman request are configured correctly. This collection uses a public SPA client and does not require AWS credentials or a client secret.
