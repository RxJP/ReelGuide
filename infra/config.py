"""Configuration, naming, and state helpers for the ReelGuide AWS stack."""

from __future__ import annotations

import json
import os
import re
import tempfile
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

PROJECT = "reelguide"
STATE_VERSION = 1
STAGE_PATTERN = re.compile(r"^[a-z][a-z0-9-]{0,15}$")
REGION_PATTERN = re.compile(r"^[a-z]{2}(?:-gov)?-[a-z]+-\d$")
ACCOUNT_PATTERN = re.compile(r"^\d{12}$")

LAMBDA_KEYS = (
    "api",
    "transcribe",
    "plan",
    "extract",
    "generate",
    "finalize",
    "fail",
)
ZIP_LAMBDA_KEYS = tuple(key for key in LAMBDA_KEYS if key != "extract")
LAMBDA_SUFFIXES = {
    "api": "api",
    "transcribe": "transcribe",
    "plan": "plan-moments",
    "extract": "extract-frames",
    "generate": "generate",
    "finalize": "finalize",
    "fail": "fail",
}
LAMBDA_ENTRY_FILES = {
    "api": "src/aws/lambda/api.ts",
    "transcribe": "src/aws/lambda/transcribe.ts",
    "plan": "src/aws/lambda/plan-moments.ts",
    "extract": "src/aws/lambda/extract-frames.ts",
    "generate": "src/aws/lambda/generate.ts",
    "finalize": "src/aws/lambda/finalize.ts",
    "fail": "src/aws/lambda/fail.ts",
}
PLACEHOLDER_FILES = ("cookbook.jpg", "leetcode.jpg", "tutorial.jpg")

AMPLIFY_REPOSITORY_URL = "https://github.com/RxJP/ReelGuide"
AMPLIFY_BRANCH = "main"
AMPLIFY_FRAMEWORK = "Next.js - SSR"
AMPLIFY_APP_ROOT = "frontend"
AMPLIFY_TOKEN_ENV = "AMPLIFY_GITHUB_TOKEN"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _env_int(env: Mapping[str, str], name: str, default: int) -> int:
    raw = str(env.get(name, "")).strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer (got {raw!r})") from exc
    if value <= 0:
        raise ValueError(f"{name} must be positive (got {raw!r})")
    return value


def _env_list(env: Mapping[str, str], name: str, default: list[str]) -> list[str]:
    raw = str(env.get(name, "")).strip()
    if not raw:
        return list(default)
    seen: set[str] = set()
    values: list[str] = []
    for item in raw.split(","):
        origin = item.strip().rstrip("/")
        if not origin or origin in seen:
            continue
        if not origin.startswith(("http://", "https://")):
            raise ValueError(
                f"{name} entries must be http(s) origins (got {origin!r})"
            )
        seen.add(origin)
        values.append(origin)
    if not values:
        raise ValueError(f"{name} must contain at least one origin")
    return values


