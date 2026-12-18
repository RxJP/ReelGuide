"""API Gateway HTTP API provisioning and cleanup."""
from __future__ import annotations

from typing import Any

from config import DeployConfig

from .common import LogFn, emit, paginate, is_not_found

DEFAULT_STAGE = "$default"


def _cors_configuration(config: DeployConfig) -> dict[str, Any]:
    origins: list[str] = []
    for origin in config.frontend_origins:
        if origin not in origins:
            origins.append(origin)
    return {
        "AllowOrigins": origins,
        "AllowMethods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
        "AllowHeaders": ["Authorization", "Content-Type", "Range"],
        "ExposeHeaders": ["Content-Range", "Content-Length", "Accept-Ranges"],
        "MaxAge": 86400,
        "AllowCredentials": False,
    }


def find_api(client: Any, name: str) -> dict[str, Any] | None:
    for item in paginate(client.get_apis, "Items", MaxResults="100"):
        if item.get("Name") == name:
            return item
    return None


def _find_integration(client: Any, api_id: str, lambda_arn: str) -> dict[str, Any] | None:
    for item in paginate(client.get_integrations, "Items", ApiId=api_id, MaxResults="100"):
        if item.get("IntegrationUri") == lambda_arn:
            return item
    return None


def _ensure_lambda_permission(
    lambda_client: Any,
    config: DeployConfig,
    *,
    api_id: str,
    log: LogFn | None,
) -> str:
    statement_id = f"reelguide-{config.stage}-apigw"
    source_arn = (
        f"arn:aws:execute-api:{config.region}:{config.account_id}"
        f":{api_id}/*"
    )
    function_name = config.lambda_names["api"]
    try:
        lambda_client.remove_permission(
            FunctionName=function_name, StatementId=statement_id
        )
    except Exception as exc:
        if not is_not_found(
            exc,
            {
                "ResourceNotFoundException",
                "NoSuchFunction",
                "AccessDeniedException",
            },
        ):
            raise
    lambda_client.add_permission(
        FunctionName=function_name,
        StatementId=statement_id,
        Action="lambda:InvokeFunction",
        Principal="apigateway.amazonaws.com",
        SourceArn=source_arn,
    )
    emit(log, f"Granted API Gateway invoke permission to {function_name}")
    return statement_id


