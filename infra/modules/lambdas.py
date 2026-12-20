"""Lambda function provisioning, configuration updates, and cleanup."""
from __future__ import annotations

import time
from typing import Any

from config import DeployConfig, LAMBDA_KEYS

from .common import LogFn, emit, is_not_found

LAMBDA_RUNTIME = "nodejs20.x"
ZIP_FUNCTION_SPECS: dict[str, dict[str, Any]] = {
    "api": {"memory": 512, "timeout": 30},
    "transcribe": {"memory": 512, "timeout": 900},
    "plan": {"memory": 512, "timeout": 300},
    "generate": {"memory": 1024, "timeout": 300},
    "finalize": {"memory": 256, "timeout": 60},
    "fail": {"memory": 256, "timeout": 60},
}
IMAGE_FUNCTION_SPEC: dict[str, Any] = {
    "memory": 2048,
    "timeout": 900,
    "ephemeral": 2048,
}


def api_lambda_env(
    config: DeployConfig,
    *,
    cognito: dict[str, Any],
    assets_base_url: str,
    state_machine_arn: str,
) -> dict[str, str]:
    return {
        "AUTH_MODE": "cognito",
        "COGNITO_USER_POOL_ID": str(cognito["user_pool_id"]),
        "COGNITO_CLIENT_ID": str(cognito["client_id"]),
        "GUIDES_TABLE": config.guides_table,
        "RAW_BUCKET": config.raw_bucket,
        "ASSETS_BUCKET": config.assets_bucket,
        "ASSETS_BASE_URL": assets_base_url,
        "STATE_MACHINE_ARN": state_machine_arn,
        "CORS_ORIGINS": ",".join(config.frontend_origins),
        "UPLOAD_URL_TTL_SECONDS": str(config.upload_url_ttl_seconds),
        "BEDROCK_PLAN_MODEL_ID": config.bedrock_plan_model_id,
        "BEDROCK_VISION_MODEL_ID": config.bedrock_vision_model_id,
        "BEDROCK_MAX_TOKENS": str(config.bedrock_max_tokens),
        "PLAN_MAX_MOMENTS": str(config.plan_max_moments),
        "MAX_EXTRACT_FRAMES": str(config.max_extract_frames),
    }


def stage_lambda_env(config: DeployConfig, *, assets_base_url: str) -> dict[str, str]:
    return {
        # Stage functions never resolve API auth; keep Cognito validation off.
        "AUTH_MODE": "local",
        "GUIDES_TABLE": config.guides_table,
        "RAW_BUCKET": config.raw_bucket,
        "ASSETS_BUCKET": config.assets_bucket,
        "ASSETS_BASE_URL": assets_base_url,
        "TRANSCRIBE_PROVIDER": config.transcribe_provider,
        "TRANSCRIBE_POLL_INTERVAL_MS": str(
            config.transcribe_poll_interval_ms
        ),
        "TRANSCRIBE_MAX_POLLS": str(config.transcribe_max_polls),
        "BEDROCK_PLAN_MODEL_ID": config.bedrock_plan_model_id,
        "BEDROCK_VISION_MODEL_ID": config.bedrock_vision_model_id,
        "BEDROCK_MAX_TOKENS": str(config.bedrock_max_tokens),
        "PLAN_MAX_MOMENTS": str(config.plan_max_moments),
        "MAX_EXTRACT_FRAMES": str(config.max_extract_frames),
        "UPLOAD_URL_TTL_SECONDS": str(config.upload_url_ttl_seconds),
    }


def _get_function(lambda_client: Any, name: str) -> dict[str, Any] | None:
    try:
        return lambda_client.get_function(FunctionName=name)
    except Exception as exc:
        if is_not_found(exc, {"ResourceNotFoundException"}):
            return None
        raise


def _wait_ready(
    lambda_client: Any,
    name: str,
    *,
    expect_sha: str | None = None,
    timeout: float = 300.0,
    log: LogFn | None = None,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    last_state = None
    while True:
        response = _get_function(lambda_client, name)
        if response:
            cfg = response.get("Configuration", {})
            state = cfg.get("State")
            last_update = cfg.get("LastUpdateStatus")
            last_state = (state, last_update)
            if state == "Failed" or last_update == "Failed":
                reason = (
                    cfg.get("StateReason")
                    or cfg.get("LastUpdateStatusReason")
                    or "unknown reason"
                )
                raise RuntimeError(f"Lambda {name} failed: {reason}")
            sha_ok = expect_sha is None or cfg.get("CodeSha256") == expect_sha
            if state == "Active" and last_update in (None, "Successful") and sha_ok:
                return response
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Timed out waiting for Lambda {name} to become ready (last state: {last_state})"
            )
        time.sleep(2)


