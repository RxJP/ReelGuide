"""Local Lambda packaging (esbuild zip bundles + FFmpeg container image)."""
from __future__ import annotations

import base64
import shutil
import subprocess
import zipfile
from pathlib import Path
from typing import Any

from config import DeployConfig, ZIP_LAMBDA_KEYS

from . import ecr
from .common import LogFn, emit, sha256_b64, sha256_hex

FIXED_ZIP_DATE = (1980, 1, 1, 0, 0, 0)


def _source_files(config: DeployConfig) -> list[Path]:
    files: list[Path] = []
    backend = config.backend_dir
    for relative in ("package.json", "package-lock.json"):
        candidate = backend / relative
        if candidate.exists():
            files.append(candidate)
    for folder in (backend / "src", backend / "assets" / "placeholders"):
        if folder.exists():
            files.extend(
                path
                for path in folder.rglob("*")
                if path.is_file() and ".DS_Store" not in path.name
            )
    if config.dockerfile.exists():
        files.append(config.dockerfile)
    if (backend / ".dockerignore").exists():
        files.append(backend / ".dockerignore")
    return sorted(set(files), key=lambda item: str(item.resolve()))


def compute_source_hash(config: DeployConfig) -> str:
    """Content hash for the extract container build (changes -> new image tag)."""
    digest_input = []
    for path in _source_files(config):
        try:
            relative = str(path.resolve().relative_to(config.repo_root.resolve()))
        except ValueError:
            relative = str(path)
        digest_input.append(relative)
        digest_input.append(sha256_hex(path.read_bytes()))
    return sha256_hex("\n".join(digest_input))


def extract_image_tag(config: DeployConfig) -> str:
    return f"v1-{compute_source_hash(config)[:12]}"


def build_node_bundles(
    config: DeployConfig, log: LogFn | None = None
) -> None:
    if not config.build_script.exists():
        raise FileNotFoundError(f"Missing Lambda build script: {config.build_script}")
    if not shutil.which("node"):
        raise RuntimeError("Node.js is required to bundle Lambda functions with esbuild")
    if not (config.backend_dir / "node_modules" / "esbuild").exists():
        raise RuntimeError(
            "Backend dependencies are missing esbuild. Run: npm --prefix backend install"
        )
    emit(log, "Bundling Lambda functions with esbuild...")
    subprocess.run(
        [
            "node",
            str(config.build_script),
            "--out",
            str(config.build_dir),
        ],
        cwd=str(config.repo_root),
        check=True,
    )


def _zip_lambda_file(source_file: Path, zip_path: Path) -> None:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = zip_path.with_suffix(".zip.tmp")
    if tmp_path.exists():
        tmp_path.unlink()
    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        info = zipfile.ZipInfo("index.mjs", date_time=FIXED_ZIP_DATE)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        archive.writestr(info, source_file.read_bytes())
    tmp_path.replace(zip_path)


def build_artifacts(
    config: DeployConfig, log: LogFn | None = None
) -> dict[str, dict[str, Any]]:
    """Bundles every Lambda and zips the zip-packaged functions deterministically."""
    build_node_bundles(config, log)
    artifacts: dict[str, dict[str, Any]] = {}
    bundle_root = config.build_dir
    for key in ZIP_LAMBDA_KEYS:
        source = bundle_root / key / "index.mjs"
        if not source.exists():
            raise FileNotFoundError(f"Expected bundle was not produced: {source}")
        zip_path = bundle_root / "zips" / f"{key}.zip"
        _zip_lambda_file(source, zip_path)
        data = zip_path.read_bytes()
        artifacts[key] = {
            "bundle_path": str(source),
            "zip_path": str(zip_path),
            "zip_bytes": data,
            "sha256_b64": sha256_b64(data),
            "sha256_hex": sha256_hex(data),
        }
    extract_bundle = bundle_root / "extract" / "index.mjs"
    artifacts["extract"] = {
        "bundle_path": str(extract_bundle),
        "image_tag": extract_image_tag(config),
        "source_hash": compute_source_hash(config),
    }
    return artifacts


