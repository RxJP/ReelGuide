"""AWS Amplify Hosting app/branch provisioning, release jobs, and cleanup."""
from __future__ import annotations

import json
import time
from typing import Any

from config import (
    AMPLIFY_FRAMEWORK,
    DeployConfig,
    utc_now_iso,
)

from .common import LogFn, emit, is_not_found, paginate

PLATFORM = "WEB_COMPUTE"
STAGE = "PRODUCTION"
SERVICE_ROLE_POLICY_ARN = "arn:aws:iam::aws:policy/AdministratorAccess-Amplify"
NOT_FOUND_CODES = {"NotFoundException", "ResourceNotFoundException", "NotFound"}
TERMINAL_SUCCESS = {"SUCCEED"}
TERMINAL_FAILURE = {"FAILED", "CANCELLED", "CANCELLING"}


def _normalize_repo(url: str) -> str:
    return url.strip().rstrip("/").removesuffix(".git")


def service_role_trust_policy(config: DeployConfig) -> str:
    """Trust policy allowing Amplify Hosting to assume the app service role."""
    return json.dumps(
        {
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Sid": "AllowAmplifyHostingAssumeRole",
                    "Effect": "Allow",
                    "Principal": {"Service": "amplify.amazonaws.com"},
                    "Action": "sts:AssumeRole",
                }
            ],
        },
        separators=(",", ":"),
    )


def ensure_service_role(
    iam_client: Any,
    config: DeployConfig,
    *,
    log: LogFn | None = None,
) -> dict[str, Any]:
    """Ensures the IAM service role Amplify assumes for builds and SSR."""
    role_name = config.amplify_role_name
    trust_policy = service_role_trust_policy(config)
    created_now = False
    try:
        role = iam_client.get_role(RoleName=role_name)["Role"]
        emit(log, f"IAM role exists: {role_name}")
        iam_client.update_assume_role_policy(
            RoleName=role_name, PolicyDocument=trust_policy
        )
    except Exception as exc:
        if not is_not_found(exc, {"NoSuchEntity"}):
            raise
        emit(log, f"Creating Amplify Hosting IAM role: {role_name}")
        role = iam_client.create_role(
            RoleName=role_name,
            AssumeRolePolicyDocument=trust_policy,
            Description="ReelGuide Amplify Hosting service role",
            Tags=config.tags(),
        )["Role"]
        created_now = True
    iam_client.attach_role_policy(
        RoleName=role_name, PolicyArn=SERVICE_ROLE_POLICY_ARN
    )
    return {
        "role_name": role_name,
        "role_arn": str(role["Arn"]),
        "managed_policy_arn": SERVICE_ROLE_POLICY_ARN,
        "created": created_now,
    }


def delete_service_role(
    iam_client: Any,
    config: DeployConfig,
    *,
    log: LogFn | None = None,
) -> bool:
    role_name = config.amplify_role_name
    try:
        iam_client.get_role(RoleName=role_name)
    except Exception as exc:
        if is_not_found(exc, {"NoSuchEntity"}):
            emit(log, f"IAM role already gone: {role_name}")
            return False
        raise
    try:
        iam_client.detach_role_policy(
            RoleName=role_name, PolicyArn=SERVICE_ROLE_POLICY_ARN
        )
    except Exception as exc:
        if not is_not_found(exc, {"NoSuchEntity", "PolicyNotAttachedException"}):
            raise
    last_error: Exception | None = None
    for attempt in range(12):
        try:
            iam_client.delete_role(RoleName=role_name)
            emit(log, f"Deleted IAM role: {role_name}")
            return True
        except Exception as exc:
            if is_not_found(exc, {"NoSuchEntity"}):
                return False
            last_error = exc
            time.sleep(2 + attempt)
    raise RuntimeError(f"Could not delete IAM role {role_name}: {last_error}")


def find_app(client: Any, name: str) -> dict[str, Any] | None:
    for app in paginate(
        client.list_apps,
        "apps",
        token_param="nextToken",
        token_field="nextToken",
        maxResults=100,
    ):
        if app.get("name") == name:
            return app
    return None


def get_app_or_none(client: Any, app_id: str) -> dict[str, Any] | None:
    try:
        return client.get_app(appId=app_id).get("app")
    except Exception as exc:
        if is_not_found(exc, NOT_FOUND_CODES):
            return None
        raise


