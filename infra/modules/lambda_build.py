"""Local Lambda packaging (esbuild zip bundles + FFmpeg container image)."""
from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Callable, TypeVar

from botocore.exceptions import BotoCoreError, ClientError

from config import DeployConfig, PLACEHOLDER_FILES, ZIP_LAMBDA_KEYS

from . import ecr
from .common import LogFn, client_error_code, emit, sha256_b64, sha256_hex

FIXED_ZIP_DATE = (1980, 1, 1, 0, 0, 0)
UPLOAD_STATE_FILE = "extract-image-upload.json"
DEFAULT_ECR_PART_SIZE = 5 * 1024 * 1024
RETRYABLE_ECR_CODES = {
    "ThrottlingException",
    "LimitExceededException",
    "RequestTimeout",
    "RequestTimeoutException",
    "InternalException",
    "ServiceUnavailableException",
}
T = TypeVar("T")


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
    for file_name in PLACEHOLDER_FILES:
        source = config.placeholders_dir / file_name
        if not source.exists():
            raise FileNotFoundError(f"Placeholder image missing: {source}")
        shutil.copy2(source, context_dir / "assets" / "placeholders" / file_name)
    emit(log, f"Staged extract container build context: {context_dir}")
    return context_dir


def _is_retryable_upload_error(exc: Exception) -> bool:
    if isinstance(exc, ClientError):
        response = exc.response or {}
        error_code = client_error_code(exc)
        status = int((response.get("ResponseMetadata") or {}).get("HTTPStatusCode") or 0)
        return error_code in RETRYABLE_ECR_CODES or status >= 500 or status == 429
    return isinstance(exc, (BotoCoreError, TimeoutError, ConnectionError, OSError))