def stage_extract_context(
    config: DeployConfig, log: LogFn | None = None
) -> Path:
    """Stages a minimal Docker build context for the extract-frames image."""
    bundle = config.build_dir / "extract" / "index.mjs"
    if not bundle.exists():
        raise FileNotFoundError(
            f"Extract bundle not found: {bundle}. Run the Lambda build first."
        )
    if not config.dockerfile.exists():
        raise FileNotFoundError(f"Missing extract Dockerfile: {config.dockerfile}")

    context_dir = config.build_dir / "extract-context"
    if context_dir.exists():
        shutil.rmtree(context_dir)
    (context_dir / "assets" / "placeholders").mkdir(parents=True, exist_ok=True)
    shutil.copy2(config.dockerfile, context_dir / "Dockerfile")
    shutil.copy2(bundle, context_dir / "index.mjs")
    for file_name in ("cookbook.jpg", "leetcode.jpg"):
        source = config.placeholders_dir / file_name
        if not source.exists():
            raise FileNotFoundError(f"Placeholder image missing: {source}")
        shutil.copy2(source, context_dir / "assets" / "placeholders" / file_name)
    emit(log, f"Staged extract container build context: {context_dir}")
    return context_dir


def ensure_extract_image(
    config: DeployConfig,
    ecr_client: Any,
    repository_uri: str,
    *,
    skip_extract_image: bool = False,
    rebuild_extract: bool = False,
    log: LogFn | None = None,
) -> dict[str, Any]:
    tag = extract_image_tag(config)
    image_uri = f"{repository_uri}:{tag}"
    exists = ecr.image_exists(ecr_client, config.ecr_repository_name, tag)
    if exists and not rebuild_extract:
        emit(log, f"ECR extract image already exists: {image_uri}")
        return {"image_tag": tag, "image_uri": image_uri, "built": False}
    if skip_extract_image:
        raise RuntimeError(
            f"Extract image {image_uri} does not exist in ECR and --skip-extract-image was set"
        )
    if not shutil.which("docker"):
        raise RuntimeError(
            "Docker is required to build the FFmpeg extract-frames Lambda image"
        )

    context_dir = stage_extract_context(config, log)
    emit(log, f"Building extract-frames container image: {image_uri}")
    registry = image_uri.split("/")[0]
    token_response = ecr_client.get_authorization_token()
    auth_data = (token_response.get("authorizationData") or [{}])[0]
    encoded = str(auth_data.get("authorizationToken", ""))
    try:
        decoded = base64.b64decode(encoded).decode("utf-8")
        _, password = decoded.split(":", 1)
    except Exception as exc:  # pragma: no cover - auth response is well-formed
        raise RuntimeError("Could not decode ECR authorization token") from exc

    login = subprocess.run(
        [
            "docker",
            "login",
            "--username",
            "AWS",
            "--password-stdin",
            registry,
        ],
        input=password.encode("utf-8"),
        check=False,
    )
    if login.returncode != 0:
        raise RuntimeError("docker login to ECR failed")

    build = subprocess.run(
        [
            "docker",
            "build",
            "--platform",
            "linux/amd64",
            "-f",
            str(context_dir / "Dockerfile"),
            "-t",
            image_uri,
            str(context_dir),
        ],
        check=False,
    )
    if build.returncode != 0:
        raise RuntimeError(
            "docker build failed for the extract-frames image. "
            "Ensure Docker BuildKit/network access is available."
        )
    push = subprocess.run(["docker", "push", image_uri], check=False)
    if push.returncode != 0:
        raise RuntimeError("docker push to ECR failed")
    emit(log, f"Pushed extract-frames image: {image_uri}")
    return {"image_tag": tag, "image_uri": image_uri, "built": True}