@dataclass(frozen=True)
class DeployConfig:
    stage: str
    region: str
    account_id: str
    repo_root: Path = field(default_factory=lambda: Path(__file__).resolve().parent.parent)

    # Naming
    prefix: str = ""
    guides_table: str = ""
    raw_bucket: str = ""
    assets_bucket: str = ""
    user_pool_name: str = ""
    spa_client_name: str = ""
    http_api_name: str = ""
    state_machine_name: str = ""
    ecr_repository_name: str = ""
    api_role_name: str = ""
    pipeline_role_name: str = ""
    sfn_role_name: str = ""
    amplify_app_name: str = ""
    amplify_role_name: str = ""
    lambda_names: dict[str, str] = field(default_factory=dict)

    # Runtime settings
    frontend_origins: tuple[str, ...] = ("http://localhost:3000",)
    bedrock_plan_model_id: str = "qwen.qwen3-coder-next"
    bedrock_vision_model_id: str = "qwen.qwen3-vl-235b-a22b-instruct"
    bedrock_max_tokens: int = 2500
    transcribe_provider: str = "aws"
    transcribe_poll_interval_ms: int = 3000
    transcribe_max_polls: int = 100
    plan_max_moments: int = 8
    max_extract_frames: int = 10
    upload_url_ttl_seconds: int = 900
    log_retention_days: int = 14
    sfn_log_level: str = "ERROR"

    def __post_init__(self) -> None:
        if not STAGE_PATTERN.match(self.stage):
            raise ValueError(
                "stage must match ^[a-z][a-z0-9-]{0,15}$ (lowercase, max 16 chars)"
            )
        if not REGION_PATTERN.match(self.region):
            raise ValueError(f"Invalid AWS region: {self.region!r}")
        if not ACCOUNT_PATTERN.match(self.account_id):
            raise ValueError(f"Invalid AWS account id: {self.account_id!r}")

        prefix = f"{PROJECT}-{self.stage}"
        lambda_names = {key: f"{prefix}-{LAMBDA_SUFFIXES[key]}" for key in LAMBDA_KEYS}
        object.__setattr__(self, "prefix", prefix)
        object.__setattr__(self, "guides_table", f"{prefix}-guides")
        object.__setattr__(self, "raw_bucket", f"{prefix}-raw-{self.account_id}")
        object.__setattr__(self, "assets_bucket", f"{prefix}-assets-{self.account_id}")
        object.__setattr__(self, "user_pool_name", f"{prefix}-users")
        object.__setattr__(self, "spa_client_name", f"{prefix}-spa")
        object.__setattr__(self, "http_api_name", f"{prefix}-api")
        object.__setattr__(self, "state_machine_name", f"{prefix}-pipeline")
        object.__setattr__(self, "ecr_repository_name", f"{prefix}-extract")
        object.__setattr__(self, "api_role_name", f"{prefix}-api-role")
        object.__setattr__(self, "pipeline_role_name", f"{prefix}-pipeline-role")
        object.__setattr__(self, "sfn_role_name", f"{prefix}-sfn-role")
        object.__setattr__(self, "amplify_app_name", f"{prefix}-web")
        object.__setattr__(self, "amplify_role_name", f"{prefix}-amplify-role")
        object.__setattr__(self, "lambda_names", lambda_names)

        # Basic safety checks for generated AWS names.
        for bucket in (self.raw_bucket, self.assets_bucket):
            if not (3 <= len(bucket) <= 63):
                raise ValueError(f"Bucket name out of length bounds: {bucket!r}")
        if len(self.state_machine_name) > 80:
            raise ValueError("State machine name is too long")
        if not (1 <= len(self.ecr_repository_name) <= 256):
            raise ValueError("Invalid ECR repository name")

    # --- Paths -------------------------------------------------------------
    @property
    def infra_dir(self) -> Path:
        return self.repo_root / "infra"

    @property
    def backend_dir(self) -> Path:
        return self.repo_root / "backend"

    @property
    def build_dir(self) -> Path:
        return self.infra_dir / ".build"

    @property
    def state_file(self) -> Path:
        return self.infra_dir / f".state.{self.stage}.json"

    @property
    def asl_template(self) -> Path:
        return self.backend_dir / "src" / "aws" / "state-machine.asl.json"

    @property
    def placeholders_dir(self) -> Path:
        return self.backend_dir / "assets" / "placeholders"

    @property
    def dockerfile(self) -> Path:
        return self.infra_dir / "lambdas" / "Dockerfile.extract"

    @property
    def build_script(self) -> Path:
        return self.infra_dir / "lambdas" / "build.mjs"

    # --- Derived ARNs / names ---------------------------------------------
    def lambda_arn(self, key: str) -> str:
        name = self.lambda_names[key]
        return f"arn:aws:lambda:{self.region}:{self.account_id}:function:{name}"

    def lambda_log_group(self, key: str) -> str:
        return f"/aws/lambda/{self.lambda_names[key]}"

    @property
    def sfn_log_group(self) -> str:
        """CloudWatch log group used as the state machine logging destination."""
        return f"/aws/vendedlogs/states/{self.state_machine_name}"

    @property
    def state_machine_arn(self) -> str:
        return (
            f"arn:aws:states:{self.region}:{self.account_id}"
            f":stateMachine:{self.state_machine_name}"
        )

    @property
    def table_arn(self) -> str:
        return (
            f"arn:aws:dynamodb:{self.region}:{self.account_id}"
            f":table/{self.guides_table}"
        )

    @property
    def raw_bucket_arn(self) -> str:
        return f"arn:aws:s3:::{self.raw_bucket}"

    @property
    def assets_bucket_arn(self) -> str:
        return f"arn:aws:s3:::{self.assets_bucket}"

    @property
    def s3_assets_base_url(self) -> str:
        """Direct S3 REST base URL for stored asset objects."""
        return (
            f"https://{self.assets_bucket}.s3.{self.region}.amazonaws.com"
        )

    @property
    def log_group_arn(self) -> str:
        """State machine logging destination ARN (Step Functions requires :*)."""
        return (
            f"arn:aws:logs:{self.region}:{self.account_id}"
            f":log-group:{self.sfn_log_group}:*"
        )

    def log_group_names(self) -> dict[str, str]:
        names = {key: self.lambda_log_group(key) for key in LAMBDA_KEYS}
        names["state_machine"] = self.sfn_log_group
        return names

    def tags(self) -> list[dict[str, str]]:
        return [
            {"Key": "Project", "Value": PROJECT},
            {"Key": "Stage", "Value": self.stage},
            {"Key": "ManagedBy", "Value": "reelguide-infra"},
        ]

    def tag_dict(self) -> dict[str, str]:
        return {item["Key"]: item["Value"] for item in self.tags()}

    def sfn_tags(self) -> list[dict[str, str]]:
        return [
            {"key": "Project", "value": PROJECT},
            {"key": "Stage", "value": self.stage},
            {"key": "ManagedBy", "value": "reelguide-infra"},
        ]