def _env_map(existing_cfg: dict[str, Any]) -> dict[str, str]:
    env = existing_cfg.get("Environment") or {}
    variables = env.get("Variables") if isinstance(env, dict) else None
    return dict(variables) if isinstance(variables, dict) else {}


def _image_config_command(existing_cfg: dict[str, Any]) -> list[str] | None:
    response = existing_cfg.get("ImageConfigResponse") or {}
    if not isinstance(response, dict):
        return None
    image_config = response.get("ImageConfig") or {}
    if not isinstance(image_config, dict):
        return None
    command = image_config.get("Command")
    return list(command) if isinstance(command, list) else None


def _ensure_zip_function(
    lambda_client: Any,
    config: DeployConfig,
    key: str,
    *,
    role_arn: str,
    artifact: dict[str, Any],
    env: dict[str, str],
    log: LogFn | None,
) -> dict[str, Any]:
    name = config.lambda_names[key]
    spec = ZIP_FUNCTION_SPECS[key]
    zip_bytes: bytes = artifact["zip_bytes"]
    sha_b64: str = artifact["sha256_b64"]
    existing = _get_function(lambda_client, name)
    updated = False

    if existing is None:
        emit(log, f"Creating Lambda function: {name}")
        lambda_client.create_function(
            FunctionName=name,
            Runtime=LAMBDA_RUNTIME,
            Role=role_arn,
            Handler="index.handler",
            Code={"ZipFile": zip_bytes},
            Description=f"ReelGuide {config.stage} {key} handler",
            Timeout=spec["timeout"],
            MemorySize=spec["memory"],
            Publish=False,
            Environment={"Variables": env},
            Architectures=["x86_64"],
            Tags=config.tag_dict(),
        )
        _wait_ready(lambda_client, name, expect_sha=sha_b64, log=log)
        updated = True
    else:
        cfg = existing.get("Configuration", {})
        wants_config_update = (
            cfg.get("Role") != role_arn
            or cfg.get("Handler") != "index.handler"
            or cfg.get("Runtime") != LAMBDA_RUNTIME
            or cfg.get("Timeout") != spec["timeout"]
            or cfg.get("MemorySize") != spec["memory"]
            or _env_map(cfg) != env
        )
        if wants_config_update:
            emit(log, f"Updating Lambda configuration: {name}")
            lambda_client.update_function_configuration(
                FunctionName=name,
                Role=role_arn,
                Runtime=LAMBDA_RUNTIME,
                Handler="index.handler",
                Timeout=spec["timeout"],
                MemorySize=spec["memory"],
                Environment={"Variables": env},
            )
            _wait_ready(lambda_client, name, log=log)
            updated = True

        if cfg.get("CodeSha256") != sha_b64:
            emit(log, f"Updating Lambda code: {name}")
            lambda_client.update_function_code(
                FunctionName=name,
                ZipFile=zip_bytes,
                Publish=False,
            )
            _wait_ready(lambda_client, name, expect_sha=sha_b64, log=log)
            updated = True
        elif not wants_config_update:
            emit(log, f"Lambda function up to date: {name}")

    fresh = _get_function(lambda_client, name)
    if fresh is None:
        raise RuntimeError(f"Lambda {name} disappeared immediately after create/update")
    cfg = fresh.get("Configuration", {})
    return {
        "function_name": name,
        "function_arn": cfg.get("FunctionArn", config.lambda_arn(key)),
        "role_arn": role_arn,
        "package_type": "Zip",
        "runtime": LAMBDA_RUNTIME,
        "handler": "index.handler",
        "code_sha256": cfg.get("CodeSha256"),
        "updated": updated,
    }


