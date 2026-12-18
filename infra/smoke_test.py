#!/usr/bin/env python3
"""Safe, low-cost smoke test for a deployed ReelGuide AWS stack.

Checks performed:
  * GET /api/health returns 200 with ok=true
  * GET /api/guides/explore returns 200 with an items list
  * GET /api/guides without a token is rejected with 401
  * With a token (--token, REELGUIDE_SMOKE_TOKEN, or --create-smoke-user):
      - GET /api/guides returns 200 with an items list
      - POST /api/uploads/presign returns a presigned URL (does not upload)
  * --create-smoke-user creates a temporary Cognito user, signs in with
    USER_PASSWORD_AUTH to get an ID token, and deletes the user afterward.

No guides are created or deleted by this script.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import boto3  # noqa: E402

from config import build_config, load_state  # noqa: E402


class SmokeFailure(Exception):
    pass


def http_json(
    method: str,
    url: str,
    *,
    token: str | None = None,
    body: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> tuple[int, Any]:
    data: bytes | None = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            status = response.status
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        status = exc.code
    except urllib.error.URLError as exc:
        raise SmokeFailure(f"{method} {url} failed: {exc.reason}") from exc
    if not raw:
        return status, None
    try:
        return status, json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return status, raw.decode("utf-8", errors="replace")


def check(condition: bool, label: str, detail: str, failures: list[str]) -> None:
    if condition:
        print(f"  PASS  {label}: {detail}")
    else:
        failures.append(f"{label}: {detail}")
        print(f"  FAIL  {label}: {detail}")


def create_smoke_token(
    args: argparse.Namespace, *, pool_id: str, client_id: str, region: str
) -> tuple[str | None, Any, str | None]:
    email = args.smoke_email or f"reelguide-smoke-{uuid.uuid4().hex[:12]}@example.com"
    password = f"Rg7!{secrets.token_hex(8)}"
    session_kwargs: dict[str, Any] = {"region_name": region}
    if args.profile:
        session_kwargs["profile_name"] = args.profile
    session = boto3.session.Session(**session_kwargs)
    client = session.client("cognito-idp")
    try:
        client.admin_create_user(
            UserPoolId=pool_id,
            Username=email,
            MessageAction="SUPPRESS",
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
            ],
        )
        client.admin_set_user_password(
            UserPoolId=pool_id,
            Username=email,
            Password=password,
            Permanent=True,
        )
        auth = client.initiate_auth(
            ClientId=client_id,
            AuthFlow="USER_PASSWORD_AUTH",
            AuthParameters={"USERNAME": email, "PASSWORD": password},
        )
        token = (auth.get("AuthenticationResult") or {}).get("IdToken")
        if not isinstance(token, str) or not token:
            raise SmokeFailure(
                "Cognito USER_PASSWORD_AUTH completed without an IdToken"
            )
        print(f"  Created temporary Cognito smoke user: {email}")
        return token, client, email
    except Exception:
        try:
            client.admin_delete_user(UserPoolId=pool_id, Username=email)
        except Exception:
            pass
        raise


def cleanup_smoke_user(client: Any, pool_id: str, email: str | None) -> None:
    if not client or not email:
        return
    try:
        client.admin_delete_user(UserPoolId=pool_id, Username=email)
        print(f"  Deleted temporary Cognito smoke user: {email}")
    except Exception as exc:  # pragma: no cover - reporting path
        print(
            f"  WARN  Could not delete temporary smoke user {email}: {exc}",
            file=sys.stderr,
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run read-only smoke checks against a deployed ReelGuide AWS stack"
    )
    parser.add_argument(
        "--stage", default=None, help="Stage name used to locate infra/.state.<stage>.json"
    )
    parser.add_argument("--region", default=None, help="AWS region override")
    parser.add_argument("--api-url", default=None, help="API base URL override")
    parser.add_argument(
        "--token",
        default=None,
        help="ID token for authenticated checks (or set REELGUIDE_SMOKE_TOKEN)",
    )
    parser.add_argument(
        "--create-smoke-user",
        action="store_true",
        help="Create a temporary Cognito user via admin APIs and delete it afterward",
    )
    parser.add_argument(
        "--smoke-email",
        default=None,
        help="Optional email address for --create-smoke-user (defaults to a unique address)",
    )
    parser.add_argument("--profile", default=None, help="AWS CLI profile for Cognito admin calls")
    args = parser.parse_args(argv)

    config = build_config(
        stage=args.stage,
        region=args.region,
        account_id="000000000000",
        env=os.environ,
        repo_root=REPO_ROOT,
    )
    state = load_state(config)
    outputs = (state or {}).get("outputs") or {}
    api_url = (args.api_url or outputs.get("apiBaseUrl") or "").rstrip("/")
    if not api_url:
        print(
            "Error: no API URL. Deploy first (state file missing) or pass --api-url.",
            file=sys.stderr,
        )
        return 2

    token = args.token or os.environ.get("REELGUIDE_SMOKE_TOKEN", "").strip() or None
    pool_id = outputs.get("userPoolId") or ""
    client_id = outputs.get("userPoolClientId") or ""
    region = str(outputs.get("cognitoRegion") or config.region)
    smoke_client: Any = None
    smoke_email: str | None = None
    failures: list[str] = []
    try:
        if args.create_smoke_user and not token:
            if not pool_id or not client_id:
                print(
                    "Error: state outputs are missing Cognito pool/client ids.",
                    file=sys.stderr,
                )
                return 2
            token, smoke_client, smoke_email = create_smoke_token(
                args, pool_id=pool_id, client_id=client_id, region=region
            )

        print(f"Smoke testing {api_url}")
        status, payload = http_json("GET", f"{api_url}/api/health")
        check(
            status == 200 and isinstance(payload, dict) and payload.get("ok") is True,
            "health",
            f"HTTP {status} {payload}",
            failures,
        )

        status, payload = http_json("GET", f"{api_url}/api/guides/explore")
        check(
            status == 200
            and isinstance(payload, dict)
            and isinstance(payload.get("items"), list),
            "explore",
            f"HTTP {status}, items={len(payload.get('items', [])) if isinstance(payload, dict) and isinstance(payload.get('items'), list) else 'n/a'}",
            failures,
        )

        status, payload = http_json("GET", f"{api_url}/api/guides")
        check(
            status == 401,
            "unauthenticated /api/guides",
            f"HTTP {status} (expected 401 in Cognito mode)",
            failures,
        )

        if token:
            status, payload = http_json(
                "GET", f"{api_url}/api/guides", token=token
            )
            check(
                status == 200
                and isinstance(payload, dict)
                and isinstance(payload.get("items"), list),
                "authenticated /api/guides",
                f"HTTP {status}, items={len(payload.get('items', [])) if isinstance(payload, dict) and isinstance(payload.get('items'), list) else 'n/a'}",
                failures,
            )

            status, payload = http_json(
                "POST",
                f"{api_url}/api/uploads/presign",
                token=token,
                body={
                    "fileName": "smoke-test.mp4",
                    "contentType": "video/mp4",
                    "fileSizeBytes": 1024,
                },
            )
            ok = (
                status == 200
                and isinstance(payload, dict)
                and isinstance(payload.get("uploadUrl"), str)
                and payload["uploadUrl"].startswith("https://")
                and isinstance(payload.get("s3Key"), str)
                and isinstance(payload.get("guideId"), str)
            )
            check(
                ok,
                "presign",
                f"HTTP {status}"
                + (
                    f", guideId={payload.get('guideId')}"
                    if isinstance(payload, dict) and payload.get("guideId")
                    else ""
                ),
                failures,
            )
        else:
            print(
                "  SKIP  authenticated checks (pass --token, set "
                "REELGUIDE_SMOKE_TOKEN, or use --create-smoke-user)"
            )
    except SmokeFailure as exc:
        failures.append(str(exc))
        print(f"  FAIL  {exc}", file=sys.stderr)
    except Exception as exc:
        failures.append(str(exc))
        print(f"  FAIL  unexpected error: {exc}", file=sys.stderr)
    finally:
        if smoke_client is not None and pool_id:
            cleanup_smoke_user(smoke_client, pool_id, smoke_email)

    if failures:
        print(f"\nSmoke test FAILED ({len(failures)} failure(s)).", file=sys.stderr)
        return 1
    print("\nSmoke test PASSED.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
