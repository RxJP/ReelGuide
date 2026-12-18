"""IAM roles and least-privilege inline policies for the ReelGuide stack."""
from __future__ import annotations

import json
import time
from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found


def _policy(document: dict[str, Any]) -> str:
    return json.dumps(document, separators=(",", ":"))


def _lambda_trust_policy() -> str:
    return _policy(
        {
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Effect": "Allow",
                    "Principal": {"Service": "lambda.amazonaws.com"},
                    "Action": "sts:AssumeRole",
                }
            ],
        }
    )


def _sfn_trust_policy() -> str:
    return _policy(
        {
            "Version": "2012-10-17",
            "Statement": [
                {
                    "Effect": "Allow",
                    "Principal": {"Service": "states.amazonaws.com"},
                    "Action": "sts:AssumeRole",
                }
            ],
        }
    )


def _logs_statement(log_group_arns: list[str]) -> dict[str, Any]:
    return {
        "Effect": "Allow",
        "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
        "Resource": log_group_arns,
    }


def _lambda_log_group_arn(config: DeployConfig, key: str) -> str:
    return (
        f"arn:aws:logs:{config.region}:{config.account_id}"
        f":log-group:{config.lambda_log_group(key)}:*"
    )


def api_policy_document(config: DeployConfig) -> dict[str, Any]:
    return {
        "Version": "2012-10-17",
        "Statement": [
            _logs_statement([_lambda_log_group_arn(config, "api")]),
            {
                "Effect": "Allow",
                "Action": [
                    "dynamodb:GetItem",
                    "dynamodb:PutItem",
                    "dynamodb:UpdateItem",
                    "dynamodb:DeleteItem",
                    "dynamodb:Scan",
                    "dynamodb:Query",
                ],
                "Resource": [
                    config.table_arn,
                    f"{config.table_arn}/index/*",
                ],
            },
            {
                "Effect": "Allow",
                "Action": ["s3:ListBucket"],
                "Resource": [config.raw_bucket_arn, config.assets_bucket_arn],
            },
            {
                "Effect": "Allow",
                "Action": [
                    "s3:GetObject",
                    "s3:PutObject",
                    "s3:DeleteObject",
                ],
                "Resource": f"{config.raw_bucket_arn}/*",
            },
            {
                "Effect": "Allow",
                "Action": ["s3:DeleteObject"],
                "Resource": f"{config.assets_bucket_arn}/*",
            },
            {
                "Effect": "Allow",
                "Action": ["states:StartExecution"],
                "Resource": config.state_machine_arn,
            },
        ],
    }


def pipeline_policy_document(config: DeployConfig) -> dict[str, Any]:
    stage_keys = [key for key in config.lambda_names if key != "api"]
    return {
        "Version": "2012-10-17",
        "Statement": [
            _logs_statement(
                [_lambda_log_group_arn(config, key) for key in stage_keys]
            ),
            {
                "Effect": "Allow",
                "Action": [
                    "dynamodb:GetItem",
                    "dynamodb:PutItem",
                    "dynamodb:UpdateItem",
                    "dynamodb:Query",
                    "dynamodb:Scan",
                ],
                "Resource": [
                    config.table_arn,
                    f"{config.table_arn}/index/*",
                ],
            },
            {
                "Effect": "Allow",
                "Action": ["s3:ListBucket"],
                "Resource": [
                    config.raw_bucket_arn,
                    config.assets_bucket_arn,
                ],
            },
            {
                "Effect": "Allow",
                "Action": ["s3:GetObject"],
                "Resource": f"{config.raw_bucket_arn}/*",
            },
            {
                "Effect": "Allow",
                "Action": [
                    "s3:GetObject",
                    "s3:PutObject",
                    "s3:DeleteObject",
                ],
                "Resource": f"{config.assets_bucket_arn}/*",
            },
            {
                "Effect": "Allow",
                "Action": [
                    "bedrock:InvokeModel",
                    "bedrock:InvokeModelWithResponseStream",
                ],
                "Resource": [
                    f"arn:aws:bedrock:*::foundation-model/*",
                    (
                        f"arn:aws:bedrock:*:{config.account_id}"
                        ":inference-profile/*"
                    ),
                ],
            },
            {
                "Effect": "Allow",
                "Action": [
                    "transcribe:StartTranscriptionJob",
                    "transcribe:GetTranscriptionJob",
                ],
                "Resource": "*",
            },
        ],
    }


def sfn_policy_document(config: DeployConfig) -> dict[str, Any]:
    stage_arns = [
        config.lambda_arn(key)
        for key in config.lambda_names
        if key != "api"
    ]
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Effect": "Allow",
                "Action": ["lambda:InvokeFunction"],
                "Resource": stage_arns,
            },
            {
                "Effect": "Allow",
                "Action": [
                    "logs:CreateLogDelivery",
                    "logs:GetResourcePolicy",
                    "logs:PutResourcePolicy",
                    "logs:UpdateResourcePolicy",
                    "logs:DeleteResourcePolicy",
                    "logs:DescribeResourcePolicies",
                    "logs:DescribeLogGroups",
                ],
                "Resource": "*",
            },
            _logs_statement([config.log_group_arn]),
        ],
    }