def get_branch_or_none(
    client: Any, app_id: str, branch_name: str
) -> dict[str, Any] | None:
    try:
        return client.get_branch(
            appId=app_id, branchName=branch_name
        ).get("branch")
    except Exception as exc:
        if is_not_found(exc, NOT_FOUND_CODES):
            return None
        raise


def _merged_env(current: dict[str, Any] | None, desired: dict[str, str]) -> dict[str, str]:
    merged = {str(key): str(value) for key, value in (current or {}).items()}
    merged.update(desired)
    return merged


def _env_needs_update(current: dict[str, Any] | None, desired: dict[str, str]) -> bool:
    current = current or {}
    return any(str(current.get(key)) != value for key, value in desired.items())


def ensure_app(
    client: Any,
    config: DeployConfig,
    *,
    app_name: str,
    repository: str,
    environment_variables: dict[str, str],
    access_token: str | None = None,
    existing_app_id: str | None = None,
    iam_service_role_arn: str | None = None,
    log: LogFn | None = None,
) -> dict[str, Any]:
    app: dict[str, Any] | None = None
    if existing_app_id:
        app = get_app_or_none(client, existing_app_id)
    if app is None:
        app = find_app(client, app_name)

    if app is None:
        if not access_token:
            raise RuntimeError(
                f"Amplify app {app_name!r} does not exist and no GitHub token was "
                "provided. Export a GitHub PAT as AMPLIFY_GITHUB_TOKEN to create it."
            )
        emit(log, f"Creating Amplify app: {app_name} ({PLATFORM})")
        create_kwargs: dict[str, Any] = {
            "name": app_name,
            "repository": repository,
            "platform": PLATFORM,
            "accessToken": access_token,
            "environmentVariables": environment_variables,
            "enableBranchAutoBuild": True,
            "tags": config.tag_dict(),
        }
        if iam_service_role_arn:
            create_kwargs["iamServiceRoleArn"] = iam_service_role_arn
        created = client.create_app(**create_kwargs)
        return created["app"]

    app_id = str(app["appId"])
    existing_repo = str(app.get("repository") or "")
    if existing_repo and _normalize_repo(existing_repo) != _normalize_repo(repository):
        raise RuntimeError(
            f"Amplify app {app_name!r} ({app_id}) is connected to "
            f"{existing_repo!r}, expected {repository!r}."
        )

    current_env = app.get("environmentVariables") or {}
    updates: dict[str, Any] = {}
    if app.get("platform") != PLATFORM:
        updates["platform"] = PLATFORM
    if app.get("enableBranchAutoBuild") is not True:
        updates["enableBranchAutoBuild"] = True
    if (
        iam_service_role_arn
        and app.get("iamServiceRoleArn") != iam_service_role_arn
    ):
        updates["iamServiceRoleArn"] = iam_service_role_arn
    if _env_needs_update(current_env, environment_variables):
        updates["environmentVariables"] = _merged_env(
            current_env, environment_variables
        )

    if updates:
        emit(log, f"Updating Amplify app settings: {app_name} ({app_id})")
        updated = client.update_app(appId=app_id, **updates)
        return updated["app"]

    emit(log, f"Amplify app exists: {app_name} ({app_id})")
    return app


def ensure_branch(
    client: Any,
    config: DeployConfig,
    *,
    app_id: str,
    branch_name: str,
    environment_variables: dict[str, str],
    log: LogFn | None = None,
) -> dict[str, Any]:
    branch = get_branch_or_none(client, app_id, branch_name)
    if branch is None:
        emit(
            log,
            f"Creating Amplify branch: {branch_name} "
            f"({STAGE}, {AMPLIFY_FRAMEWORK})",
        )
        created = client.create_branch(
            appId=app_id,
            branchName=branch_name,
            stage=STAGE,
            framework=AMPLIFY_FRAMEWORK,
            enableAutoBuild=True,
            environmentVariables=environment_variables,
            tags=config.tag_dict(),
        )
        return created["branch"]

    current_env = branch.get("environmentVariables") or {}
    updates: dict[str, Any] = {}
    if branch.get("stage") != STAGE:
        updates["stage"] = STAGE
    if branch.get("framework") != AMPLIFY_FRAMEWORK:
        updates["framework"] = AMPLIFY_FRAMEWORK
    if branch.get("enableAutoBuild") is not True:
        updates["enableAutoBuild"] = True
    if _env_needs_update(current_env, environment_variables):
        updates["environmentVariables"] = _merged_env(
            current_env, environment_variables
        )

    if updates:
        emit(log, f"Updating Amplify branch settings: {branch_name}")
        updated = client.update_branch(
            appId=app_id, branchName=branch_name, **updates
        )
        return updated["branch"]

    emit(log, f"Amplify branch exists: {branch_name}")
    return branch


