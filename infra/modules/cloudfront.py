"""CloudFront distribution + OAC provisioning and cleanup."""
from __future__ import annotations

import time
from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found

ORIGIN_ID = "assets-s3-origin"
CACHING_OPTIMIZED_POLICY_ID = "658327ea-f89d-4fab-a63d-7e88639e58f6"
CORS_S3_ORIGIN_POLICY_ID = "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf"


def _oac_config(config: DeployConfig) -> dict[str, Any]:
    return {
        "Name": config.origin_access_control_name,
        "Description": f"ReelGuide {config.stage} assets OAC",
        "SigningProtocol": "sigv4",
        "SigningBehavior": "always",
        "OriginAccessControlOriginType": "s3",
    }


def _find_oac(client: Any, name: str) -> dict[str, Any] | None:
    marker: str | None = None
    while True:
        kwargs: dict[str, Any] = {"MaxItems": "100"}
        if marker:
            kwargs["Marker"] = marker
        response = client.list_origin_access_controls(**kwargs)
        listing = response.get("OriginAccessControlList") or {}
        for item in listing.get("Items", []) or []:
            if item.get("Name") == name:
                return item
        if not listing.get("IsTruncated"):
            return None
        marker = listing.get("NextMarker")
        if not marker:
            return None


def ensure_oac(client: Any, config: DeployConfig, log: LogFn | None = None) -> dict[str, Any]:
    desired = _oac_config(config)
    found = _find_oac(client, config.origin_access_control_name)
    if found is None:
        emit(log, f"Creating CloudFront origin access control: {config.origin_access_control_name}")
        created = client.create_origin_access_control(
            OriginAccessControlConfig=desired
        )
        oac = created.get("OriginAccessControl") or {}
        return {
            "oac_id": str(oac.get("Id", "")),
            "oac_name": config.origin_access_control_name,
            "oac_etag": str(created.get("ETag", "")),
        }
    oac_id = str(found["Id"])
    current = client.get_origin_access_control(Id=oac_id)
    current_config = (current.get("OriginAccessControl") or {}).get(
        "OriginAccessControlConfig"
    ) or {}
    needs_update = any(
        current_config.get(key) != desired[key] for key in desired
    )
    if needs_update:
        emit(log, f"Updating CloudFront origin access control: {config.origin_access_control_name}")
        updated = client.update_origin_access_control(
            Id=oac_id,
            OriginAccessControlConfig=desired,
            IfMatch=str(current.get("ETag", "")),
        )
        etag = str(updated.get("ETag", ""))
    else:
        emit(log, f"CloudFront origin access control up to date: {config.origin_access_control_name}")
        etag = str(current.get("ETag", ""))
    return {
        "oac_id": oac_id,
        "oac_name": config.origin_access_control_name,
        "oac_etag": etag,
    }


def _origin_domain(config: DeployConfig) -> str:
    return f"{config.assets_bucket}.s3.{config.region}.amazonaws.com"


def _desired_distribution_config(
    config: DeployConfig, oac_id: str, caller_reference: str
) -> dict[str, Any]:
    return {
        "CallerReference": caller_reference,
        "Aliases": {"Quantity": 0},
        "Origins": {
            "Quantity": 1,
            "Items": [
                {
                    "Id": ORIGIN_ID,
                    "DomainName": _origin_domain(config),
                    "OriginPath": "",
                    "S3OriginConfig": {"OriginAccessIdentity": ""},
                    "OriginAccessControlId": oac_id,
                }
            ],
        },
        "DefaultCacheBehavior": {
            "TargetOriginId": ORIGIN_ID,
            "ViewerProtocolPolicy": "redirect-to-https",
            "AllowedMethods": {
                "Quantity": 2,
                "Items": ["GET", "HEAD"],
                "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]},
            },
            "Compress": True,
            "CachePolicyId": CACHING_OPTIMIZED_POLICY_ID,
            "OriginRequestPolicyId": CORS_S3_ORIGIN_POLICY_ID,
            "TrustedSigners": {"Enabled": False, "Quantity": 0},
            "TrustedKeyGroups": {"Enabled": False, "Quantity": 0},
        },
        "CacheBehaviors": {"Quantity": 0},
        "CustomErrorResponses": {"Quantity": 0},
        "Comment": config.cloudfront_comment,
        "Logging": {
            "Enabled": False,
            "IncludeCookies": False,
            "Bucket": "",
            "Prefix": "",
        },
        "PriceClass": "PriceClass_100",
        "Enabled": True,
        "ViewerCertificate": {
            "CloudFrontDefaultCertificate": True,
            "MinimumProtocolVersion": "TLSv1.2_2021",
        },
        "Restrictions": {
            "GeoRestriction": {
                "RestrictionType": "none",
                "Quantity": 0,
            }
        },
        "DefaultRootObject": "",
        "HttpVersion": "http2",
        "IsIPV6Enabled": True,
    }


