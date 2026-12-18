"""ECR repository management for the FFmpeg extract-frames Lambda image."""
from __future__ import annotations

from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found


def _describe_repository(
    ecr_client: Any, repository_name: str
) -> dict[str, Any] | None:
    try:
        response = ecr_client.describe_repositories(
            repositoryNames=[repository_name]
        )
    except Exception as exc:
        if is_not_found(exc, {"RepositoryNotFoundException"}):
            return None
        raise
    repositories = response.get("repositories") or []
    return repositories[0] if repositories else None


def ensure_repository(
    ecr_client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    repo = _describe_repository(ecr_client, config.ecr_repository_name)
    if repo is None:
        emit(log, f"Creating ECR repository: {config.ecr_repository_name}")
        try:
            repo = ecr_client.create_repository(
                repositoryName=config.ecr_repository_name,
                imageScanningConfiguration={"scanOnPush": True},
                imageTagMutability="MUTABLE",
                tags=config.tags(),
            )["repository"]
        except Exception as exc:
            if not is_not_found(exc, {"RepositoryAlreadyExistsException"}):
                raise
            repo = _describe_repository(ecr_client, config.ecr_repository_name)
            if repo is None:
                raise
    else:
        emit(log, f"ECR repository exists: {config.ecr_repository_name}")
    return {
        "repository_name": config.ecr_repository_name,
        "repository_uri": str(repo["repositoryUri"]),
        "repository_arn": str(repo.get("repositoryArn", "")),
    }


def image_exists(ecr_client: Any, repository_name: str, image_tag: str) -> bool:
    try:
        ecr_client.describe_images(
            repositoryName=repository_name,
            imageIds=[{"imageTag": image_tag}],
        )
        return True
    except Exception as exc:
        if is_not_found(
            exc,
            {
                "ImageNotFoundException",
                "RepositoryNotFoundException",
            },
        ):
            return False
        raise


def delete_repository(
    ecr_client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    repo = _describe_repository(ecr_client, config.ecr_repository_name)
    if repo is None:
        emit(log, f"ECR repository already gone: {config.ecr_repository_name}")
        return
    emit(log, f"Deleting ECR repository (force): {config.ecr_repository_name}")
    try:
        ecr_client.delete_repository(
            repositoryName=config.ecr_repository_name,
            force=True,
        )
    except Exception as exc:
        if not is_not_found(exc, {"RepositoryNotFoundException"}):
            raise
