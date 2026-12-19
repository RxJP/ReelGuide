"""Step Functions state machine rendering, provisioning, and cleanup."""
from __future__ import annotations

import json
import time
from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found, sha256_hex

FUNCTION_TOKENS = {
    "__TRANSCRIBE_FUNCTION_ARN__": "transcribe",
    "__PLAN_FUNCTION_ARN__": "plan",
    "__EXTRACT_FUNCTION_ARN__": "extract",
    "__GENERATE_FUNCTION_ARN__": "generate",
    "__FINALIZE_FUNCTION_ARN__": "finalize",
    "__FAIL_FUNCTION_ARN__": "fail",
}


def render_definition(config: DeployConfig) -> str:
    """Reads state-machine.asl.json and substitutes Lambda function ARNs."""
    template_path = config.asl_template
    if not template_path.exists():
        raise FileNotFoundError(f"Missing state machine template: {template_path}")
    definition = template_path.read_text(encoding="utf-8")
    for token, key in FUNCTION_TOKENS.items():
        definition = definition.replace(token, config.lambda_arn(key))
    if any(token in definition for token in FUNCTION_TOKENS):
        raise RuntimeError("Unresolved function ARN placeholder in state machine template")
    try:
        parsed = json.loads(definition)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Rendered state machine definition is not valid JSON: {exc}") from exc
    if parsed.get("StartAt") != "Transcribe":
        raise RuntimeError("State machine must start at the Transcribe stage")
    states = parsed.get("States", {})
    if "MarkFailed" not in states:
        raise RuntimeError("State machine is missing the MarkFailed catch state")
    # Canonicalize to keep update comparisons stable.
    return json.dumps(parsed, indent=2, sort_keys=True)


def logging_configuration(config: DeployConfig) -> dict[str, Any]:
    level = config.sfn_log_level
    if level == "OFF":
        return {"level": "OFF", "includeExecutionData": False}
    return {
        "level": level,
        "includeExecutionData": False,
        "destinations": [
            {
                "cloudWatchLogsLogGroup": {
                    "logGroupArn": config.log_group_arn,
                }
            }
        ],
    }


def find_state_machine(client: Any, name: str) -> dict[str, Any] | None:
    token: str | None = None
    while True:
        kwargs: dict[str, Any] = {"maxResults": 100}
        if token:
            kwargs["nextToken"] = token
        response = client.list_state_machines(**kwargs)
        for item in response.get("stateMachines", []) or []:
            if item.get("name") == name:
                return item
        token = response.get("nextToken")
        if not token:
            return None


def _needs_logging_update(
    existing: dict[str, Any] | None, desired: dict[str, Any]
) -> bool:
    if not isinstance(existing, dict):
        return True
    current_level = existing.get("level")
    if current_level != desired["level"]:
        return True
    if bool(existing.get("includeExecutionData", False)) != bool(
        desired.get("includeExecutionData", False)
    ):
        return True
    current_destinations = existing.get("destinations") or []
    desired_destinations = desired.get("destinations") or []
    current_arns = [
        (item.get("cloudWatchLogsLogGroup") or {}).get("logGroupArn")
        for item in current_destinations
    ]
    desired_arns = [
        (item.get("cloudWatchLogsLogGroup") or {}).get("logGroupArn")
        for item in desired_destinations
    ]
    return current_arns != desired_arns


def _is_log_destination_auth_error(exc: Exception) -> bool:
    response = getattr(exc, "response", None)
    if not isinstance(response, dict):
        return False
    error = response.get("Error")
    if not isinstance(error, dict):
        return False
    return (
        str(error.get("Code") or "") == "AccessDeniedException"
        and "log destination" in str(error.get("Message") or "").lower()
    )


def _wait_for_log_delivery_iam(
    fn: Any, *, label: str, log: LogFn | None, attempts: int = 10
) -> Any:
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except Exception as exc:
            if not _is_log_destination_auth_error(exc) or attempt >= attempts:
                raise
            emit(
                log,
                f"  {label}: waiting for IAM log-delivery permissions to propagate "
                f"(attempt {attempt}/{attempts})",
            )
            time.sleep(5)


