import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { GuideRepository } from './types.js';
import {
  ACTIVE_STATUSES,
  STATUS_LABELS,
  type StoredGuideRecord,
} from '../types.js';

/**
 * File-backed JSON repository for local development.
 * Swap for a DynamoDB implementation when deploying to AWS.
 */
export class JsonGuideStore implements GuideRepository {
  private readonly guides = new Map<string, StoredGuideRecord>();

  constructor(private readonly filePath: string) {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { id?: unknown }).id === 'string'
        ) {
          const guide = item as StoredGuideRecord;
          this.guides.set(guide.id, guide);
        }
      }
    } catch (error) {
      console.warn(
        `[store] Could not read ${this.filePath}; starting with an empty store.`,
        error
      );
    }
  }

  private persist(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify([...this.guides.values()], null, 2));
    renameSync(tempPath, this.filePath);
  }

  async list(): Promise<StoredGuideRecord[]> {
    return [...this.guides.values()];
  }

  async get(id: string): Promise<StoredGuideRecord | undefined> {
    return this.guides.get(id);
  }

  async create(guide: StoredGuideRecord): Promise<void> {
    this.guides.set(guide.id, guide);
    this.persist();
  }

  async update(
    id: string,
    patch: Partial<StoredGuideRecord>
  ): Promise<StoredGuideRecord | undefined> {
    const current = this.guides.get(id);
    if (!current) return undefined;
    const updated: StoredGuideRecord = { ...current, ...patch };
    this.guides.set(id, updated);
    this.persist();
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    const existed = this.guides.delete(id);
    if (existed) this.persist();
    return existed;
  }

  async recoverInterrupted(): Promise<number> {
    let recovered = 0;
    for (const [id, guide] of this.guides) {
      if (ACTIVE_STATUSES.includes(guide.status)) {
        this.guides.set(id, {
          ...guide,
          status: 'failed',
          statusLabel: STATUS_LABELS.failed,
          errorMessage:
            'Processing was interrupted by a local server restart. Retry to resume.',
        });
        recovered += 1;
      }
    }
    if (recovered > 0) this.persist();
    return recovered;
  }
}
