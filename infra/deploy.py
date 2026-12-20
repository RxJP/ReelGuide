#!/usr/bin/env python3
"""Idempotent ReelGuide AWS deployment script (boto3 only).

Usage:
    python3 infra/deploy.py plan    --stage dev
    python3 infra/deploy.py apply   --stage dev --yes
    python3 infra/deploy.py status  --stage dev
    python3 infra/deploy.py destroy --stage dev

Resources are stage-prefixed (`reelguide-<stage>-...`) and tagged. State is
stored in `infra/.state.<stage>.json` (gitignored). No infrastructure is
deployed unless `apply --yes` is run explicitly.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable

import boto3
from botocore.exceptions import BotoCoreError, ClientError

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from config import (  # noqa: E402
    AMPLIFY_FRAMEWORK,
    AMPLIFY_BRANCH,
    PLACEHOLDER_FILES,
    DeployConfig,
    build_config,
    delete_state,
    initial_state,
    load_state,
    merge_persisted_frontend_origin,
    resolve_account_id,
    save_state,
)
from modules import (  # noqa: E402
    amplify,
    apigateway,
    cognito,
    dynamodb,
    ecr,
    iam,
    lambda_build,
    lambdas,
    logs,
    s3,
    stepfunctions,
)
from modules.common import client_error_code  # noqa: E402


def log(message: str) -> None:
    print(f"  {message}", flush=True)


def section(title: str) -> None:
    print(f"\n== {title} ==", flush=True)


def _session_for(args: argparse.Namespace, region: str | None) -> boto3.session.Session:
    kwargs: dict[str, Any] = {}
    if args.profile:
        kwargs["profile_name"] = args.profile
    if region:
        kwargs["region_name"] = region
    return boto3.session.Session(**kwargs)


def make_config(args: argparse.Namespace, *, require_account: bool) -> DeployConfig:
    region = (
        args.region
        or os.environ.get("AWS_REGION", "").strip()
        or os.environ.get("AWS_DEFAULT_REGION", "").strip()
        or None
    )
    account_id = (args.account_id or "").strip() or os.environ.get(
        "AWS_ACCOUNT_ID", ""
    ).strip()
    if not account_id:
        try:
            session = _session_for(args, region)
            account_id = resolve_account_id(session)
        except Exception as exc:
            if require_account:
                raise RuntimeError(
                    "Could not resolve AWS account id via STS "
                    f"({exc}). Set AWS_ACCOUNT_ID or pass --account-id."
                ) from exc
            print(
                "Warning: could not resolve AWS account id via STS "
                f"({exc}); using placeholder 000000000000 for display only. "
                "Pass --account-id for exact bucket names.",
                file=sys.stderr,
            )
            account_id = "000000000000"
    return build_config(
        stage=args.stage,
        region=region,
        account_id=account_id,
        env=os.environ,
        repo_root=REPO_ROOT,
    )


def make_clients(
    session: boto3.session.Session, config: DeployConfig
) -> dict[str, Any]:
    return {
        "logs": session.client("logs", region_name=config.region),
        "iam": session.client("iam", region_name=config.region),
        "s3": session.client("s3", region_name=config.region),
        "dynamodb": session.client("dynamodb", region_name=config.region),
        "cognito-idp": session.client("cognito-idp", region_name=config.region),
        "ecr": session.client("ecr", region_name=config.region),
        "lambda": session.client("lambda", region_name=config.region),
        "stepfunctions": session.client(
            "stepfunctions", region_name=config.region
        ),
        "apigatewayv2": session.client("apigatewayv2", region_name=config.region),
        "amplify": session.client("amplify", region_name=config.region),
    }


def print_plan(config: DeployConfig, state: dict[str, Any] | None) -> None:
    print("ReelGuide AWS deployment plan")
    print(f"  stage:   {config.stage}")
    print(f"  region:  {config.region}")
    print(f"  account: {config.account_id}")
    print(f"  prefix:  {config.prefix}")
    print()
    print("Resources (names are deterministic for idempotent updates):")
    print(f"  S3 buckets:        {config.raw_bucket} (raw, private)")
    print(f"                     {config.assets_bucket} (assets, private + API-signed GET URLs)")
    print(f"  DynamoDB table:    {config.guides_table}")
    print("                     GSIs: ownerId-createdAt-index, isPublic-createdAt-index")
    print(f"  Cognito pool:      {config.user_pool_name}")
    print(f"  Cognito SPA app:   {config.spa_client_name} (no secret)")
    print(f"  ECR repository:    {config.ecr_repository_name}")
    print(f"  Step Functions:    {config.state_machine_name}")
    print(f"  HTTP API:          {config.http_api_name} ($default stage, AWS_PROXY)")
    print(
        f"  Amplify Hosting:   {config.amplify_app_name} "
        f"(managed by infra/deploy_frontend.py; branch {AMPLIFY_BRANCH}, "
        f"{AMPLIFY_FRAMEWORK})"
    )
    print("  Lambda functions:")
    for key in ("api", "transcribe", "plan", "extract", "generate", "finalize", "fail"):
        package = "container image" if key == "extract" else "zip bundle"
        print(f"    {config.lambda_names[key]} ({package})")
    print("  IAM roles:")
    for role in (
        config.api_role_name,
        config.pipeline_role_name,
        config.sfn_role_name,
    ):
        print(f"    {role}")
    print(f"  Log groups:        /aws/lambda/<function> x7, {config.sfn_log_group}")
    print(f"                     retention={config.log_retention_days}d")
    print()
    print("Runtime configuration:")
    print(f"  AUTH_MODE=cognito; CORS origins: {', '.join(config.frontend_origins)}")
    print(f"  Bedrock plan model:   {config.bedrock_plan_model_id}")
    print(f"  Bedrock vision model: {config.bedrock_vision_model_id}")
    print(f"  Bedrock max tokens:   {config.bedrock_max_tokens}")
    print(
        "  Transcribe provider:  "
        f"{config.transcribe_provider} (poll every {config.transcribe_poll_interval_ms}ms, "
        f"max {config.transcribe_max_polls} polls)"
    )
    print(
        "  Caps: "
        f"PLAN_MAX_MOMENTS={config.plan_max_moments}, "
        f"MAX_EXTRACT_FRAMES={config.max_extract_frames}, "
        f"UPLOAD_URL_TTL_SECONDS={config.upload_url_ttl_seconds}"
    )
    print(f"  SFN logging:          {config.sfn_log_level}")
    if config.transcribe_provider == "fixture":
        print(
            "  Note: TRANSCRIBE_PROVIDER=fixture uses deterministic fixture "
            "transcripts until AWS Transcribe access is confirmed."
        )
    print()
    if state is None:
        print(f"State file: {config.state_file} (not present — fresh deployment)")
    else:
        resources = state.get("resources", {})
        print(
            f"State file: {config.state_file} "
            f"(updated {state.get('updated_at', 'unknown')}, "
            f"{len(resources)} resource groups recorded)"
        )
        outputs = state.get("outputs") or {}
        if outputs.get("apiBaseUrl"):
            print(f"  API base URL:    {outputs['apiBaseUrl']}")
        if outputs.get("assetsBaseUrl"):
            print(f"  Assets base URL: {outputs['assetsBaseUrl']}")
        if outputs.get("userPoolId"):
            print(f"  Cognito pool:    {outputs['userPoolId']}")
        if outputs.get("frontendUrl"):
            print(f"  Frontend URL:    {outputs['frontendUrl']}")


def _validate_local_files(config: DeployConfig) -> None:
    required = [
        config.asl_template,
        config.dockerfile,
        config.build_script,
        *(config.placeholders_dir / file_name for file_name in PLACEHOLDER_FILES),
        config.backend_dir / "package.json",
        config.backend_dir / "node_modules" / "esbuild",
    ]
    missing = [str(path) for path in required if not path.exists()]
    if missing:
        raise FileNotFoundError(
            "Missing required local files/directories for deployment:\n  "
            + "\n  ".join(missing)
            + "\nRun `npm --prefix backend install` and verify the repository layout."
        )


def build_outputs(config: DeployConfig, state: dict[str, Any]) -> dict[str, Any]:
    resources = state.get("resources", {})
    api = resources.get("apigateway", {})
    cog = resources.get("cognito", {})
    sfn = resources.get("stepfunctions", {})
    frontend_env: dict[str, str] = {}
    api_url = str(api.get("invoke_url") or api.get("api_endpoint") or "")
    if api_url:
        frontend_env["NEXT_PUBLIC_API_BASE_URL"] = api_url
    assets_base_url = config.s3_assets_base_url
    if assets_base_url:
        frontend_env["NEXT_PUBLIC_ASSETS_BASE_URL"] = assets_base_url
    if cog.get("user_pool_id"):
        frontend_env["NEXT_PUBLIC_COGNITO_USER_POOL_ID"] = str(cog["user_pool_id"])
    if cog.get("client_id"):
        frontend_env["NEXT_PUBLIC_COGNITO_CLIENT_ID"] = str(cog["client_id"])
    frontend_env["NEXT_PUBLIC_COGNITO_REGION"] = config.region
    frontend_env["NEXT_PUBLIC_AUTH_MODE"] = "cognito"
    snippet = "\n".join(f'{key}="{value}"' for key, value in frontend_env.items())
    outputs: dict[str, Any] = {
        "stage": config.stage,
        "region": config.region,
        "apiBaseUrl": api_url,
        "assetsBaseUrl": assets_base_url,
        "assetDelivery": "s3-presigned",
        "userPoolId": str(cog.get("user_pool_id", "")),
        "userPoolClientId": str(cog.get("client_id", "")),
        "cognitoRegion": config.region,
        "guidesTable": config.guides_table,
        "rawBucket": config.raw_bucket,
        "assetsBucket": config.assets_bucket,
        "stateMachineArn": str(
            sfn.get("state_machine_arn") or config.state_machine_arn
        ),
        "extractImageUri": str(resources.get("ecr", {}).get("image_uri", "")),
        "frontendEnv": frontend_env,
        "frontendEnvSnippet": snippet,
    }
    amp = resources.get("amplify") or {}
    if amp:
        outputs["amplifyAppId"] = str(amp.get("app_id", ""))
        outputs["amplifyBranch"] = str(amp.get("branch_name", ""))
        outputs["amplifyDefaultDomain"] = str(amp.get("default_domain", ""))
        outputs["frontendUrl"] = str(amp.get("frontend_url", ""))
    return outputs


def print_outputs(outputs: dict[str, Any]) -> None:
    print("Deployment outputs:")
    for key in (
        "stage",
        "region",
        "apiBaseUrl",
        "assetsBaseUrl",
        "assetDelivery",
        "userPoolId",
        "userPoolClientId",
        "guidesTable",
        "stateMachineArn",
        "frontendUrl",
        "amplifyAppId",
        "amplifyBranch",
        "amplifyDefaultDomain",
    ):
        value = outputs.get(key)
        if value:
            print(f"  {key}: {value}")
    snippet = outputs.get("frontendEnvSnippet")
    if snippet:
        print()
        print("Frontend env (frontend/.env.local, Cognito mode):")
        for line in str(snippet).splitlines():
            print(f"  {line}")


def apply_command(args: argparse.Namespace) -> int:
    config = make_config(args, require_account=True)
    state = load_state(config) or initial_state(config)
    config = merge_persisted_frontend_origin(config, state)
    resources = state.setdefault("resources", {})
    state.setdefault("outputs", {})
    print_plan(config, state)
    if not args.yes:
        print(
            "\nRefusing to apply without --yes. Re-run:\n"
            f"  python3 infra/deploy.py apply --stage {config.stage} --yes",
            file=sys.stderr,
        )
        return 2

    _validate_local_files(config)

    section("Packaging Lambda bundles (esbuild)")
    artifacts = lambda_build.build_artifacts(config, log)
    resources["packaging"] = {
        key: {
            k: v
            for k, v in artifact.items()
            if k in ("sha256_hex", "image_tag", "source_hash")
        }
        for key, artifact in artifacts.items()
    }
    save_state(config, state)

    session = _session_for(args, config.region)
    clients = make_clients(session, config)

    try:
        section("CloudWatch log groups")
        resources["logs"] = logs.ensure_log_groups(
            clients["logs"], config, log
        )
        save_state(config, state)

        section("IAM roles and policies")
        iam_info = iam.ensure_iam(clients["iam"], config, log)
        resources["iam"] = iam_info
        save_state(config, state)
        if iam_info.get("created_roles"):
            log("Waiting for new IAM role propagation...")
            time.sleep(8)

        section("S3 buckets and placeholders")
        s3_info = s3.ensure_buckets(clients["s3"], config, log)
        s3_info["placeholders"] = s3.upload_placeholders(
            clients["s3"], config, log
        )
        resources["s3"] = s3_info
        save_state(config, state)

        section("DynamoDB table and GSIs")
        resources["dynamodb"] = dynamodb.ensure_table(
            clients["dynamodb"], config, log
        )
        save_state(config, state)

        section("Cognito user pool and SPA client")
        resources["cognito"] = cognito.ensure_cognito(
            clients["cognito-idp"], config, log
        )
        save_state(config, state)

        section("ECR repository and extract-frames container image")
        ecr_info = ecr.ensure_repository(clients["ecr"], config, log)
        resources["ecr"] = ecr_info
        save_state(config, state)
        image_info = lambda_build.ensure_extract_image(
            config,
            clients["ecr"],
            ecr_info["repository_uri"],
            skip_extract_image=args.skip_extract_image,
            rebuild_extract=args.rebuild_extract,
            log=log,
        )
        ecr_info.update(image_info)
        resources["ecr"] = ecr_info
        save_state(config, state)

        section("Lambda functions")
        previous_functions = (resources.get("lambdas") or {}).get("functions")
        lambda_info = lambdas.ensure_lambdas(
            clients["lambda"],
            config,
            artifacts,
            api_role_arn=resources["iam"]["api_role_arn"],
            pipeline_role_arn=resources["iam"]["pipeline_role_arn"],
            cognito=resources["cognito"],
            assets_base_url=config.s3_assets_base_url,
            state_machine_arn=config.state_machine_arn,
            extract_image_uri=resources["ecr"]["image_uri"],
            previous_lambdas=previous_functions,
            log=log,
        )
        resources["lambdas"] = lambda_info
        save_state(config, state)

        section("Step Functions state machine")
        resources["stepfunctions"] = stepfunctions.ensure_state_machine(
            clients["stepfunctions"], config, log
        )
        save_state(config, state)

        section("API Gateway HTTP API")
        resources["apigateway"] = apigateway.ensure_http_api(
            clients["apigatewayv2"],
            clients["lambda"],
            config,
            lambda_arn=resources["lambdas"]["functions"]["api"]["function_arn"],
            log=log,
        )
        save_state(config, state)

    except Exception:
        print(
            f"\nApply failed. Partial state is saved at {config.state_file}; "
            "fix the error and re-run apply to resume idempotently.",
            file=sys.stderr,
        )
        raise

    outputs = build_outputs(config, state)
    state["outputs"] = outputs
    save_state(config, state)

    print("\nApply complete.")
    print_outputs(outputs)
    print(f"\nState saved to {config.state_file} (gitignored).")
    print(
        "Next: deploy the frontend with "
        f"`python3 infra/deploy_frontend.py deploy --stage {config.stage} --yes`, "
        "or set the env values above for local use. Use `python3 infra/smoke_test.py "
        f"--stage {config.stage}` for a live API check."
    )
    return 0


def destroy_command(args: argparse.Namespace) -> int:
    config = make_config(args, require_account=True)
    state = load_state(config)
    config = merge_persisted_frontend_origin(config, state)
    print_plan(config, state)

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
                "Refusing to destroy without explicit confirmation. Re-run with "
                f"--confirm-stage {expected} (or interactively type the stage name).",
                file=sys.stderr,
            )
            return 2
        typed = input(
            f"Type the stage name {expected!r} to confirm destroying all resources: "
        ).strip()
        if typed != expected:
            print("Confirmation did not match; aborting.", file=sys.stderr)
            return 2

    session = _session_for(args, config.region)
    clients = make_clients(session, config)
    resources = (state or {}).get("resources", {})
    errors: list[str] = []

    def step(label: str, fn: Callable[[], None]) -> None:
        section(label)
        try:
            fn()
        except Exception as exc:  # keep tearing down independent resources
            errors.append(f"{label}: {exc}")
            print(f"  ERROR: {exc}", file=sys.stderr, flush=True)

    step(
        "Amplify Hosting app",
        lambda: amplify.delete_app(
            clients["amplify"],
            config,
            app_id=(resources.get("amplify") or {}).get("app_id"),
            log=log,
        ),
    )
    step(
        "Amplify IAM service role",
        lambda: amplify.delete_service_role(clients["iam"], config, log=log),
    )
    step(
        "API Gateway HTTP API",
        lambda: apigateway.delete_http_api(
            clients["apigatewayv2"],
            clients["lambda"],
            config,
            api_id=(resources.get("apigateway") or {}).get("api_id"),
            log=log,
        ),
    )
    step(
        "Step Functions state machine",
        lambda: stepfunctions.delete_state_machine(
            clients["stepfunctions"], config, log
        ),
    )
    step(
        "Lambda functions",
        lambda: lambdas.delete_lambdas(clients["lambda"], config, log),
    )
    step(
        "ECR repository",
        lambda: ecr.delete_repository(clients["ecr"], config, log),
    )
    step(
        "S3 buckets",
        lambda: s3.delete_buckets(clients["s3"], config, log),
    )
    step(
        "DynamoDB table",
        lambda: dynamodb.delete_table(clients["dynamodb"], config, log),
    )
    step(
        "Cognito user pool + SPA client",
        lambda: cognito.delete_cognito(clients["cognito-idp"], config, log),
    )
    step(
        "CloudWatch log groups",
        lambda: logs.delete_log_groups(clients["logs"], config, log),
    )
    step(
        "IAM roles",
        lambda: iam.delete_iam(clients["iam"], config, log),
    )

    if errors:
        print("\nDestroy finished with errors:", file=sys.stderr)
        for item in errors:
            print(f"  - {item}", file=sys.stderr)
        print(
            f"State file kept at {config.state_file}; fix issues and re-run destroy.",
            file=sys.stderr,
        )
        return 1

    delete_state(config)
    print(f"\nDestroy complete. Removed state file {config.state_file}.")
    return 0


def status_command(args: argparse.Namespace) -> int:
    config = make_config(args, require_account=False)
    state = load_state(config)
    config = merge_persisted_frontend_origin(config, state)
    print_plan(config, state)
    if state is None:
        print(f"\nNo state file at {config.state_file}; stage is not deployed.")
        return 0

    outputs = state.get("outputs") or {}
    print()
    print_outputs(outputs)

    print("\nLive status (read-only):")
    try:
        session = _session_for(args, config.region)
        clients = make_clients(session, config)
    except Exception as exc:
        print(f"  AWS session unavailable: {exc}")
        return 0

    resources = state.get("resources", {})

    def check_bucket(label: str, bucket: str) -> None:
        try:
            clients["s3"].head_bucket(Bucket=bucket)
            print(f"  {label}: present ({bucket})")
        except Exception as exc:
            print(
                f"  {label}: not available ({client_error_code(exc)}) ({bucket})"
            )

    check_bucket("raw bucket", config.raw_bucket)
    check_bucket("assets bucket", config.assets_bucket)

    try:
        table = clients["dynamodb"].describe_table(TableName=config.guides_table)[
            "Table"
        ]
        print(
            f"  DynamoDB table: {table.get('TableStatus')} "
            f"({config.guides_table}, {len(table.get('GlobalSecondaryIndexes', []) or [])} GSIs)"
        )
    except Exception as exc:
        print(f"  DynamoDB table: not available ({client_error_code(exc)})")

    pool_id = (resources.get("cognito") or {}).get("user_pool_id")
    if pool_id:
        try:
            pool = clients["cognito-idp"].describe_user_pool(UserPoolId=pool_id)[
                "UserPool"
            ]
            print(f"  Cognito pool: present ({pool.get('Name')}, id={pool_id})")
        except Exception as exc:
            print(f"  Cognito pool: not available ({client_error_code(exc)})")

    existing_lambdas = 0
    for key, name in config.lambda_names.items():
        try:
            clients["lambda"].get_function(FunctionName=name)
            existing_lambdas += 1
        except Exception:
            log(f"Lambda missing: {name} ({key})")
    print(f"  Lambda functions: {existing_lambdas}/{len(config.lambda_names)} present")

    state_machine_arn = (resources.get("stepfunctions") or {}).get(
        "state_machine_arn"
    ) or config.state_machine_arn
    try:
        sfn = clients["stepfunctions"].describe_state_machine(
            stateMachineArn=state_machine_arn
        )
        print(
            f"  Step Functions: {sfn.get('status')} "
            f"({sfn.get('name')})"
        )
    except Exception as exc:
        print(f"  Step Functions: not available ({client_error_code(exc)})")

    api_id = (resources.get("apigateway") or {}).get("api_id")
    if api_id:
        try:
            api = clients["apigatewayv2"].get_api(ApiId=api_id)
            print(
                f"  HTTP API: present ({api.get('Name')}, {api.get('ApiEndpoint')})"
            )
        except Exception as exc:
            print(f"  HTTP API: not available ({client_error_code(exc)})")

    amplify_id = (resources.get("amplify") or {}).get("app_id")
    if amplify_id:
        try:
            app = clients["amplify"].get_app(appId=amplify_id)["app"]
            branch_name = (
                (resources.get("amplify") or {}).get("branch_name") or AMPLIFY_BRANCH
            )
            branch = clients["amplify"].get_branch(
                appId=amplify_id, branchName=branch_name
            )["branch"]
            jobs = clients["amplify"].list_jobs(
                appId=amplify_id, branchName=branch_name, maxResults=1
            ).get("jobSummaries") or []
            latest = jobs[0] if jobs else {}
            print(
                f"  Amplify app: present ({app.get('name')}, id={amplify_id}, "
                f"branch={branch_name}, stage={branch.get('stage')})"
            )
            if latest:
                print(
                    f"    latest job: {latest.get('jobId')} "
                    f"{latest.get('jobType')} {latest.get('status')}"
                )
        except Exception as exc:
            print(f"  Amplify app: not available ({client_error_code(exc)})")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Idempotent ReelGuide AWS deployment script (boto3)"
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

    sub.add_parser(
        "plan",
        parents=[common],
        help="Show planned resources without making AWS changes",
    )

    apply_parser = sub.add_parser(
        "apply",
        parents=[common],
        help="Create/update the stack (requires --yes)",
    )
    apply_parser.add_argument(
        "--yes",
        action="store_true",
        help="Confirm applying the changes to AWS",
    )
    apply_parser.add_argument(
        "--skip-extract-image",
        action="store_true",
        help="Fail instead of building/pushing the extract container if image tag is missing",
    )
    apply_parser.add_argument(
        "--rebuild-extract",
        action="store_true",
        help="Rebuild and push the extract container image even if the tag exists",
    )

    sub.add_parser(
        "status",
        parents=[common],
        help="Show stored deployment state and live resource status",
    )

    destroy_parser = sub.add_parser(
        "destroy",
        parents=[common],
        help="Delete stack resources (requires typed confirmation)",
    )
    destroy_parser.add_argument(
        "--confirm-stage",
        default=None,
        help="Explicit non-interactive confirmation; must equal the stage name",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "plan":
            config = make_config(args, require_account=False)
            state = load_state(config)
            config = merge_persisted_frontend_origin(config, state)
            print_plan(config, state)
            print("\nPlan only: no AWS resources will be created or changed.")
            return 0
        if args.command == "apply":
            return apply_command(args)
        if args.command == "status":
            return status_command(args)
        if args.command == "destroy":
            return destroy_command(args)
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
