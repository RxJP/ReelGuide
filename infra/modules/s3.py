"""S3 raw/asset bucket provisioning and cleanup."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from config import DeployConfig, PLACEHOLDER_FILES

from .common import LogFn, chunks, client_error_code, emit, is_not_found


def _is_missing_bucket_error(exc: Exception) -> bool:
    code = client_error_code(exc)
    status = getattr(exc, "response", {}).get("ResponseMetadata", {}).get(
        "HTTPStatusCode"
    )
    return code in {"404", "NoSuchBucket", "NotFound"} or status == 404


def bucket_exists(s3_client: Any, bucket: str) -> bool:
    try:
        s3_client.head_bucket(Bucket=bucket)
        return True
    except Exception as exc:
        if _is_missing_bucket_error(exc):
            return False
        status = getattr(exc, "response", {}).get("ResponseMetadata", {}).get(
            "HTTPStatusCode"
        )
        if status == 403:
            raise RuntimeError(
                f"Bucket {bucket!r} exists but is not accessible with these credentials"
            ) from exc
        raise


def _create_bucket(s3_client: Any, config: DeployConfig, bucket: str, log: LogFn | None) -> None:
    if bucket_exists(s3_client, bucket):
        emit(log, f"S3 bucket exists: {bucket}")
        return
    emit(log, f"Creating S3 bucket: {bucket}")
    kwargs: dict[str, Any] = {"Bucket": bucket}
    if config.region != "us-east-1":
        kwargs["CreateBucketConfiguration"] = {
            "LocationConstraint": config.region
        }
    s3_client.create_bucket(**kwargs)
    waiter = s3_client.get_waiter("bucket_exists")
    waiter.wait(Bucket=bucket, WaiterConfig={"Delay": 2, "MaxAttempts": 30})


def _configure_bucket(
    s3_client: Any,
    config: DeployConfig,
    bucket: str,
    *,
    cors_rules: list[dict[str, Any]],
    log: LogFn | None,
) -> None:
    # Block all public access; CloudFront OAC is the only public read path.
    s3_client.put_public_access_block(
        Bucket=bucket,
        PublicAccessBlockConfiguration={
            "BlockPublicAcls": True,
            "IgnorePublicAcls": True,
            "BlockPublicPolicy": True,
            "RestrictPublicBuckets": True,
        },
    )
    try:
        s3_client.put_bucket_ownership_controls(
            Bucket=bucket,
            OwnershipControls={"Rules": [{"ObjectOwnership": "BucketOwnerEnforced"}]},
        )
    except Exception as exc:  # pragma: no cover - unsupported in older partitions
        emit(log, f"  (bucket ownership controls skipped for {bucket}: {exc})")

    s3_client.put_bucket_encryption(
        Bucket=bucket,
        ServerSideEncryptionConfiguration={
            "Rules": [
                {
                    "ApplyServerSideEncryptionByDefault": {
                        "SSEAlgorithm": "AES256",
                    },
                    "BucketKeyEnabled": False,
                }
            ]
        },
    )
    s3_client.put_bucket_cors(Bucket=bucket, CORSConfiguration={"CORSRules": cors_rules})
    s3_client.put_bucket_tagging(
        Bucket=bucket, Tagging={"TagSet": config.tags()}
    )
    emit(log, f"Configured S3 bucket (private, SSE-S3, CORS): {bucket}")


def ensure_buckets(
    s3_client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    _create_bucket(s3_client, config, config.raw_bucket, log)
    _create_bucket(s3_client, config, config.assets_bucket, log)

    local_origins = ["http://localhost:*", "http://127.0.0.1:*"]
    allowed_origins = []
    for origin in [*config.frontend_origins, *local_origins]:
        if origin not in allowed_origins:
            allowed_origins.append(origin)

    raw_cors = [
        {
            "AllowedOrigins": allowed_origins,
            "AllowedMethods": ["PUT", "GET", "HEAD"],
            "AllowedHeaders": ["*"],
            "ExposeHeaders": ["ETag"],
            "MaxAgeSeconds": 3600,
        }
    ]
    assets_cors = [
        {
            "AllowedOrigins": allowed_origins,
            "AllowedMethods": ["GET", "HEAD"],
            "AllowedHeaders": ["*"],
            "ExposeHeaders": [
                "ETag",
                "Content-Length",
                "Content-Range",
                "Accept-Ranges",
            ],
            "MaxAgeSeconds": 3600,
        }
    ]

    _configure_bucket(
        s3_client, config, config.raw_bucket, cors_rules=raw_cors, log=log
    )
    _configure_bucket(
        s3_client, config, config.assets_bucket, cors_rules=assets_cors, log=log
    )
    return {
        "raw_bucket": config.raw_bucket,
        "assets_bucket": config.assets_bucket,
        "raw_bucket_arn": config.raw_bucket_arn,
        "assets_bucket_arn": config.assets_bucket_arn,
    }


def upload_placeholders(
    s3_client: Any, config: DeployConfig, log: LogFn | None = None
) -> list[str]:
    keys: list[str] = []
    for file_name in PLACEHOLDER_FILES:
        source = config.placeholders_dir / file_name
        if not source.exists():
            raise FileNotFoundError(
                f"Placeholder image missing: {source} (expected bundled backend placeholders)"
            )
        key = f"placeholders/{file_name}"
        s3_client.put_object(
            Bucket=config.assets_bucket,
            Key=key,
            Body=source.read_bytes(),
            ContentType="image/jpeg",
            CacheControl="public, max-age=86400",
        )
        keys.append(key)
    emit(log, f"Uploaded placeholder images to {config.assets_bucket}: {', '.join(keys)}")
    return keys


def assets_bucket_policy(
    config: DeployConfig, distribution_arn: str
) -> str:
    document = {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "AllowCloudFrontServicePrincipalReadOnly",
                "Effect": "Allow",
                "Principal": {"Service": "cloudfront.amazonaws.com"},
                "Action": "s3:GetObject",
                "Resource": f"{config.assets_bucket_arn}/*",
                "Condition": {
                    "StringEquals": {
                        "AWS:SourceArn": distribution_arn,
                    }
                },
            }
        ],
    }
    return json.dumps(document, separators=(",", ":"))


def ensure_cloudfront_bucket_policy(
    s3_client: Any,
    config: DeployConfig,
    distribution_arn: str,
    log: LogFn | None = None,
) -> None:
    policy = assets_bucket_policy(config, distribution_arn)
    try:
        existing = s3_client.get_bucket_policy(Bucket=config.assets_bucket)
        if existing.get("Policy") == policy:
            emit(log, f"Bucket policy already current: {config.assets_bucket}")
            return
    except Exception as exc:
        if client_error_code(exc) != "NoSuchBucketPolicy":
            if not is_not_found(exc):
                raise
    s3_client.put_bucket_policy(
        Bucket=config.assets_bucket, Policy=policy
    )
    emit(
        log,
        f"Applied CloudFront OAC bucket policy to {config.assets_bucket}",
    )


def _empty_bucket(s3_client: Any, bucket: str, log: LogFn | None) -> None:
    keys: list[str] = []
    token: str | None = None
    while True:
        kwargs: dict[str, Any] = {"Bucket": bucket}
        if token:
            kwargs["ContinuationToken"] = token
        response = s3_client.list_objects_v2(**kwargs)
        for item in response.get("Contents", []) or []:
            if isinstance(item.get("Key"), str):
                keys.append(item["Key"])
        if not response.get("IsTruncated"):
            break
        token = response.get("NextContinuationToken")
        if not token:
            break
    if not keys:
        return
    emit(log, f"Emptying {bucket} ({len(keys)} object(s))...")
    for batch in chunks(keys, 1000):
        s3_client.delete_objects(
            Bucket=bucket,
            Delete={
                "Objects": [{"Key": key} for key in batch],
                "Quiet": True,
            },
        )


def delete_buckets(
    s3_client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    for bucket in (config.raw_bucket, config.assets_bucket):
        if not bucket_exists(s3_client, bucket):
            emit(log, f"S3 bucket already gone: {bucket}")
            continue
        _empty_bucket(s3_client, bucket, log)
        try:
            s3_client.delete_bucket(Bucket=bucket)
            emit(log, f"Deleted S3 bucket: {bucket}")
        except Exception as exc:
            if not _is_missing_bucket_error(exc):
                raise
