#!/usr/bin/env python3
"""Idempotent ReelGuide frontend deployment to AWS Amplify Hosting (boto3 only).

Usage:
    python3 infra/deploy_frontend.py deploy --stage dev --yes
    python3 infra/deploy_frontend.py status --stage dev
    python3 infra/deploy_frontend.py delete --stage dev --confirm-stage dev

The Amplify app uses the classic Amplify Hosting API (`amplify`, platform
WEB_COMPUTE) with a Git-connected branch. GitHub access is read from the
AMPLIFY_GITHUB_TOKEN environment variable only when the app does not exist yet;
the token is never written to state, logs, or disk.
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path
from typing import Any

import boto3
from botocore.exceptions import BotoCoreError, ClientError

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import deploy  # noqa: E402
from config import (  # noqa: E402
    AMPLIFY_APP_ROOT,
    AMPLIFY_BRANCH,
    AMPLIFY_FRAMEWORK,
    AMPLIFY_REPOSITORY_URL,
    AMPLIFY_TOKEN_ENV,
    DeployConfig,
    load_state,
    save_state,
)
from modules import amplify  # noqa: E402
from modules.common import client_error_code  # noqa: E402

REQUIRED_FRONTEND_ENV_KEYS = (
    "NEXT_PUBLIC_API_BASE_URL",
    "NEXT_PUBLIC_ASSETS_BASE_URL",
    "NEXT_PUBLIC_COGNITO_USER_POOL_ID",
    "NEXT_PUBLIC_COGNITO_CLIENT_ID",
    "NEXT_PUBLIC_COGNITO_REGION",
    "NEXT_PUBLIC_AUTH_MODE",
)
DEFAULT_JOB_TIMEOUT_SECONDS = 1800.0
DEFAULT_POLL_SECONDS = 10.0


def log(message: str) -> None:
    deploy.log(message)


def section(title: str) -> None:
    deploy.section(title)


def _session_for(args: argparse.Namespace, region: str | None) -> boto3.session.Session:
    kwargs: dict[str, Any] = {}
    if args.profile:
        kwargs["profile_name"] = args.profile
    if region:
        kwargs["region_name"] = region
    return boto3.session.Session(**kwargs)


def _env_seconds(
    env_name: str, cli_value: float | None, default: float
) -> float:
    if cli_value is not None:
        if cli_value <= 0:
            raise ValueError(f"{env_name} must be positive")
        return float(cli_value)
    raw = str(os.environ.get(env_name, "")).strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{env_name} must be a number (got {raw!r})") from exc
    if value <= 0:
        raise ValueError(f"{env_name} must be positive (got {raw!r})")
    return value


def _validate_local_files(config: DeployConfig) -> None:
    required = [
        config.repo_root / "amplify.yml",
        config.repo_root / "frontend" / "package-lock.json",
        config.repo_root / "frontend" / "next.config.ts",
    ]
    missing = [str(path) for path in required if not path.exists()]
    if missing:
        raise FileNotFoundError(
            "Missing required frontend/repository files:\n  "
            + "\n  ".join(missing)
        )


def _frontend_env_from_state(state: dict[str, Any]) -> dict[str, str]:
    outputs = state.get("outputs") or {}
    frontend_env = outputs.get("frontendEnv") or {}
    missing = [
        key
        for key in REQUIRED_FRONTEND_ENV_KEYS
        if not str(frontend_env.get(key) or "").strip()
    ]
    if missing:
        raise RuntimeError(
            "State outputs are missing required frontend env vars: "
            + ", ".join(missing)
            + ". Run `python3 infra/deploy.py apply --stage <stage> --yes` first."
        )
    return {key: str(frontend_env[key]) for key in REQUIRED_FRONTEND_ENV_KEYS}


def _amplify_resource(
    *,
    app: dict[str, Any],
    branch: dict[str, Any],
    config: DeployConfig,
) -> dict[str, Any]:
    app_id = str(app["appId"])
    branch_name = str(branch.get("branchName") or AMPLIFY_BRANCH)
    default_domain = str(app.get("defaultDomain") or f"{app_id}.amplifyapp.com")
    return {
        "app_id": app_id,
        "app_arn": str(app.get("appArn") or ""),
        "app_name": str(app.get("name") or config.amplify_app_name),
        "repository": str(app.get("repository") or AMPLIFY_REPOSITORY_URL),
        "platform": str(app.get("platform") or amplify.PLATFORM),
        "repository_clone_method": str(app.get("repositoryCloneMethod") or ""),
        "branch_name": branch_name,
        "stage": str(branch.get("stage") or amplify.STAGE),
        "framework": str(branch.get("framework") or AMPLIFY_FRAMEWORK),
        "default_domain": default_domain,
        "frontend_url": f"https://{branch_name}.{default_domain}",
        "iam_service_role_arn": str(app.get("iamServiceRoleArn") or ""),
        "iam_service_role_name": config.amplify_role_name,
        "compute_role_arn": str(
            branch.get("computeRoleArn") or app.get("computeRoleArn") or ""
        ),
    }


def _save_with_outputs(
    config: DeployConfig, state: dict[str, Any]
) -> dict[str, Any]:
    outputs = deploy.build_outputs(config, state)
    state["outputs"] = outputs
    save_state(config, state)
    return outputs


def deploy_command(args: argparse.Namespace) -> int:
    config = deploy.make_config(args, require_account=True)
    state = load_state(config)
    if state is None:
        raise RuntimeError(
            f"No state file at {config.state_file}. Deploy the backend first: "
            f"python3 infra/deploy.py apply --stage {config.stage} --yes"
        )

    print("ReelGuide frontend deployment plan (AWS Amplify Hosting)")
    print(f"  stage:      {config.stage}")
    print(f"  region:     {config.region}")
    print(f"  app name:   {config.amplify_app_name}")
    print(f"  repository: {AMPLIFY_REPOSITORY_URL}")
    print(f"  branch:     {AMPLIFY_BRANCH} ({amplify.STAGE}, {AMPLIFY_FRAMEWORK})")
    print(f"  platform:   {amplify.PLATFORM}")
    print(f"  app root:   {AMPLIFY_APP_ROOT}")
    if not args.yes:
        print(
            "\nRefusing to deploy without --yes. Re-run:\n"
            f"  python3 infra/deploy_frontend.py deploy --stage {config.stage} --yes",
            file=sys.stderr,
        )
        return 2

    _validate_local_files(config)
    frontend_env = _frontend_env_from_state(state)
    resources = state.setdefault("resources", {})
    existing = resources.get("amplify") or {}
    access_token = os.environ.get(AMPLIFY_TOKEN_ENV, "").strip() or None

    session = _session_for(args, config.region)
    amplify_client = session.client("amplify", region_name=config.region)
    iam_client = session.client("iam", region_name=config.region)

    section("Amplify IAM service role")
    role_info = amplify.ensure_service_role(iam_client, config, log=log)
    if role_info.get("created"):
        log("Waiting for new IAM role propagation...")
        time.sleep(8)

    section("Amplify Hosting app")
    app = amplify.ensure_app(
        amplify_client,
        config,
        app_name=config.amplify_app_name,
        repository=AMPLIFY_REPOSITORY_URL,
        environment_variables={"AMPLIFY_MONOREPO_APP_ROOT": AMPLIFY_APP_ROOT},
        access_token=access_token,
        existing_app_id=existing.get("app_id"),
        iam_service_role_arn=role_info.get("role_arn"),
        log=log,
    )
    app_id = str(app["appId"])

    section("Amplify branch and build environment")
    branch_env = {
        **frontend_env,
        "AMPLIFY_MONOREPO_APP_ROOT": AMPLIFY_APP_ROOT,
    }
    branch = amplify.ensure_branch(
        amplify_client,
        config,
        app_id=app_id,
        branch_name=AMPLIFY_BRANCH,
        environment_variables=branch_env,
        log=log,
    )
    # Refresh app metadata after creation/update so defaultDomain is current.
    app = amplify_client.get_app(appId=app_id)["app"]
    resource = _amplify_resource(app=app, branch=branch, config=config)
    resources["amplify"] = resource
    _save_with_outputs(config, state)

    clone_method = resource.get("repository_clone_method") or ""
    if clone_method and clone_method != "TOKEN":
        log(
            f"Note: repository connection uses clone method {clone_method}; "
            "Amplify builds still work but the console may suggest migrating "
            "to the GitHub App."
        )

    if args.no_build:
        print(f"\nAmplify app/branch ready: {resource['frontend_url']}")
        print("Skipped release job (--no-build).")
        return 0

    section("Amplify release job")
    timeout_seconds = _env_seconds(
        "AMPLIFY_JOB_TIMEOUT_SECONDS", args.job_timeout, DEFAULT_JOB_TIMEOUT_SECONDS
    )
    poll_seconds = _env_seconds(
        "AMPLIFY_JOB_POLL_SECONDS", args.poll_interval, DEFAULT_POLL_SECONDS
    )
    try:
        job_summary = amplify.start_release_job(
            amplify_client,
            app_id,
            AMPLIFY_BRANCH,
            log=log,
        )
    except ClientError as exc:
        if client_error_code(exc) != "LimitExceededException":
            raise
        active_job = amplify.find_active_job(
            amplify_client, app_id, AMPLIFY_BRANCH
        )
        if active_job is None:
            raise
        job_summary = active_job
        log(
            f"Branch {AMPLIFY_BRANCH} already has pending/running job "
            f"{active_job.get('jobId')} ({active_job.get('status')}); "
            "waiting for that job"
        )
    job_id = str(job_summary["jobId"])
    resources["amplify"].update(amplify.job_state_fields(job_summary))
    _save_with_outputs(config, state)
    log(f"Amplify job id: {job_id}")

    try:
        job = amplify.wait_for_job(
            amplify_client,
            app_id,
            AMPLIFY_BRANCH,
            job_id,
            timeout_seconds=timeout_seconds,
            poll_seconds=poll_seconds,
            log=log,
        )
    except Exception:
        try:
            latest = amplify_client.get_job(
                appId=app_id, branchName=AMPLIFY_BRANCH, jobId=job_id
            )["job"]
            resources["amplify"].update(amplify.job_state_fields(latest))
            _save_with_outputs(config, state)
        except Exception:
            pass
        log(
            "Hint: if the BUILD log says 'Unable to assume specified IAM Role', "
            "verify the AWS Amplify GitHub App (aws-amplify-<region>) is "
            f"installed and has access to {AMPLIFY_REPOSITORY_URL}."
        )
        raise

    resources["amplify"].update(amplify.job_state_fields(job))
    outputs = _save_with_outputs(config, state)

    print("\nFrontend deploy complete.")
    print(f"  Amplify app ID:  {outputs.get('amplifyAppId')}")
    print(f"  Amplify branch:  {outputs.get('amplifyBranch')}")
    print(f"  Frontend URL:    {outputs.get('frontendUrl')}")
    print(f"  Build job:       {job_id} {amplify.job_summary(job).get('status')}")
    print(
        "\nNext: apply backend CORS with the persisted Amplify origin:\n"
        f"  python3 infra/deploy.py apply --stage {config.stage} --yes"
    )
    return 0


def status_command(args: argparse.Namespace) -> int:
    config = deploy.make_config(args, require_account=False)
    state = load_state(config)
    if state is None:
        print(f"No state file at {config.state_file}; stage is not deployed.")
        return 0
    resource = (state.get("resources") or {}).get("amplify") or {}
    if not resource:
        print("Amplify app is not recorded in state yet.")
        print(
            f"Run: python3 infra/deploy_frontend.py deploy --stage {config.stage} --yes"
        )
        return 0

    print("Amplify Hosting frontend:")
    print(f"  app:            {resource.get('app_name')} ({resource.get('app_id')})")
    print(f"  repository:     {resource.get('repository')}")
    print(f"  branch/stage:   {resource.get('branch_name')} ({resource.get('stage')})")
    print(f"  framework:      {resource.get('framework')}")
    print(f"  frontend URL:   {resource.get('frontend_url')}")
    print(f"  clone method:   {resource.get('repository_clone_method') or 'unknown'}")
    print(
        f"  service role:   {resource.get('iam_service_role_name') or 'unknown'} "
        f"({resource.get('iam_service_role_arn') or 'not set'})"
    )
    last_job_id = resource.get("last_job_id")
    if last_job_id:
        print(
            f"  last job:       {last_job_id} "
            f"{resource.get('last_job_status') or 'UNKNOWN'}"
        )
    else:
        print("  last job:       not recorded in state")

    try:
        session = _session_for(args, config.region)
        client = session.client("amplify", region_name=config.region)
    except Exception as exc:
        print(f"  AWS session unavailable: {exc}")
        return 0

    app_id = str(resource.get("app_id") or "")
    branch_name = str(resource.get("branch_name") or AMPLIFY_BRANCH)
    try:
        app = client.get_app(appId=app_id)["app"]
        branch = client.get_branch(appId=app_id, branchName=branch_name)["branch"]
        jobs = client.list_jobs(
            appId=app_id, branchName=branch_name, maxResults=1
        ).get("jobSummaries") or []
        latest = jobs[0] if jobs else {}
        print("\nLive status (read-only):")
        print(f"  app: present ({app.get('name')}, platform={app.get('platform')})")
        print(
            f"  branch: present ({branch_name}, stage={branch.get('stage')}, "
            f"framework={branch.get('framework')})"
        )
        if latest:
            job_type = (
                f" {latest.get('jobType')}" if latest.get("jobType") else ""
            )
            print(
                f"  latest job: {latest.get('jobId')}{job_type} "
                f"{latest.get('status')}"
            )
    except Exception as exc:
        print(f"\nLive status unavailable ({client_error_code(exc)}).")
    return 0


def delete_command(args: argparse.Namespace) -> int:
    config = deploy.make_config(args, require_account=True)
    state = load_state(config)
    expected = config.stage
    if args.confirm_stage is not None:
        if args.confirm_stage != expected:
            print(
                f"--confirm-stage must exactly match the stage name {expected!r}.",
                file=sys.stderr,
            )
            return 2
    else:
        if not sys.stdin.isatty():
            print(
                "Refusing to delete without explicit confirmation. Re-run with "
                f"--confirm-stage {expected}.",
                file=sys.stderr,
            )
            return 2
        typed = input(
            f"Type the stage name {expected!r} to confirm deleting the Amplify app: "
        ).strip()
        if typed != expected:
            print("Confirmation did not match; aborting.", file=sys.stderr)
            return 2

    session = _session_for(args, config.region)
    client = session.client("amplify", region_name=config.region)
    iam_client = session.client("iam", region_name=config.region)
    app_id = ((state or {}).get("resources", {}).get("amplify") or {}).get("app_id")
    section("Amplify Hosting app")
    amplify.delete_app(client, config, app_id=app_id, log=log)
    section("Amplify IAM service role")
    amplify.delete_service_role(iam_client, config, log=log)

    if state is not None:
        resources = state.get("resources") or {}
        if resources.pop("amplify", None) is not None:
            outputs = deploy.build_outputs(config, state)
            state["outputs"] = outputs
            save_state(config, state)
            print(f"Updated state file: {config.state_file}")
    print(
        "\nNote: CORS origins on API Gateway/Lambda/S3 still include the old "
        "frontend URL until the next backend apply:\n"
        f"  python3 infra/deploy.py apply --stage {config.stage} --yes"
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Idempotent ReelGuide AWS Amplify Hosting frontend deployment (boto3)"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--stage",
        default=None,
        help="Deployment stage (default: REELGUIDE_STAGE or 'dev')",
    )
    common.add_argument(
        "--region",
        default=None,
        help="AWS region (default: AWS_REGION or us-east-1)",
    )
    common.add_argument(
        "--account-id",
        default=None,
        help="AWS account id override (default: STS caller identity)",
    )
    common.add_argument(
        "--profile",
        default=None,
        help="Optional AWS CLI profile name for boto3 Session",
    )

    deploy_parser = sub.add_parser(
        "deploy",
        parents=[common],
        help="Create/update the Amplify app and branch, then run a RELEASE job",
    )
    deploy_parser.add_argument(
        "--yes",
        action="store_true",
        help="Confirm creating/updating Amplify resources and starting a build",
    )
    deploy_parser.add_argument(
        "--no-build",
        action="store_true",
        help="Only create/update the app and branch; do not start a build",
    )
    deploy_parser.add_argument(
        "--job-timeout",
        type=float,
        default=None,
        help=(
            "Seconds to wait for the release job "
            "(default: AMPLIFY_JOB_TIMEOUT_SECONDS or 1800)"
        ),
    )
    deploy_parser.add_argument(
        "--poll-interval",
        type=float,
        default=None,
        help=(
            "Seconds between job status polls "
            "(default: AMPLIFY_JOB_POLL_SECONDS or 10)"
        ),
    )

    sub.add_parser(
        "status",
        parents=[common],
        help="Show stored Amplify state and live read-only app/branch status",
    )

    delete_parser = sub.add_parser(
        "delete",
        parents=[common],
        help="Delete the Amplify app (requires typed stage confirmation)",
    )
    delete_parser.add_argument(
        "--confirm-stage",
        default=None,
        help="Explicit non-interactive confirmation; must equal the stage name",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "deploy":
            return deploy_command(args)
        if args.command == "status":
            return status_command(args)
        if args.command == "delete":
            return delete_command(args)
        parser.error(f"Unknown command: {args.command}")
        return 2
    except KeyboardInterrupt:
        print("\nAborted.", file=sys.stderr)
        return 130
    except (BotoCoreError, ClientError, RuntimeError, ValueError, FileNotFoundError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