def ensure_http_api(
    apigw_client: Any,
    lambda_client: Any,
    config: DeployConfig,
    *,
    lambda_arn: str,
    log: LogFn | None = None,
) -> dict[str, Any]:
    cors = _cors_configuration(config)
    description = f"ReelGuide {config.stage} HTTP API"
    api = find_api(apigw_client, config.http_api_name)
    updated = False
    if api is None:
        emit(log, f"Creating HTTP API: {config.http_api_name}")
        created = apigw_client.create_api(
            Name=config.http_api_name,
            ProtocolType="HTTP",
            Description=description,
            CorsConfiguration=cors,
            Tags=config.tag_dict(),
        )
        api_id = str(created["ApiId"])
        api_endpoint = str(created.get("ApiEndpoint", "")).rstrip("/")
        updated = True
    else:
        api_id = str(api["ApiId"])
        current_cors = api.get("CorsConfiguration") or {}
        needs_api_update = (
            api.get("Description") != description
            or current_cors.get("AllowOrigins") != cors["AllowOrigins"]
            or current_cors.get("AllowMethods") != cors["AllowMethods"]
            or current_cors.get("AllowHeaders") != cors["AllowHeaders"]
            or current_cors.get("ExposeHeaders") != cors["ExposeHeaders"]
            or current_cors.get("MaxAge") != cors["MaxAge"]
            or current_cors.get("AllowCredentials") != cors["AllowCredentials"]
        )
        if needs_api_update:
            emit(log, f"Updating HTTP API settings: {config.http_api_name}")
            apigw_client.update_api(
                ApiId=api_id,
                Description=description,
                CorsConfiguration=cors,
            )
            updated = True
        refreshed = apigw_client.get_api(ApiId=api_id)
        api_endpoint = str(refreshed.get("ApiEndpoint", "")).rstrip("/")

    integration = _find_integration(apigw_client, api_id, lambda_arn)
    integration_timeout = 30000
    if integration is None:
        emit(log, f"Creating HTTP API Lambda integration for {config.http_api_name}")
        integration = apigw_client.create_integration(
            ApiId=api_id,
            IntegrationType="AWS_PROXY",
            IntegrationUri=lambda_arn,
            PayloadFormatVersion="2.0",
            TimeoutInMillis=integration_timeout,
            Description=f"ReelGuide {config.stage} API Lambda proxy",
        )
        updated = True
    else:
        if (
            integration.get("IntegrationType") != "AWS_PROXY"
            or integration.get("PayloadFormatVersion") != "2.0"
            or integration.get("TimeoutInMillis") != integration_timeout
        ):
            emit(log, f"Updating HTTP API Lambda integration: {config.http_api_name}")
            integration = apigw_client.update_integration(
                ApiId=api_id,
                IntegrationId=str(integration["IntegrationId"]),
                IntegrationType="AWS_PROXY",
                IntegrationUri=lambda_arn,
                PayloadFormatVersion="2.0",
                TimeoutInMillis=integration_timeout,
            )
            updated = True
    integration_id = str(integration["IntegrationId"])

    routes = list(
        paginate(apigw_client.get_routes, "Items", ApiId=api_id, MaxResults="100")
    )
    default_route = next(
        (route for route in routes if route.get("RouteKey") == "$default"), None
    )
    route_target = f"integrations/{integration_id}"
    if default_route is None:
        emit(log, "Creating HTTP API default route ($default)")
        apigw_client.create_route(
            ApiId=api_id,
            RouteKey="$default",
            Target=route_target,
            AuthorizationType="NONE",
        )
        updated = True
    elif default_route.get("Target") != route_target or default_route.get(
        "AuthorizationType"
    ) != "NONE":
        emit(log, "Updating HTTP API default route ($default)")
        apigw_client.update_route(
            ApiId=api_id,
            RouteId=str(default_route["RouteId"]),
            Target=route_target,
            AuthorizationType="NONE",
        )
        updated = True

    stages = list(
        paginate(apigw_client.get_stages, "Items", ApiId=api_id, MaxResults="100")
    )
    default_stage = next(
        (stage for stage in stages if stage.get("StageName") == DEFAULT_STAGE),
        None,
    )
    if default_stage is None:
        emit(log, "Creating HTTP API $default stage (auto-deploy enabled)")
        apigw_client.create_stage(
            ApiId=api_id,
            StageName=DEFAULT_STAGE,
            AutoDeploy=True,
            Description=f"ReelGuide {config.stage} auto-deployed stage",
            Tags=config.tag_dict(),
        )
        updated = True
    elif not default_stage.get("AutoDeploy"):
        emit(log, "Enabling auto-deploy on HTTP API $default stage")
        apigw_client.update_stage(
            ApiId=api_id,
            StageName=DEFAULT_STAGE,
            AutoDeploy=True,
        )
        updated = True

    statement_id = _ensure_lambda_permission(
        lambda_client, config, api_id=api_id, log=log
    )
    invoke_url = f"{api_endpoint}/" if api_endpoint else ""
    return {
        "api_id": api_id,
        "api_name": config.http_api_name,
        "api_endpoint": api_endpoint,
        "invoke_url": invoke_url.rstrip("/"),
        "integration_id": integration_id,
        "stage_name": DEFAULT_STAGE,
        "lambda_permission_statement_id": statement_id,
        "updated": updated,
    }


def delete_http_api(
    apigw_client: Any,
    lambda_client: Any,
    config: DeployConfig,
    *,
    api_id: str | None = None,
    log: LogFn | None = None,
) -> None:
    resolved_id = api_id
    if not resolved_id:
        found = find_api(apigw_client, config.http_api_name)
        resolved_id = str(found["ApiId"]) if found else None
    if not resolved_id:
        emit(log, f"HTTP API already gone: {config.http_api_name}")
    else:
        emit(log, f"Deleting HTTP API: {config.http_api_name}")
        try:
            apigw_client.delete_api(ApiId=resolved_id)
        except Exception as exc:
            if not is_not_found(exc, {"NotFoundException"}):
                raise
            emit(log, f"HTTP API already gone: {resolved_id}")

    statement_id = f"reelguide-{config.stage}-apigw"
    try:
        lambda_client.remove_permission(
            FunctionName=config.lambda_names["api"], StatementId=statement_id
        )
    except Exception as exc:
        if not is_not_found(
            exc,
            {
                "ResourceNotFoundException",
                "NoSuchFunction",
                "AccessDeniedException",
            },
        ):
            emit(log, f"  (could not remove API Gateway permission: {exc})")
