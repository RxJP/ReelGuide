import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  ACTIVE_STATUSES,
  STATUS_LABELS,
  type StoredGuideRecord,
} from '../types.js';
import type { GuideRepository } from '../store/types.js';

export interface DynamoGuideStoreOptions {
  tableName: string;
  region?: string;
  client?: DynamoDBDocumentClient;
}

export interface DynamoUpdatePlan {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
}

export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        out[key] = stripUndefined(entry);
      }
    }
    return out as T;
  }
  return value;
}

function encodeIndexBoolean(value: boolean): string {
  return value ? 'true' : 'false';
}

function decodeIndexBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() !== 'false';
  return Boolean(value);
}

/** Maps a stored guide to a DynamoDB item (removing undefined attributes). */
export function toDynamoItem(
  guide: StoredGuideRecord
): Record<string, unknown> {
  const item = stripUndefined(guide) as unknown as Record<string, unknown>;
  // DynamoDB GSI keys cannot be BOOLEAN; store the isPublic index key as S.
  if (typeof item.isPublic === 'boolean') {
    item.isPublic = encodeIndexBoolean(item.isPublic);
  }
  return item;
}

/** Maps a DynamoDB item back to a stored guide record. */
export function fromDynamoItem(
  item: Record<string, unknown> | undefined
): StoredGuideRecord | undefined {
  if (!item || typeof item.id !== 'string' || !item.id) return undefined;
  const guide = stripUndefined(item);
  if ('isPublic' in guide) {
    (guide as unknown as Record<string, unknown>).isPublic =
      decodeIndexBoolean(guide.isPublic);
  }
  return guide as unknown as StoredGuideRecord;
}

/**
 * Builds a dynamic UpdateExpression for a partial guide patch.
 * `undefined` patch values remove the attribute from the item.
 */
export function buildUpdatePlan(
  patch: Partial<StoredGuideRecord>
): DynamoUpdatePlan | null {
  const names: Record<string, string> = { '#pk': 'id' };
  const values: Record<string, unknown> = {};
  const setParts: string[] = [];
  const removeParts: string[] = [];
  let index = 0;

  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id') continue;
    if (value === undefined) {
      const token = `#r${index}`;
      names[token] = key;
      removeParts.push(token);
    } else {
      const nameToken = `#f${index}`;
      const valueToken = `:v${index}`;
      names[nameToken] = key;
      const storedValue =
        key === 'isPublic' && typeof value === 'boolean'
          ? encodeIndexBoolean(value)
          : value;
      values[valueToken] = stripUndefined(storedValue);
      setParts.push(`${nameToken} = ${valueToken}`);
    }
    index += 1;
  }

  if (index === 0) return null;
  const clauses: string[] = [];
  if (setParts.length > 0) clauses.push(`SET ${setParts.join(', ')}`);
  if (removeParts.length > 0) clauses.push(`REMOVE ${removeParts.join(', ')}`);

  return {
    UpdateExpression: clauses.join(' '),
    ExpressionAttributeNames: names,
    ...(setParts.length > 0 ? { ExpressionAttributeValues: values } : {}),
  };
}

function isConditionalCheckFailed(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'ConditionalCheckFailedException'
  );
}

/**
 * DynamoDB repository for guide records.
 * Table: partition key `id` (String); GSIs: ownerId-createdAt-index,
 * isPublic-createdAt-index (for future query-backed listings).
 */
export class DynamoGuideStore implements GuideRepository {
  private readonly client: DynamoDBDocumentClient;

  constructor(private readonly options: DynamoGuideStoreOptions) {
    this.client =
      options.client ??
      DynamoDBDocumentClient.from(
        new DynamoDBClient({ region: options.region }),
        {
          marshallOptions: {
            removeUndefinedValues: true,
          },
        }
      );
  }

  private get tableName(): string {
    return this.options.tableName;
  }

  async list(): Promise<StoredGuideRecord[]> {
    const guides: StoredGuideRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(
        new ScanCommand({
          TableName: this.tableName,
          ExclusiveStartKey: exclusiveStartKey,
        })
      );
      for (const item of result.Items ?? []) {
        const guide = fromDynamoItem(item as Record<string, unknown>);
        if (guide) guides.push(guide);
      }
      exclusiveStartKey = result.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    } while (exclusiveStartKey);
    return guides;
  }

  async get(id: string): Promise<StoredGuideRecord | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { id },
      })
    );
    return fromDynamoItem(
      result.Item as Record<string, unknown> | undefined
    );
  }

  async create(guide: StoredGuideRecord): Promise<void> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: toDynamoItem(guide),
          ConditionExpression: 'attribute_not_exists(#pk)',
          ExpressionAttributeNames: { '#pk': 'id' },
        })
      );
    } catch (error) {
      if (isConditionalCheckFailed(error)) {
        const conflict = new Error(`Guide ${guide.id} already exists`);
        conflict.name = 'GuideAlreadyExists';
        throw conflict;
      }
      throw error;
    }
  }

  async update(
    id: string,
    patch: Partial<StoredGuideRecord>
  ): Promise<StoredGuideRecord | undefined> {
    const plan = buildUpdatePlan(patch);
    if (!plan) {
      return this.get(id);
    }
    try {
      const result = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { id },
          UpdateExpression: plan.UpdateExpression,
          ExpressionAttributeNames: plan.ExpressionAttributeNames,
          ...(plan.ExpressionAttributeValues
            ? { ExpressionAttributeValues: plan.ExpressionAttributeValues }
            : {}),
          ConditionExpression: 'attribute_exists(#pk)',
          ReturnValues: 'ALL_NEW',
        })
      );
      return fromDynamoItem(
        result.Attributes as Record<string, unknown> | undefined
      );
    } catch (error) {
      if (isConditionalCheckFailed(error)) return undefined;
      throw error;
    }
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.client.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { id },
        ReturnValues: 'ALL_OLD',
      })
    );
    return Boolean(result.Attributes);
  }

  async recoverInterrupted(): Promise<number> {
    const guides = await this.list();
    let recovered = 0;
    for (const guide of guides) {
      if (!ACTIVE_STATUSES.includes(guide.status)) continue;
      await this.update(guide.id, {
        status: 'failed',
        statusLabel: STATUS_LABELS.failed,
        errorMessage:
          'Processing was interrupted. Retry to start a new pipeline execution.',
      });
      recovered += 1;
    }
    return recovered;
  }
}