def ensure_state_machine(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    definition = render_definition(config)
    logging = logging_configuration(config)
    role_arn = f"arn:aws:iam::{config.account_id}:role/{config.sfn_role_name}"
    existing = find_state_machine(client, config.state_machine_name)
    updated = False

    if existing is None:
        emit(log, f"Creating Step Functions state machine: {config.state_machine_name}")
        created = _wait_for_log_delivery_iam(
            lambda: client.create_state_machine(
                name=config.state_machine_name,
                definition=definition,
                roleArn=role_arn,
                type="STANDARD",
                loggingConfiguration=logging,
                tracingConfiguration={"enabled": False},
                tags=config.sfn_tags(),
            ),
            label="CreateStateMachine",
            log=log,
        )
        state_machine_arn = str(created["stateMachineArn"])
        updated = True
    else:
        state_machine_arn = str(existing["stateMachineArn"])
        described = client.describe_state_machine(
            stateMachineArn=state_machine_arn
        )
        try:
            current_definition = json.dumps(
                json.loads(described.get("definition", "{}")),
                indent=2,
                sort_keys=True,
            )
        except (TypeError, json.JSONDecodeError):
            current_definition = str(described.get("definition", ""))
        needs_update = (
            current_definition != definition
            or described.get("roleArn") != role_arn
            or _needs_logging_update(
                described.get("loggingConfiguration"), logging
            )
        )
        if needs_update:
            emit(log, f"Updating Step Functions state machine: {config.state_machine_name}")
            kwargs: dict[str, Any] = {
                "stateMachineArn": state_machine_arn,
                "definition": definition,
                "roleArn": role_arn,
                "loggingConfiguration": logging,
                "tracingConfiguration": {"enabled": False},
            }
            _wait_for_log_delivery_iam(
                lambda: client.update_state_machine(**kwargs),
                label="UpdateStateMachine",
                log=log,
            )
            updated = True
        else:
            emit(log, f"Step Functions state machine up to date: {config.state_machine_name}")

    return {
        "state_machine_name": config.state_machine_name,
        "state_machine_arn": state_machine_arn,
        "definition_sha256": sha256_hex(definition),
        "logging": logging,
        "updated": updated,
    }


def delete_state_machine(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    existing = find_state_machine(client, config.state_machine_name)
    if existing is None:
        emit(log, f"Step Functions state machine already gone: {config.state_machine_name}")
        return
    arn = str(existing["stateMachineArn"])
    # Stop running executions so deletion is not blocked by active work.
    try:
        executions: list[dict[str, Any]] = []
        token: str | None = None
        while True:
            kwargs: dict[str, Any] = {
                "stateMachineArn": arn,
                "statusFilter": "RUNNING",
                "maxResults": 100,
            }
            if token:
                kwargs["nextToken"] = token
            response = client.list_executions(**kwargs)
            executions.extend(response.get("executions", []) or [])
            token = response.get("nextToken")
            if not token:
                break
        for execution in executions:
            execution_arn = execution.get("executionArn")
            if not execution_arn:
                continue
            emit(log, f"Stopping running execution: {execution_arn}")
            try:
                client.stop_execution(
                    executionArn=execution_arn,
                    error="ReelGuideDestroy",
                    cause="State machine deleted by infra/deploy.py destroy",
                )
            except Exception as exc:  # pragma: no cover - best effort
                if not is_not_found(exc, {"ExecutionDoesNotExist"}):
                    emit(log, f"  (could not stop {execution_arn}: {exc})")
    except Exception as exc:  # pragma: no cover - best effort
        emit(log, f"  (could not list executions: {exc})")

    emit(log, f"Deleting Step Functions state machine: {config.state_machine_name}")
    last_error: Exception | None = None
    for _ in range(6):
        try:
            client.delete_state_machine(stateMachineArn=arn)
            emit(log, f"Deleted Step Functions state machine: {config.state_machine_name}")
            return
        except Exception as exc:
            if is_not_found(exc, {"StateMachineDoesNotExist"}):
                return
            last_error = exc
            time.sleep(2)
    raise RuntimeError(f"Could not delete state machine {config.state_machine_name}: {last_error}")
