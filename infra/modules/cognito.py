"""Cognito user pool + SPA app client provisioning and cleanup."""
from __future__ import annotations

from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found

REQUIRED_AUTH_FLOWS = [
    "ALLOW_USER_AUTH",
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
]
PASSWORD_POLICY = {
    "MinimumLength": 8,
    "RequireLowercase": True,
    "RequireUppercase": True,
    "RequireNumbers": True,
    "RequireSymbols": False,
    "TemporaryPasswordValidityDays": 7,
}


def find_user_pool(client: Any, name: str) -> dict[str, Any] | None:
    token: str | None = None
    while True:
        kwargs: dict[str, Any] = {"MaxResults": 60}
        if token:
            kwargs["NextToken"] = token
        response = client.list_user_pools(**kwargs)
        for pool in response.get("UserPools", []) or []:
            if pool.get("Name") == name:
                return pool
        token = response.get("NextToken")
        if not token:
            return None


def find_user_pool_client(
    client: Any, user_pool_id: str, name: str
) -> dict[str, Any] | None:
    token: str | None = None
    while True:
        kwargs: dict[str, Any] = {
            "UserPoolId": user_pool_id,
            "MaxResults": 60,
        }
        if token:
            kwargs["NextToken"] = token
        response = client.list_user_pool_clients(**kwargs)
        for app_client in response.get("UserPoolClients", []) or []:
            if app_client.get("ClientName") == name:
                return app_client
        token = response.get("NextToken")
        if not token:
            return None


def _client_settings(config: DeployConfig) -> dict[str, Any]:
    return {
        "ClientName": config.spa_client_name,
        "ExplicitAuthFlows": list(REQUIRED_AUTH_FLOWS),
        "SupportedIdentityProviders": ["COGNITO"],
        "PreventUserExistenceErrors": "ENABLED",
        "AccessTokenValidity": 1,
        "IdTokenValidity": 1,
        "RefreshTokenValidity": 30,
        "TokenValidityUnits": {
            "AccessToken": "hours",
            "IdToken": "hours",
            "RefreshToken": "days",
        },
        "EnableTokenRevocation": True,
    }


def _ensure_user_pool(
    client: Any, config: DeployConfig, log: LogFn | None
) -> dict[str, Any]:
    existing = find_user_pool(client, config.user_pool_name)
    if existing:
        pool_id = str(existing["Id"])
        pool = client.describe_user_pool(UserPoolId=pool_id)["UserPool"]
        admin_config = dict(pool.get("AdminCreateUserConfig") or {})
        if admin_config.get("AllowAdminCreateUserOnly", True):
            # UpdateUserPool does not accept UsernameAttributes (it is fixed
            # when the pool is created), so only pass mutable settings here.
            auto_verified = list(pool.get("AutoVerifiedAttributes") or [])
            if "email" not in auto_verified:
                auto_verified.append("email")
            update_settings = {
                "UserPoolId": pool_id,
                "Policies": pool.get("Policies"),
                "AutoVerifiedAttributes": auto_verified,
                "MfaConfiguration": pool.get("MfaConfiguration", "OFF"),
                "AccountRecoverySetting": pool.get("AccountRecoverySetting"),
                "AdminCreateUserConfig": {
                    **admin_config,
                    "AllowAdminCreateUserOnly": False,
                },
                "UserPoolTags": config.tag_dict(),
            }
            client.update_user_pool(
                **{key: value for key, value in update_settings.items() if value is not None}
            )
            pool = client.describe_user_pool(UserPoolId=pool_id)["UserPool"]
            emit(log, f"Enabled public sign-up for Cognito pool: {config.user_pool_name}")
        else:
            emit(log, f"Cognito user pool exists: {config.user_pool_name}")
        return pool
    emit(log, f"Creating Cognito user pool: {config.user_pool_name}")
    created = client.create_user_pool(
        PoolName=config.user_pool_name,
        Policies={"PasswordPolicy": PASSWORD_POLICY},
        AutoVerifiedAttributes=["email"],
        UsernameAttributes=["email"],
        MfaConfiguration="OFF",
        AccountRecoverySetting={
            "RecoveryMechanisms": [
                {"Name": "verified_email", "Priority": 1},
            ]
        },
        AdminCreateUserConfig={
            "AllowAdminCreateUserOnly": False,
        },
        UserPoolTags=config.tag_dict(),
    )
    return created["UserPool"]


def _ensure_client(
    client: Any, config: DeployConfig, user_pool_id: str, log: LogFn | None
) -> str:
    existing = find_user_pool_client(
        client, user_pool_id, config.spa_client_name
    )
    settings = _client_settings(config)
    if existing:
        client_id = str(existing["ClientId"])
        detailed = client.describe_user_pool_client(
            UserPoolId=user_pool_id, ClientId=client_id
        )["UserPoolClient"]
        flows = set(detailed.get("ExplicitAuthFlows") or [])
        missing_flows = [
            flow for flow in REQUIRED_AUTH_FLOWS if flow not in flows
        ]
        if missing_flows or detailed.get("ClientName") != config.spa_client_name:
            emit(
                log,
                f"Updating Cognito SPA client auth flows: {config.spa_client_name}",
            )
            update_kwargs = {
                "UserPoolId": user_pool_id,
                "ClientId": client_id,
                **settings,
            }
            update_kwargs.pop("ClientName", None)
            update_kwargs["ClientName"] = config.spa_client_name
            client.update_user_pool_client(**update_kwargs)
        else:
            emit(log, f"Cognito SPA client exists: {config.spa_client_name}")
        return client_id

    emit(log, f"Creating Cognito SPA client: {config.spa_client_name}")
    created = client.create_user_pool_client(
        UserPoolId=user_pool_id,
        GenerateSecret=False,
        **settings,
    )
    return str(created["UserPoolClient"]["ClientId"])


def ensure_cognito(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    pool = _ensure_user_pool(client, config, log)
    user_pool_id = str(pool["Id"])
    client_id = _ensure_client(client, config, user_pool_id, log)
    issuer = (
        f"https://cognito-idp.{config.region}.amazonaws.com/{user_pool_id}"
    )
    return {
        "user_pool_id": user_pool_id,
        "user_pool_arn": str(pool.get("Arn", "")),
        "user_pool_name": config.user_pool_name,
        "client_id": client_id,
        "client_name": config.spa_client_name,
        "issuer_url": issuer,
        "region": config.region,
    }


def delete_cognito(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    pool = find_user_pool(client, config.user_pool_name)
    if not pool:
        emit(log, f"Cognito user pool already gone: {config.user_pool_name}")
        return
    pool_id = str(pool["Id"])
    app_client = find_user_pool_client(
        client, pool_id, config.spa_client_name
    )
    if app_client:
        client_id = str(app_client["ClientId"])
        try:
            client.delete_user_pool_client(
                UserPoolId=pool_id, ClientId=client_id
            )
            emit(log, f"Deleted Cognito app client: {client_id}")
        except Exception as exc:
            if not is_not_found(exc, {"ResourceNotFoundException"}):
                raise
    try:
        client.delete_user_pool(UserPoolId=pool_id)
        emit(log, f"Deleted Cognito user pool: {pool_id}")
    except Exception as exc:
        if not is_not_found(exc, {"ResourceNotFoundException"}):
            raise
