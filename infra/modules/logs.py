"""CloudWatch Logs groups for Lambda functions and Step Functions."""
from __future__ import annotations

from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found


def _find_existing_log_group(
    logs_client: Any, name: str
) -> dict[str, Any] | None:
    response = logs_client.describe_log_groups(logGroupNamePrefix=name)
    for group in response.get("logGroups", []) or []:
        if group.get("logGroupName") == name:
            return group
    return None


def ensure_log_groups(
    logs_client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    names = config.log_group_names()
    result: dict[str, str] = {}
    for key, name in names.items():
        existing = _find_existing_log_group(logs_client, name)
        if existing is None:
            emit(log, f"Creating CloudWatch log group: {name}")
            try:
                logs_client.create_log_group(logGroupName=name)
            except Exception as exc:
                if not is_not_found(exc, {"ResourceAlreadyExistsException"}):
                    raise
            existing = _find_existing_log_group(logs_client, name)
        else:
            emit(log, f"CloudWatch log group exists: {name}")
        try:
            logs_client.put_retention_policy(
                logGroupName=name,
                retentionInDays=config.log_retention_days,
            )
        except Exception as exc:  # pragma: no cover - retention is best effort
            emit(log, f"  (could not set retention on {name}: {exc})")
        arn = (
            existing.get("arn")
            if existing and existing.get("arn")
            else (
                f"arn:aws:logs:{config.region}:{config.account_id}"
                f":log-group:{name}"
            )
        )
        result[key] = str(arn)
    result["state_machine_destination_arn"] = config.log_group_arn
    return {"groups": result, "retention_days": config.log_retention_days}


def delete_log_groups(
    logs_client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    for name in config.log_group_names().values():
        try:
            logs_client.delete_log_group(logGroupName=name)
            emit(log, f"Deleted CloudWatch log group: {name}")
        except Exception as exc:
            if is_not_found(exc, {"ResourceNotFoundException"}):
                continue
            raise