def _project_distribution_config(config: dict[str, Any]) -> dict[str, Any]:
    origins = (config.get("Origins") or {}).get("Items") or []
    origin = origins[0] if origins else {}
    behavior = config.get("DefaultCacheBehavior") or {}
    cert = config.get("ViewerCertificate") or {}
    allowed = behavior.get("AllowedMethods") or {}
    return {
        "comment": config.get("Comment"),
        "enabled": config.get("Enabled"),
        "price_class": config.get("PriceClass"),
        "http_version": config.get("HttpVersion"),
        "ipv6": config.get("IsIPV6Enabled"),
        "origin_domain": origin.get("DomainName"),
        "origin_oac": origin.get("OriginAccessControlId"),
        "origin_id": origin.get("Id"),
        "target_origin": behavior.get("TargetOriginId"),
        "viewer_protocol": behavior.get("ViewerProtocolPolicy"),
        "allowed_methods": sorted(allowed.get("Items") or []),
        "compress": behavior.get("Compress"),
        "cache_policy": behavior.get("CachePolicyId"),
        "origin_request_policy": behavior.get("OriginRequestPolicyId"),
        "viewer_certificate_default": bool(
            cert.get("CloudFrontDefaultCertificate")
        ),
    }


def _find_distribution(
    client: Any, config: DeployConfig, oac_id: str | None = None
) -> dict[str, Any] | None:
    marker: str | None = None
    expected_domain = _origin_domain(config)
    while True:
        kwargs: dict[str, Any] = {"MaxItems": "100"}
        if marker:
            kwargs["Marker"] = marker
        response = client.list_distributions(**kwargs)
        listing = response.get("DistributionList") or {}
        for item in listing.get("Items", []) or []:
            if item.get("Comment") != config.cloudfront_comment:
                continue
            origins = (item.get("Origins") or {}).get("Items") or []
            for origin in origins:
                if origin.get("DomainName") != expected_domain:
                    continue
                item_oac = origin.get("OriginAccessControlId")
                if oac_id is None or item_oac in (None, "", oac_id):
                    return item
        if not listing.get("IsTruncated"):
            return None
        marker = listing.get("NextMarker")
        if not marker:
            return None


def _wait_distribution_deployed(client: Any, distribution_id: str) -> None:
    client.get_waiter("distribution_deployed").wait(
        Id=distribution_id,
        WaiterConfig={"Delay": 15, "MaxAttempts": 60},
    )


def is_account_verification_error(exc: Exception) -> bool:
    """Detects the fresh-account restriction on creating CloudFront resources."""
    response = getattr(exc, "response", None)
    if not isinstance(response, dict):
        return False
    error = response.get("Error")
    if not isinstance(error, dict):
        return False
    code = str(error.get("Code") or "")
    message = str(error.get("Message") or "").lower()
    return code in {"AccessDenied", "AccessDeniedException"} and (
        "must be verified" in message
        or "account must be verified" in message
    )


def fallback_assets_info(
    config: DeployConfig, exc: Exception
) -> dict[str, Any]:
    """State/output info when CloudFront is skipped due to account verification."""
    response = getattr(exc, "response", None)
    error = response.get("Error") if isinstance(response, dict) else None
    message = (
        str(error.get("Message"))
        if isinstance(error, dict) and error.get("Message")
        else str(exc)
    )
    return {
        "enabled": False,
        "fallback": True,
        "base_url": config.s3_assets_base_url,
        "distribution_id": None,
        "distribution_arn": None,
        "domain_name": None,
        "etag": None,
        "updated": False,
        "skipped_reason": message,
    }


