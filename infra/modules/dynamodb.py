"""DynamoDB guides table provisioning and cleanup."""
from __future__ import annotations

import time
from typing import Any

from config import DeployConfig

from .common import LogFn, emit, is_not_found

GSI_DEFINITIONS = (
    {
        "IndexName": "ownerId-createdAt-index",
        "KeySchema": [
            {"AttributeName": "ownerId", "KeyType": "HASH"},
            {"AttributeName": "createdAt", "KeyType": "RANGE"},
        ],
        "Projection": {"ProjectionType": "ALL"},
    },
    {
        "IndexName": "isPublic-createdAt-index",
        "KeySchema": [
            {"AttributeName": "isPublic", "KeyType": "HASH"},
            {"AttributeName": "createdAt", "KeyType": "RANGE"},
        ],
        "Projection": {"ProjectionType": "ALL"},
    },
)


def _describe(client: Any, table_name: str) -> dict[str, Any] | None:
    try:
        return client.describe_table(TableName=table_name).get("Table")
    except Exception as exc:
        if is_not_found(exc, {"ResourceNotFoundException"}):
            return None
        raise


def _wait_active(
    client: Any, table_name: str, *, timeout: float = 600.0
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    last_state: tuple[Any, list[Any]] | None = None
    while True:
        table = _describe(client, table_name)
        if table:
            status = table.get("TableStatus")
            index_statuses = [
                index.get("IndexStatus")
                for index in (table.get("GlobalSecondaryIndexes") or [])
            ]
            last_state = (status, index_statuses)
            if status == "ACTIVE" and all(
                item == "ACTIVE" for item in index_statuses
            ):
                return table
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"Timed out waiting for DynamoDB table {table_name} to become ACTIVE "
                f"(last state: {last_state})"
            )
        time.sleep(3)


def _attribute_definitions_for_index(definition: dict[str, Any]) -> list[dict[str, str]]:
    types = {"ownerId": "S", "createdAt": "S", "isPublic": "S"}
    names: list[str] = []
    for key in definition.get("KeySchema", []):
        name = str(key["AttributeName"])
        if name not in names:
            names.append(name)
    return [
        {"AttributeName": name, "AttributeType": types[name]} for name in names
    ]


def ensure_table(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> dict[str, Any]:
    table = _describe(client, config.guides_table)
    if table is None:
        emit(log, f"Creating DynamoDB table: {config.guides_table}")
        client.create_table(
            TableName=config.guides_table,
            AttributeDefinitions=[
                {"AttributeName": "id", "AttributeType": "S"},
                {"AttributeName": "ownerId", "AttributeType": "S"},
                {"AttributeName": "createdAt", "AttributeType": "S"},
                {"AttributeName": "isPublic", "AttributeType": "S"},
            ],
            KeySchema=[{"AttributeName": "id", "KeyType": "HASH"}],
            GlobalSecondaryIndexes=[dict(item) for item in GSI_DEFINITIONS],
            BillingMode="PAY_PER_REQUEST",
            Tags=config.tags(),
        )
        table = _wait_active(client, config.guides_table)
    else:
        emit(log, f"DynamoDB table exists: {config.guides_table}")
        if table.get("TableStatus") != "ACTIVE":
            table = _wait_active(client, config.guides_table)
        existing_indexes = {
            index.get("IndexName")
            for index in table.get("GlobalSecondaryIndexes", []) or []
        }
        missing = [
            definition
            for definition in GSI_DEFINITIONS
            if definition["IndexName"] not in existing_indexes
        ]
        # DynamoDB allows creating only one GSI per UpdateTable call.
        for definition in missing:
            emit(log, f"Adding missing GSI: {definition['IndexName']}")
            client.update_table(
                TableName=config.guides_table,
                AttributeDefinitions=_attribute_definitions_for_index(definition),
                GlobalSecondaryIndexUpdates=[
                    {"Create": dict(definition)}
                ],
            )
            table = _wait_active(client, config.guides_table)

    table_arn = str(table.get("TableArn") or config.table_arn)
    try:
        client.tag_resource(ResourceArn=table_arn, Tags=config.tags())
    except Exception as exc:  # pragma: no cover - tagging is best effort
        emit(log, f"  (could not tag DynamoDB table: {exc})")
    return {
        "table_name": config.guides_table,
        "table_arn": table_arn,
        "table_status": table.get("TableStatus"),
        "gsis": [item["IndexName"] for item in GSI_DEFINITIONS],
    }


def delete_table(
    client: Any, config: DeployConfig, log: LogFn | None = None
) -> None:
    table = _describe(client, config.guides_table)
    if table is None:
        emit(log, f"DynamoDB table already gone: {config.guides_table}")
        return
    if table.get("DeletionProtectionEnabled"):
        client.update_table(
            TableName=config.guides_table,
            DeletionProtectionEnabled=False,
        )
        _wait_active(client, config.guides_table)
    emit(log, f"Deleting DynamoDB table: {config.guides_table}")
    try:
        client.delete_table(TableName=config.guides_table)
    except Exception as exc:
        if not is_not_found(exc, {"ResourceNotFoundException"}):
            raise
        return
    waiter = client.get_waiter("table_not_exists")
    waiter.wait(
        TableName=config.guides_table,
        WaiterConfig={"Delay": 3, "MaxAttempts": 80},
    )
    emit(log, f"Deleted DynamoDB table: {config.guides_table}")