def _ensure_role(
    iam_client: Any,
    config: DeployConfig,
    *,
    role_name: str,
    description: str,
    trust_policy: str,
    policy_name: str,
    policy_document: dict[str, Any],
    log: LogFn | None,
) -> tuple[str, bool]:
    created_now = False
    try:
        existing = iam_client.get_role(RoleName=role_name)
        role = existing["Role"]
        emit(log, f"IAM role exists: {role_name}")
        if role.get("AssumeRolePolicyDocument") is not None:
            # Keep the trust policy aligned with what this stack expects.
            try:
                iam_client.update_assume_role_policy(
                    RoleName=role_name, PolicyDocument=trust_policy
                )
            except Exception as exc:  # pragma: no cover - non-fatal refresh
                emit(log, f"  (could not refresh trust policy: {exc})")
    except Exception as exc:
        if not is_not_found(exc, {"NoSuchEntity"}):
            raise
        emit(log, f"Creating IAM role: {role_name}")
        created = iam_client.create_role(
            RoleName=role_name,
            AssumeRolePolicyDocument=trust_policy,
            Description=description,
            Tags=config.tags(),
        )
        role = created["Role"]
        created_now = True

    iam_client.put_role_policy(
        RoleName=role_name,
        PolicyName=policy_name,
        PolicyDocument=_policy(policy_document),
    )
    return str(role["Arn"]), created_now


def ensure_iam(
    iam_client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    api_role_arn, api_created = _ensure_role(
        iam_client,
        config,
        role_name=config.api_role_name,
        description="ReelGuide API Lambda execution role",
        trust_policy=_lambda_trust_policy(),
        policy_name=f"{config.prefix}-api-policy",
        policy_document=api_policy_document(config),
        log=log,
    )
    pipeline_role_arn, pipeline_created = _ensure_role(
        iam_client,
        config,
        role_name=config.pipeline_role_name,
        description="ReelGuide pipeline stage Lambda execution role",
        trust_policy=_lambda_trust_policy(),
        policy_name=f"{config.prefix}-pipeline-policy",
        policy_document=pipeline_policy_document(config),
        log=log,
    )
    sfn_role_arn, sfn_created = _ensure_role(
        iam_client,
        config,
        role_name=config.sfn_role_name,
        description="ReelGuide Step Functions execution role",
        trust_policy=_sfn_trust_policy(),
        policy_name=f"{config.prefix}-sfn-policy",
        policy_document=sfn_policy_document(config),
        log=log,
    )
    return {
        "api_role_name": config.api_role_name,
        "api_role_arn": api_role_arn,
        "pipeline_role_name": config.pipeline_role_name,
        "pipeline_role_arn": pipeline_role_arn,
        "sfn_role_name": config.sfn_role_name,
        "sfn_role_arn": sfn_role_arn,
        "created_roles": [
            name
            for name, created in (
                (config.api_role_name, api_created),
                (config.pipeline_role_name, pipeline_created),
                (config.sfn_role_name, sfn_created),
            )
            if created
        ],
    }


def _delete_role(
    iam_client: Any, role_name: str, policy_name: str, log: LogFn | None
) -> None:
    try:
        iam_client.get_role(RoleName=role_name)
    except Exception as exc:
        if is_not_found(exc, {"NoSuchEntity"}):
            emit(log, f"IAM role already gone: {role_name}")
            return
        raise
    try:
        iam_client.delete_role_policy(
            RoleName=role_name, PolicyName=policy_name
        )
    except Exception as exc:
        if not is_not_found(exc, {"NoSuchEntity"}):
            emit(log, f"  (could not delete inline policy {policy_name}: {exc})")
    last_error: Exception | None = None
    for attempt in range(12):
        try:
            iam_client.delete_role(RoleName=role_name)
            emit(log, f"Deleted IAM role: {role_name}")
            return
        except Exception as exc:
            if is_not_found(exc, {"NoSuchEntity"}):
                return
            last_error = exc
            time.sleep(2 + attempt)
    raise RuntimeError(f"Could not delete IAM role {role_name}: {last_error}")


def delete_iam(
    iam_client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    _delete_role(
        iam_client,
        config.sfn_role_name,
        f"{config.prefix}-sfn-policy",
        log,
    )
    _delete_role(
        iam_client,
        config.pipeline_role_name,
        f"{config.prefix}-pipeline-policy",
        log,
    )
    _delete_role(
        iam_client,
        config.api_role_name,
        f"{config.prefix}-api-policy",
        log,
    )