def start_release_job(
    client: Any,
    app_id: str,
    branch_name: str,
    *,
    job_reason: str = "Deployment triggered by infra/deploy_frontend.py",
    log: LogFn | None = None,
) -> dict[str, Any]:
    emit(log, f"Starting Amplify RELEASE job on branch {branch_name}")
    response = client.start_job(
        appId=app_id,
        branchName=branch_name,
        jobType="RELEASE",
        jobReason=job_reason,
    )
    return response["jobSummary"]


def find_active_job(
    client: Any,
    app_id: str,
    branch_name: str,
) -> dict[str, Any] | None:
    """Returns the newest pending/running job for a branch, if any."""
    jobs = (
        client.list_jobs(
            appId=app_id,
            branchName=branch_name,
            maxResults=10,
        ).get("jobSummaries")
        or []
    )
    for job in jobs:
        if job.get("status") in ("PENDING", "RUNNING"):
            return job
    return None


def job_summary(job: dict[str, Any]) -> dict[str, Any]:
    """Returns the JobSummary whether passed a Job or a JobSummary."""
    summary = job.get("summary")
    return summary if isinstance(summary, dict) else job


def _emit_job_failure(job: dict[str, Any], log: LogFn | None) -> None:
    for step in job.get("steps") or []:
        details = [
            f"step={step.get('stepName')}",
            f"status={step.get('status')}",
        ]
        if step.get("statusReason"):
            details.append(f"reason={step.get('statusReason')}")
        if step.get("logUrl"):
            details.append(f"logUrl={step.get('logUrl')}")
        emit(log, "  " + ", ".join(details))


def wait_for_job(
    client: Any,
    app_id: str,
    branch_name: str,
    job_id: str,
    *,
    timeout_seconds: float = 1800.0,
    poll_seconds: float = 10.0,
    log: LogFn | None = None,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_seconds
    last_status: str | None = None
    while True:
        job = client.get_job(
            appId=app_id, branchName=branch_name, jobId=job_id
        )["job"]
        status = str(job_summary(job).get("status") or "UNKNOWN")
        if status != last_status:
            emit(log, f"Amplify job {job_id} status: {status}")
            last_status = status
        if status in TERMINAL_SUCCESS:
            return job
        if status in TERMINAL_FAILURE:
            _emit_job_failure(job, log)
            raise RuntimeError(
                f"Amplify job {job_id} finished with status {status}. "
                "Inspect the job steps/logUrl above in the Amplify console."
            )
        if time.monotonic() >= deadline:
            _emit_job_failure(job, log)
            raise TimeoutError(
                f"Timed out after {int(timeout_seconds)}s waiting for Amplify "
                f"job {job_id} (last status {status})."
            )
        time.sleep(poll_seconds)


def job_state_fields(job: dict[str, Any]) -> dict[str, str]:
    summary = job_summary(job)
    fields: dict[str, str] = {}
    if summary.get("jobId"):
        fields["last_job_id"] = str(summary["jobId"])
    if summary.get("status"):
        fields["last_job_status"] = str(summary["status"])
    fields["last_job_type"] = str(summary.get("jobType") or "RELEASE")
    fields["last_job_updated_at"] = utc_now_iso()
    return fields


def delete_app(
    client: Any,
    config: DeployConfig,
    *,
    app_id: str | None = None,
    log: LogFn | None = None,
) -> bool:
    app: dict[str, Any] | None = None
    if app_id:
        app = get_app_or_none(client, app_id)
    if app is None:
        app = find_app(client, config.amplify_app_name)
    if app is None:
        emit(log, f"Amplify app already gone: {config.amplify_app_name}")
        return False
    target_id = str(app["appId"])
    try:
        client.delete_app(appId=target_id)
    except Exception as exc:
        if is_not_found(exc, NOT_FOUND_CODES):
            emit(log, f"Amplify app already gone: {target_id}")
            return False
        raise
    emit(log, f"Deleted Amplify app: {config.amplify_app_name} ({target_id})")
    return True