def build_config(
    stage: str | None = None,
    region: str | None = None,
    account_id: str | None = None,
    env: Mapping[str, str] | None = None,
    repo_root: Path | None = None,
) -> DeployConfig:
    """Builds a immutable deploy config from arguments/env without AWS calls."""
    env = os.environ if env is None else env
    resolved_stage = (
        (stage or str(env.get("REELGUIDE_STAGE", "")).strip() or "dev")
        .lower()
    )
    resolved_region = (
        region
        or str(env.get("AWS_REGION", "")).strip()
        or str(env.get("AWS_DEFAULT_REGION", "")).strip()
        or "us-east-1"
    )
    if not STAGE_PATTERN.match(resolved_stage):
        raise ValueError(
            "stage must match ^[a-z][a-z0-9-]{0,15}$ (lowercase, max 16 chars)"
        )
    if not REGION_PATTERN.match(resolved_region):
        raise ValueError(f"Invalid AWS region: {resolved_region!r}")

    resolved_account = (
        account_id
        or str(env.get("AWS_ACCOUNT_ID", "")).strip()
        or "000000000000"
    )
    if not ACCOUNT_PATTERN.match(resolved_account):
        raise ValueError(f"Invalid AWS account id: {resolved_account!r}")

    transcribe_provider = str(
        env.get("TRANSCRIBE_PROVIDER", "") or "aws"
    ).strip().lower()
    if transcribe_provider not in ("fixture", "aws"):
        raise ValueError("TRANSCRIBE_PROVIDER must be 'fixture' or 'aws'")

    default_origins = ["http://localhost:3000", "http://127.0.0.1:3000"]
    frontend_origins = tuple(
        _env_list(env, "FRONTEND_ORIGINS", default_origins)
    )

    sfn_log_level = str(env.get("SFN_LOG_LEVEL", "") or "ERROR").strip().upper()
    if sfn_log_level not in ("ALL", "ERROR", "OFF"):
        raise ValueError("SFN_LOG_LEVEL must be ALL, ERROR, or OFF")

    return DeployConfig(
        stage=resolved_stage,
        region=resolved_region,
        account_id=resolved_account,
        repo_root=Path(repo_root).resolve()
        if repo_root is not None
        else Path(__file__).resolve().parent.parent,
        frontend_origins=frontend_origins,
        bedrock_plan_model_id=str(
            env.get("BEDROCK_PLAN_MODEL_ID", "") or "qwen.qwen3-coder-next"
        ).strip(),
        bedrock_vision_model_id=str(
            env.get("BEDROCK_VISION_MODEL_ID", "")
            or "qwen.qwen3-vl-235b-a22b-instruct"
        ).strip(),
        bedrock_max_tokens=_env_int(env, "BEDROCK_MAX_TOKENS", 2500),
        transcribe_provider=transcribe_provider,
        transcribe_poll_interval_ms=_env_int(
            env, "TRANSCRIBE_POLL_INTERVAL_MS", 3000
        ),
        transcribe_max_polls=_env_int(env, "TRANSCRIBE_MAX_POLLS", 100),
        plan_max_moments=_env_int(env, "PLAN_MAX_MOMENTS", 8),
        max_extract_frames=_env_int(env, "MAX_EXTRACT_FRAMES", 10),
        upload_url_ttl_seconds=_env_int(env, "UPLOAD_URL_TTL_SECONDS", 900),
        log_retention_days=_env_int(env, "LOG_RETENTION_DAYS", 14),
        sfn_log_level=sfn_log_level,
    )


