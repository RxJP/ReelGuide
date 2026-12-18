"""Small shared helpers for ReelGuide AWS modules."""
from __future__ import annotations

import base64
import hashlib
import json
import time
from typing import Any, Callable, Iterable, Iterator, TypeVar

T = TypeVar("T")

LogFn = Callable[[str], None]


def emit(log: LogFn | None, message: str) -> None:
    if log is not None:
        log(message)


def client_error_code(exc: Exception) -> str:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        error = response.get("Error")
        if isinstance(error, dict) and isinstance(error.get("Code"), str):
            return error["Code"]
    return type(exc).__name__


def is_not_found(exc: Exception, codes: Iterable[str] | None = None) -> bool:
    code = client_error_code(exc)
    if codes is not None:
        return code in set(codes)
    return code in {
        "NoSuchEntity",
        "NotFound",
        "NoSuchBucket",
        "NoSuchKey",
        "NoSuchDistribution",
        "NoSuchOriginAccessControl",
        "NoSuchOriginAccessControlConfig",
        "ResourceNotFoundException",
        "ResourceNotFound",
        "StateMachineDoesNotExist",
        "RepositoryNotFoundException",
        "404",
    }


def chunks(items: list[T], size: int) -> Iterator[list[T]]:
    for index in range(0, len(items), size):
        yield items[index : index + size]


def sha256_hex(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def sha256_b64(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return base64.b64encode(hashlib.sha256(data).digest()).decode("ascii")


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def wait_until(
    description: str,
    predicate: Callable[[], T | None],
    *,
    timeout: float = 300.0,
    interval: float = 3.0,
    log: LogFn | None = None,
) -> T:
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    while True:
        try:
            value = predicate()
            if value is not None:
                return value
            last_error = None
        except Exception as exc:  # pragma: no cover - defensive polling
            last_error = exc
        if time.monotonic() >= deadline:
            suffix = f" (last error: {last_error})" if last_error else ""
            raise TimeoutError(f"Timed out waiting for {description}{suffix}")
        time.sleep(interval)


def paginate(
    call: Callable[..., dict[str, Any]],
    result_key: str,
    *,
    token_param: str = "NextToken",
    token_field: str = "NextToken",
    **kwargs: Any,
) -> Iterator[Any]:
    """Iterates pages of a boto3 list operation that uses NextToken/pagination."""
    token: str | None = None
    while True:
        params = dict(kwargs)
        if token:
            params[token_param] = token
        response = call(**params)
        for item in response.get(result_key, []) or []:
            yield item
        token = response.get(token_field)
        if not token:
            break