def _call_with_retries(
    fn: Callable[[], T],
    *,
    label: str,
    log: LogFn | None,
    attempts: int = 6,
) -> T:
    delay = 2.0
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except Exception as exc:
            if attempt >= attempts or not _is_retryable_upload_error(exc):
                raise
            emit(
                log,
                f"  {label} failed ({client_error_code(exc)}); retrying in {delay:.0f}s "
                f"(attempt {attempt}/{attempts})",
            )
            time.sleep(delay)
            delay = min(delay * 2, 30.0)
    raise AssertionError("unreachable")


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _save_upload_state(state_path: Path, tag: str, uploads: dict[str, Any]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = state_path.with_suffix(".tmp")
    tmp_path.write_text(
        json.dumps({"tag": tag, "uploads": uploads}, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    tmp_path.replace(state_path)


def _load_upload_state(state_path: Path, tag: str) -> dict[str, Any]:
    if not state_path.exists():
        return {}
    try:
        payload = json.loads(state_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if payload.get("tag") != tag or not isinstance(payload.get("uploads"), dict):
        return {}
    return payload["uploads"]


def _blob_available(ecr_client: Any, repository_name: str, digest: str) -> bool:
    try:
        response = ecr_client.batch_check_layer_availability(
            repositoryName=repository_name, layerDigests=[digest]
        )
    except Exception:
        return False
    for layer in response.get("layers") or []:
        if layer.get("layerDigest") == digest and layer.get("layerAvailability") == "AVAILABLE":
            return True
    return False


def _upload_blob(
    ecr_client: Any,
    repository_name: str,
    digest: str,
    blob_path: Path,
    *,
    tag: str,
    uploads: dict[str, Any],
    state_path: Path,
    log: LogFn | None,
) -> None:
    size = blob_path.stat().st_size
    short = digest.removeprefix("sha256:")[:12]
    actual = _sha256_file(blob_path)
    if digest != f"sha256:{actual}":
        raise RuntimeError(
            f"Blob digest mismatch for {digest}: file hashes to sha256:{actual}"
        )
    if _blob_available(ecr_client, repository_name, digest):
        emit(log, f"  ECR blob exists, skipping: {short} ({size / 1048576:.1f} MiB)")
        uploads.pop(digest, None)
        _save_upload_state(state_path, tag, uploads)
        return

    entry = uploads.get(digest) if isinstance(uploads.get(digest), dict) else {}
    upload_id = str(entry.get("upload_id") or "")
    part_size = int(entry.get("part_size") or DEFAULT_ECR_PART_SIZE)
    offset = int(entry.get("next_byte") or 0)
    if not upload_id or offset > size:
        response = _call_with_retries(
            lambda: ecr_client.initiate_layer_upload(
                repositoryName=repository_name
            ),
            label=f"initiate upload {short}",
            log=log,
        )
        upload_id = str(response["uploadId"])
        part_size = int(response.get("partSize") or DEFAULT_ECR_PART_SIZE)
        offset = 0
        uploads[digest] = {
            "upload_id": upload_id,
            "part_size": part_size,
            "next_byte": 0,
        }
        _save_upload_state(state_path, tag, uploads)
        emit(
            log,
            f"  Uploading ECR blob {short}: {size / 1048576:.1f} MiB "
            f"in {part_size / 1048576:.1f} MiB chunks",
        )
    else:
        emit(
            log,
            f"  Resuming ECR blob {short} at {offset / 1048576:.1f}/"
            f"{size / 1048576:.1f} MiB",
        )

    try:
        with blob_path.open("rb") as handle:
            handle.seek(offset)
            while offset < size:
                chunk = handle.read(part_size)
                if not chunk:
                    break
                first_byte = offset
                last_byte = offset + len(chunk) - 1

                def _send_part(
                    data: bytes = chunk,
                    first: int = first_byte,
                    last: int = last_byte,
                ) -> Any:
                    return ecr_client.upload_layer_part(
                        repositoryName=repository_name,
                        uploadId=upload_id,
                        partFirstByte=first,
                        partLastByte=last,
                        layerPartBlob=data,
                    )

                _call_with_retries(
                    _send_part,
                    label=f"upload {short} bytes {first_byte}-{last_byte}",
                    log=log,
                )
                offset = last_byte + 1
                uploads[digest]["next_byte"] = offset
                _save_upload_state(state_path, tag, uploads)
                emit(
                    log,
                    f"    {short}: {offset / 1048576:.1f}/{size / 1048576:.1f} MiB "
                    f"({offset * 100 / max(size, 1):.0f}%)",
                )

        def _complete() -> Any:
            return ecr_client.complete_layer_upload(
                repositoryName=repository_name,
                uploadId=upload_id,
                layerDigests=[digest],
            )

        try:
            _call_with_retries(_complete, label=f"complete upload {short}", log=log)
        except ClientError as exc:
            if client_error_code(exc) != "LayerAlreadyExistsException":
                raise
    except Exception:
        emit(
            log,
            f"  Upload of {short} paused; progress saved in {state_path} "
            "(re-run apply to resume this blob)",
        )
        raise

    uploads.pop(digest, None)
    _save_upload_state(state_path, tag, uploads)
    emit(log, f"  Uploaded ECR blob {short} ({size / 1048576:.1f} MiB)")


def _extract_oci_image(
    image_uri: str, target_dir: Path, log: LogFn | None
) -> tuple[dict[str, Any], bytes, str, list[str]]:
    """Exports a local Docker image to an OCI layout and reads its manifest."""
    tar_path = target_dir / "image.tar"
    emit(log, f"Exporting local image for ECR API upload: {image_uri}")
    save = subprocess.run(
        ["docker", "save", "-o", str(tar_path), image_uri],
        check=False,
    )
    if save.returncode != 0:
        raise RuntimeError("docker save failed for the extract-frames image")
    extract_dir = target_dir / "oci"
    extract_dir.mkdir(parents=True, exist_ok=True)
    with tarfile.open(tar_path, "r:*") as archive:
        try:
            archive.extractall(extract_dir, filter="data")
        except TypeError:  # Python < 3.12 has no filter kwarg
            archive.extractall(extract_dir)
    tar_path.unlink(missing_ok=True)

    index_path = extract_dir / "index.json"
    if not index_path.exists():
        raise RuntimeError(
            "docker save did not produce an OCI layout (index.json missing); "
            "configure Docker to use the containerd image store"
        )
    index = json.loads(index_path.read_text(encoding="utf-8"))
    manifests = index.get("manifests") or []
    if not manifests:
        raise RuntimeError("docker save OCI index contains no manifests")
    manifest_descriptor = manifests[0]
    manifest_digest = str(manifest_descriptor["digest"])
    manifest_media_type = str(
        manifest_descriptor.get("mediaType")
        or "application/vnd.oci.image.manifest.v1+json"
    )
    manifest_path = (
        extract_dir / "blobs" / "sha256" / manifest_digest.removeprefix("sha256:")
    )
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    config_digest = str((manifest.get("config") or {}).get("digest") or "")
    if not config_digest:
        raise RuntimeError("OCI image manifest has no config digest")
    layer_digests = [
        str(layer["digest"])
        for layer in (manifest.get("layers") or [])
        if isinstance(layer, dict) and layer.get("digest")
    ]
    return (
        {
            "root": extract_dir,
            "config_digest": config_digest,
            "manifest_media_type": manifest_media_type,
            "manifest": manifest,
        },
        manifest_bytes,
        manifest_media_type,
        layer_digests,
    )


def _push_image_via_ecr_api(
    ecr_client: Any,
    config: DeployConfig,
    image_uri: str,
    tag: str,
    log: LogFn | None,
) -> None:
    """Uploads image layers/config in chunks with the ECR API (slow-link safe)."""
    state_path = config.build_dir / UPLOAD_STATE_FILE
    uploads = _load_upload_state(state_path, tag)
    with tempfile.TemporaryDirectory(
        prefix="extract-image-", dir=str(config.build_dir)
    ) as tmp:
        info, manifest_bytes, manifest_media_type, layer_digests = _extract_oci_image(
            image_uri, Path(tmp), log
        )
        root = Path(info["root"])
        config_digest = str(info["config_digest"])

        def _blob_path(digest: str) -> Path:
            return root / "blobs" / "sha256" / digest.removeprefix("sha256:")

        _upload_blob(
            ecr_client,
            config.ecr_repository_name,
            config_digest,
            _blob_path(config_digest),
            tag=tag,
            uploads=uploads,
            state_path=state_path,
            log=log,
        )
        total_layers = len(layer_digests)
        for index, digest in enumerate(layer_digests, start=1):
            emit(log, f"  Layer {index}/{total_layers}: {digest.removeprefix('sha256:')[:12]}")
            _upload_blob(
                ecr_client,
                config.ecr_repository_name,
                digest,
                _blob_path(digest),
                tag=tag,
                uploads=uploads,
                state_path=state_path,
                log=log,
            )

        manifest_text = manifest_bytes.decode("utf-8")
        emit(log, "Registering image manifest in ECR (PutImage)...")
        try:
            _call_with_retries(
                lambda: ecr_client.put_image(
                    repositoryName=config.ecr_repository_name,
                    imageManifest=manifest_text,
                    imageManifestMediaType=manifest_media_type,
                    imageTag=tag,
                ),
                label="put image manifest",
                log=log,
            )
        except ClientError as exc:
            if client_error_code(exc) != "ImageAlreadyExistsException":
                raise
    state_path.unlink(missing_ok=True)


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
    _push_image_via_ecr_api(ecr_client, config, image_uri, tag, log)
    emit(log, f"Pushed extract-frames image: {image_uri}")
    return {"image_tag": tag, "image_uri": image_uri, "built": True}