def ensure_cloudfront(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    oac_info = ensure_oac(client, config, log)
    oac_id = oac_info["oac_id"]
    if not oac_id:
        raise RuntimeError("CloudFront OAC creation did not return an Id")

    found = _find_distribution(client, config, oac_id)
    updated = False
    if found is None:
        caller_reference = (
            f"{config.prefix}-assets-{config.account_id}-{int(time.time())}"
        )
        desired = _desired_distribution_config(
            config, oac_id, caller_reference
        )
        emit(log, f"Creating CloudFront distribution: {config.cloudfront_comment}")
        created = client.create_distribution(DistributionConfig=desired)
        distribution = created["Distribution"]
        distribution_id = str(distribution["Id"])
        etag = str(created.get("ETag", ""))
        updated = True
    else:
        distribution_id = str(found["Id"])
        current = client.get_distribution_config(Id=distribution_id)
        current_config = current.get("DistributionConfig") or {}
        etag = str(current.get("ETag", ""))
        caller_reference = str(
            current_config.get("CallerReference")
            or f"{config.prefix}-assets-{config.account_id}"
        )
        desired = _desired_distribution_config(config, oac_id, caller_reference)
        if _project_distribution_config(current_config) != _project_distribution_config(desired):
            emit(log, f"Updating CloudFront distribution: {config.cloudfront_comment}")
            updated_response = client.update_distribution(
                Id=distribution_id,
                IfMatch=etag,
                DistributionConfig=desired,
            )
            distribution = updated_response["Distribution"]
            etag = str(updated_response.get("ETag", ""))
            updated = True
        else:
            emit(log, f"CloudFront distribution up to date: {config.cloudfront_comment}")
            distribution = client.get_distribution(Id=distribution_id)["Distribution"]

    _wait_distribution_deployed(client, distribution_id)
    fresh = client.get_distribution(Id=distribution_id)["Distribution"]
    domain_name = str(fresh.get("DomainName") or distribution.get("DomainName") or "")
    arn = str(
        fresh.get("ARN")
        or f"arn:aws:cloudfront::{config.account_id}:distribution/{distribution_id}"
    )
    base_url = f"https://{domain_name}".rstrip("/")
    return {
        "distribution_id": distribution_id,
        "distribution_arn": arn,
        "domain_name": domain_name,
        "base_url": base_url,
        "etag": etag,
        **oac_info,
        "updated": updated,
    }


def _disable_distribution(client: Any, distribution_id: str, log: LogFn | None) -> None:
    try:
        current = client.get_distribution_config(Id=distribution_id)
    except Exception as exc:
        if is_not_found(exc, {"NoSuchDistribution"}):
            emit(log, f"CloudFront distribution already gone: {distribution_id}")
            return
        raise
    distribution_config = current.get("DistributionConfig") or {}
    if distribution_config.get("Enabled"):
        distribution_config["Enabled"] = False
        emit(log, f"Disabling CloudFront distribution: {distribution_id}")
        client.update_distribution(
            Id=distribution_id,
            IfMatch=str(current.get("ETag", "")),
            DistributionConfig=distribution_config,
        )
    else:
        emit(log, f"CloudFront distribution already disabled: {distribution_id}")
    _wait_distribution_deployed(client, distribution_id)


def _wait_distribution_deleted(client: Any, distribution_id: str) -> None:
    deadline = time.monotonic() + 300.0
    while True:
        try:
            client.get_distribution(Id=distribution_id)
        except Exception as exc:
            if is_not_found(exc, {"NoSuchDistribution"}):
                return
            raise
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Timed out waiting for CloudFront distribution {distribution_id} to be deleted"
            )
        time.sleep(5)


def delete_cloudfront(
    client: Any,
    config: DeployConfig,
    *,
    distribution_id: str | None = None,
    oac_id: str | None = None,
    log: LogFn | None = None,
) -> None:
    oac_info = _find_oac(client, config.origin_access_control_name)
    resolved_oac_id = oac_id or (str(oac_info["Id"]) if oac_info else None)

    resolved_id = distribution_id
    if not resolved_id:
        found = _find_distribution(client, config, resolved_oac_id)
        resolved_id = str(found["Id"]) if found else None

    if resolved_id:
        _disable_distribution(client, resolved_id, log)
        try:
            current = client.get_distribution_config(Id=resolved_id)
            emit(log, f"Deleting CloudFront distribution: {resolved_id}")
            client.delete_distribution(
                Id=resolved_id, IfMatch=str(current.get("ETag", ""))
            )
            _wait_distribution_deleted(client, resolved_id)
            emit(log, f"Deleted CloudFront distribution: {resolved_id}")
        except Exception as exc:
            if not is_not_found(exc, {"NoSuchDistribution"}):
                raise
    else:
        emit(log, "CloudFront distribution already gone")

    if resolved_oac_id:
        try:
            current_oac = client.get_origin_access_control(Id=resolved_oac_id)
            emit(log, f"Deleting CloudFront origin access control: {resolved_oac_id}")
            client.delete_origin_access_control(
                Id=resolved_oac_id, IfMatch=str(current_oac.get("ETag", ""))
            )
            emit(log, f"Deleted CloudFront origin access control: {resolved_oac_id}")
        except Exception as exc:
            if not is_not_found(
                exc,
                {
                    "NoSuchOriginAccessControl",
                    "NoSuchOriginAccessControlConfig",
                },
            ):
                raise
    else:
        emit(log, "CloudFront origin access control already gone")