def _ensure_image_function(
    lambda_client: Any,
    config: DeployConfig,
    key: str,
    *,
    role_arn: str,
    image_uri: str,
    env: dict[str, str],
    previous_image_uri: str | None,
    log: LogFn | None,
) -> dict[str, Any]:
    name = config.lambda_names[key]
    spec = IMAGE_FUNCTION_SPEC
    existing = _get_function(lambda_client, name)
    updated = False
    image_config = {"Command": ["index.handler"]}

    if existing is None:
        emit(log, f"Creating Lambda container function: {name}")
        lambda_client.create_function(
            FunctionName=name,
            Role=role_arn,
            Code={"ImageUri": image_uri},
            PackageType="Image",
            Description=f"ReelGuide {config.stage} extract-frames container handler",
            Timeout=spec["timeout"],
            MemorySize=spec["memory"],
            EphemeralStorage={"Size": spec["ephemeral"]},
            ImageConfig=image_config,
            Publish=False,
            Environment={"Variables": env},
            Tags=config.tag_dict(),
        )
        _wait_ready(lambda_client, name, log=log)
        updated = True
    else:
        cfg = existing.get("Configuration", {})
        wants_config_update = (
            cfg.get("Role") != role_arn
            or cfg.get("Timeout") != spec["timeout"]
            or cfg.get("MemorySize") != spec["memory"]
            or (cfg.get("EphemeralStorage") or {}).get("Size")
            != spec["ephemeral"]
            or _env_map(cfg) != env
            or _image_config_command(cfg) != ["index.handler"]
        )
        if wants_config_update:
            emit(log, f"Updating Lambda container configuration: {name}")
            lambda_client.update_function_configuration(
                FunctionName=name,
                Role=role_arn,
                Timeout=spec["timeout"],
                MemorySize=spec["memory"],
                EphemeralStorage={"Size": spec["ephemeral"]},
                Environment={"Variables": env},
                ImageConfig=image_config,
            )
            _wait_ready(lambda_client, name, log=log)
            updated = True

        current_uri = str((existing.get("Code") or {}).get("ImageUri", ""))
        tag = image_uri.rsplit(":", 1)[-1]
        same_image = (
            previous_image_uri == image_uri
            or current_uri == image_uri
            or tag in current_uri
        )
        if previous_image_uri != image_uri and not same_image:
            emit(log, f"Updating Lambda container image: {name}")
            lambda_client.update_function_code(
                FunctionName=name,
                ImageUri=image_uri,
                Publish=False,
            )
            _wait_ready(lambda_client, name, log=log)
            updated = True
        elif not wants_config_update and updated is False:
            emit(log, f"Lambda container function up to date: {name}")

    fresh = _get_function(lambda_client, name)
    if fresh is None:
        raise RuntimeError(f"Lambda {name} disappeared immediately after create/update")
    cfg = fresh.get("Configuration", {})
    return {
        "function_name": name,
        "function_arn": cfg.get("FunctionArn", config.lambda_arn(key)),
        "role_arn": role_arn,
        "package_type": "Image",
        "image_uri": image_uri,
        "code_sha256": cfg.get("CodeSha256"),
        "updated": updated,
    }


def ensure_lambdas(
    lambda_client: Any,
    config: DeployConfig,
    artifacts: dict[str, dict[str, Any]],
    *,
    api_role_arn: str,
    pipeline_role_arn: str,
    cognito: dict[str, Any],
    assets_base_url: str,
    state_machine_arn: str,
    extract_image_uri: str,
    previous_lambdas: dict[str, Any] | None = None,
    log: LogFn | None = None,
) -> dict[str, Any]:
    previous_lambdas = previous_lambdas or {}
    api_env = api_lambda_env(
        config,
        cognito=cognito,
        assets_base_url=assets_base_url,
        state_machine_arn=state_machine_arn,
    )
    stage_env = stage_lambda_env(config, assets_base_url=assets_base_url)
    functions: dict[str, Any] = {}

    for key in LAMBDA_KEYS:
        if key == "extract":
            continue
        functions[key] = _ensure_zip_function(
            lambda_client,
            config,
            key,
            role_arn=api_role_arn if key == "api" else pipeline_role_arn,
            artifact=artifacts[key],
            env=api_env if key == "api" else stage_env,
            log=log,
        )

    previous_extract_uri = (
        previous_lambdas.get("extract", {}).get("image_uri")
        if isinstance(previous_lambdas.get("extract"), dict)
        else None
    )
    functions["extract"] = _ensure_image_function(
        lambda_client,
        config,
        "extract",
        role_arn=pipeline_role_arn,
        image_uri=extract_image_uri,
        env=stage_env,
        previous_image_uri=previous_extract_uri,
        log=log,
    )
    functions["extract"]["image_uri"] = extract_image_uri
    return {"functions": functions}


def delete_lambdas(
    lambda_client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    for key in LAMBDA_KEYS:
        name = config.lambda_names[key]
        existing = _get_function(lambda_client, name)
        if existing is None:
            emit(log, f"Lambda already gone: {name}")
            continue
        emit(log, f"Deleting Lambda function: {name}")
        try:
            lambda_client.delete_function(FunctionName=name)
        except Exception as exc:
            if not is_not_found(exc, {"ResourceNotFoundException"}):
                raise
            continue
        # Wait for deletion so IAM role deletion does not hit a dependency conflict.
        for _ in range(30):
            if _get_function(lambda_client, name) is None:
                break
            time.sleep(1)