def resolve_account_id(session: Any, env: Mapping[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    override = str(env.get("AWS_ACCOUNT_ID", "")).strip()
    if override:
        if not ACCOUNT_PATTERN.match(override):
            raise ValueError(f"Invalid AWS_ACCOUNT_ID: {override!r}")
        return override
    identity = session.client("sts").get_caller_identity()
    account = str(identity.get("Account", "")).strip()
    if not ACCOUNT_PATTERN.match(account):
        raise RuntimeError("Could not resolve a 12-digit AWS account id via STS")
    return account


def initial_state(config: DeployConfig) -> dict[str, Any]:
    return {
        "version": STATE_VERSION,
        "project": PROJECT,
        "stage": config.stage,
        "region": config.region,
        "account_id": config.account_id,
        "updated_at": utc_now_iso(),
        "resources": {},
        "outputs": {},
    }


def load_state(config: DeployConfig) -> dict[str, Any] | None:
    path = config.state_file
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Could not read state file {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"State file {path} is not a JSON object")
    if data.get("stage") != config.stage:
        raise RuntimeError(
            f"State file {path} belongs to stage {data.get('stage')!r}, not {config.stage!r}"
        )
    data.setdefault("resources", {})
    data.setdefault("outputs", {})
    return data


def save_state(config: DeployConfig, state: dict[str, Any]) -> None:
    """Atomically writes the stage state file (best-effort chmod 0600)."""
    path = config.state_file
    path.parent.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = utc_now_iso()
    payload = json.dumps(state, indent=2, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".state.{config.stage}.",
        suffix=".tmp",
        dir=str(path.parent),
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.chmod(tmp_name, 0o600)
        except OSError:
            pass
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def delete_state(config: DeployConfig) -> None:
    try:
        config.state_file.unlink()
    except FileNotFoundError:
        pass


def merge_persisted_frontend_origin(
    config: DeployConfig, state: Mapping[str, Any] | None
) -> DeployConfig:
    """Adds the persisted Amplify frontend origin to the CORS allow-list.

    The Amplify URL lives in `resources.amplify.frontend_url` (and is mirrored
    to `outputs.frontendUrl`). Merging it here keeps future backend applies from
    dropping the production origin even when FRONTEND_ORIGINS is not set.
    """
    if not state:
        return config
    candidates: list[str] = []
    amplify = (state.get("resources") or {}).get("amplify") or {}
    if isinstance(amplify, dict) and amplify.get("frontend_url"):
        candidates.append(str(amplify["frontend_url"]))
    outputs = state.get("outputs") or {}
    if isinstance(outputs, dict) and outputs.get("frontendUrl"):
        candidates.append(str(outputs["frontendUrl"]))
    merged = list(config.frontend_origins)
    for raw in candidates:
        origin = raw.strip().rstrip("/")
        if not origin.startswith(("http://", "https://")):
            continue
        if origin not in merged:
            merged.append(origin)
    if tuple(merged) == config.frontend_origins:
        return config
    return replace(config, frontend_origins=tuple(merged))
