import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BODY_MAX_LENGTH, SEARCH_MAX_HITS, TITLE_MAX_LENGTH } from '@shared/constants';
import type {
  AssetId,
  CreateEntryInput,
  EntryDocument,
  EntryId,
  EntryList,
  EntryMoment,
  EntryPayload,
  EntrySearchHit,
  EntrySearchOptions,
  EntrySearchResult,
  EntrySummary,
  LocalDate,
  SaveEntryInput,
  SaveEntryResult,
} from '@shared/entry';
import { momentToCreatedAt } from '@shared/entry-moment';
import { extractAssetIds, toExcerpt } from '@shared/markdown-text';
import { AppFailure } from '../app-error';
import { openEnvelope, sealEnvelope } from '../crypto/envelope';
import {
  buildSearchDocument,
  matchDocument,
  parseSearchTerms,
  type SearchDocument,
} from '../search/entry-search';
import type { AssetRepository } from './asset-repository';
import type { VaultFiles } from './vault-files';

const LOAD_CONCURRENCY = 16;
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOCAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidLocalDate(value: string): boolean {
  const match = LOCAL_DATE_REGEX.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const entryPayloadSchema = z
  .object({
    schema: z.literal(1),
    id: z.string().regex(UUID_V4_REGEX),
    localDate: z.string().refine(isValidLocalDate),
    createdAt: z.string().min(1),
    tzOffsetMinutes: z.number().int().min(-840).max(840),
    updatedAt: z.string().min(1),
    revision: z.number().int().positive(),
    deviceId: z.string().min(1),
    deletedAt: z.string().min(1).nullable(),
    title: z.string(),
    body: z.string(),
    // 珍藏只是標記；值不正確時視為沒有珍藏，不能讓整篇日記因此無法讀取
    starred: z.boolean().optional().catch(undefined),
  })
  .passthrough();

type StoredEntryPayload = EntryPayload & Record<string, unknown>;

const KNOWN_PAYLOAD_KEYS = new Set([
  'schema',
  'id',
  'localDate',
  'createdAt',
  'tzOffsetMinutes',
  'updatedAt',
  'revision',
  'deviceId',
  'deletedAt',
  'title',
  'body',
  'starred',
]);

function extractUnknownFields(payload: StoredEntryPayload): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!KNOWN_PAYLOAD_KEYS.has(key)) {
      extra[key] = value;
    }
  }
  return extra;
}

interface IndexedEntry {
  summary: EntrySummary;
  assetIds: Set<AssetId>;
  /** 保留 v2 未知頂層欄位（不含 title/body），讓磁碟暫時拔除時仍可組出完整密文進入佇列（A1）。 */
  unknownFields: Record<string, unknown>;
  /** 只在記憶體；dispose 時隨索引一併捨棄。 */
  search: SearchDocument;
}

function formatLocalDate(date: Date): LocalDate {
  const year = date.getFullYear().toString().padStart(4, '0');
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 某個當地日期時間在這台電腦上的時差；有日光節約時間的地區會隨日期不同。 */
function offsetAt({ localDate, time }: EntryMoment): number {
  return -new Date(`${localDate}T${time}:00`).getTimezoneOffset();
}

function toSummary(payload: EntryPayload, assetIds: ReadonlySet<AssetId>): EntrySummary {
  return {
    id: payload.id,
    localDate: payload.localDate,
    createdAt: payload.createdAt,
    tzOffsetMinutes: payload.tzOffsetMinutes,
    updatedAt: payload.updatedAt,
    revision: payload.revision,
    title: payload.title,
    excerpt: toExcerpt(payload.body),
    firstImageAssetId: assetIds.values().next().value ?? null,
    starred: payload.starred === true,
  };
}

function parseEntryPayload(rawUtf8: string, expectedId: EntryId): StoredEntryPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUtf8);
  } catch {
    throw new AppFailure('DECRYPT_FAILED', 'Entry payload is not valid JSON');
  }

  if (typeof parsed === 'object' && parsed !== null && 'schema' in parsed) {
    const schema = (parsed as { schema?: unknown }).schema;
    if (typeof schema === 'number' && schema > 1) {
      throw new AppFailure('UNSUPPORTED_VERSION', 'Unsupported entry schema version');
    }
  }

  const result = entryPayloadSchema.safeParse(parsed);
  if (!result.success || result.data.id !== expectedId) {
    throw new AppFailure('DECRYPT_FAILED', 'Entry payload validation failed');
  }

  return result.data as StoredEntryPayload;
}

export interface EntryRepositoryOptions {
  vaultFiles: VaultFiles;
  dek: Buffer;
  deviceId: string;
  now?: () => Date;
  assetRepository?: AssetRepository;
}

export class EntryRepository {
  private readonly vaultFiles: VaultFiles;
  private dek: Buffer | null;
  private readonly deviceId: string;
  private readonly now: () => Date;
  private readonly assetRepository?: AssetRepository;
  private readonly index = new Map<EntryId, IndexedEntry>();
  private readonly entryChains = new Map<EntryId, Promise<void>>();
  private unreadableCount = 0;

  constructor(options: EntryRepositoryOptions) {
    this.vaultFiles = options.vaultFiles;
    this.dek = options.dek;
    this.deviceId = options.deviceId;
    this.now = options.now ?? (() => new Date());
    this.assetRepository = options.assetRepository;
  }

  /** 同一篇的 save / delete 整段序列化，避免競態覆寫或刪除後復活。 */
  private serializeEntry<T>(id: EntryId, task: () => Promise<T>): Promise<T> {
    const prev = this.entryChains.get(id) ?? Promise.resolve();
    const run = prev.then(task, task);
    const cleanup = run.then(
      () => undefined,
      () => undefined,
    );
    this.entryChains.set(id, cleanup);
    void cleanup.finally(() => {
      if (this.entryChains.get(id) === cleanup) {
        this.entryChains.delete(id);
      }
    });
    return run;
  }

  private requireDek(): Buffer {
    if (this.dek === null) {
      throw new AppFailure('LOCKED', 'Vault is locked');
    }
    return this.dek;
  }

  private async readAndDecrypt(id: EntryId): Promise<StoredEntryPayload> {
    const dek = this.requireDek();
    const file = await this.vaultFiles.readEntry(id);
    const plaintext = openEnvelope({ kind: 'entry', id, dek, file });
    return parseEntryPayload(plaintext.toString('utf8'), id);
  }

  async load(): Promise<{ unreadableCount: number }> {
    this.requireDek();
    this.index.clear();
    this.unreadableCount = 0;

    const ids = await this.vaultFiles.listEntryIds();
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < ids.length) {
        const id = ids[cursor++]!;
        try {
          const payload = await this.readAndDecrypt(id);
          if (payload.deletedAt !== null) {
            continue;
          }
          this.indexPayload(payload);
        } catch {
          this.unreadableCount += 1;
        }
      }
    };

    const workerCount = Math.min(LOAD_CONCURRENCY, ids.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return { unreadableCount: this.unreadableCount };
  }

  list(): EntryList {
    this.requireDek();
    const entries = Array.from(this.index.values(), (item) => ({ ...item.summary }));
    entries.sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt > b.createdAt ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return {
      entries,
      unreadableCount: this.unreadableCount,
      pendingEntryIds: this.vaultFiles.getPendingEntryIds(),
    };
  }

  /** 每次寫入都經由此處，搜尋索引因此永遠與摘要同步。 */
  private indexPayload(payload: EntryPayload | StoredEntryPayload): EntrySummary {
    const assetIds = new Set(extractAssetIds(payload.body));
    const summary = toSummary(payload, assetIds);
    this.index.set(payload.id, {
      summary,
      assetIds,
      unknownFields: extractUnknownFields(payload as StoredEntryPayload),
      search: buildSearchDocument(payload.title, payload.body),
    });
    return summary;
  }

  search(query: string, options: EntrySearchOptions = {}): EntrySearchResult {
    this.requireDek();
    const terms = parseSearchTerms(query);
    if (terms.length === 0) return { total: 0, hits: [] };

    const matched: Array<{ summary: EntrySummary; hit: EntrySearchHit }> = [];
    for (const { summary, search } of this.index.values()) {
      if (options.starredOnly && !summary.starred) continue;
      const match = matchDocument(search, terms);
      if (match !== null) matched.push({ summary, hit: { id: summary.id, ...match } });
    }
    matched.sort(({ summary: a }, { summary: b }) => {
      if (a.localDate !== b.localDate) return a.localDate > b.localDate ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
    return {
      total: matched.length,
      hits: matched.slice(0, SEARCH_MAX_HITS).map(({ hit }) => hit),
    };
  }

  async get(id: EntryId): Promise<EntryDocument> {
    const payload = await this.readAndDecrypt(id);
    if (payload.deletedAt !== null) {
      throw new AppFailure('NOT_FOUND', 'Entry has been deleted');
    }
    const assetIds = new Set(extractAssetIds(payload.body));
    return {
      ...toSummary(payload, assetIds),
      body: payload.body,
    };
  }

  async create(input: CreateEntryInput): Promise<SaveEntryResult> {
    const dek = this.requireDek();
    if (input.title.length > TITLE_MAX_LENGTH || input.body.length > BODY_MAX_LENGTH) {
      throw new AppFailure('INVALID_INPUT', 'Title or body exceeds maximum length');
    }
    if (input.localDate !== undefined && !isValidLocalDate(input.localDate)) {
      throw new AppFailure('INVALID_INPUT', 'Invalid localDate format');
    }

    const nowDate = this.now();
    const iso = nowDate.toISOString();
    const id = randomUUID();
    const { moment } = input;
    const tzOffsetMinutes = moment ? offsetAt(moment) : -nowDate.getTimezoneOffset();
    const payload: EntryPayload = {
      schema: 1,
      id,
      localDate: moment?.localDate ?? input.localDate ?? formatLocalDate(nowDate),
      createdAt: moment ? momentToCreatedAt(moment, tzOffsetMinutes, iso) : iso,
      tzOffsetMinutes,
      updatedAt: iso,
      revision: 1,
      deviceId: this.deviceId,
      deletedAt: null,
      title: input.title,
      body: input.body,
      ...(input.starred ? { starred: true } : {}),
    };

    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const encrypted = sealEnvelope({ kind: 'entry', id, dek, plaintext });
    const durability = await this.vaultFiles.writeEntry(id, encrypted);

    const summary = this.indexPayload(payload);

    return { entry: { ...summary }, durability };
  }

  async save(input: SaveEntryInput): Promise<SaveEntryResult> {
    if (input.title.length > TITLE_MAX_LENGTH || input.body.length > BODY_MAX_LENGTH) {
      throw new AppFailure('INVALID_INPUT', 'Title or body exceeds maximum length');
    }

    return this.serializeEntry(input.id, async () => {
      const dek = this.requireDek();
      const indexed = this.index.get(input.id);
      if (indexed === undefined) {
        throw new AppFailure('NOT_FOUND', 'Entry not found');
      }
      if (indexed.summary.revision !== input.baseRevision) {
        throw new AppFailure('REVISION_CONFLICT', 'Entry revision conflict');
      }

      // 讀出既有檔案以原樣保留 v2 未知頂層欄位；若外接硬碟暫時拔除（NOT_FOUND/IO_ERROR），
      // 改用索引中繼資料與已保留的未知欄位組出 payload，讓 writeEntry 進入密文重試佇列（A1/A14）。
      let existing: StoredEntryPayload;
      try {
        existing = await this.readAndDecrypt(input.id);
      } catch (err) {
        if (err instanceof AppFailure && (err.code === 'NOT_FOUND' || err.code === 'IO_ERROR')) {
          existing = {
            ...indexed.unknownFields,
            schema: 1,
            id: indexed.summary.id,
            localDate: indexed.summary.localDate,
            createdAt: indexed.summary.createdAt,
            tzOffsetMinutes: indexed.summary.tzOffsetMinutes,
            updatedAt: indexed.summary.updatedAt,
            revision: indexed.summary.revision,
            deviceId: this.deviceId,
            deletedAt: null,
            title: '',
            body: '',
            ...(indexed.summary.starred ? { starred: true } : {}),
          };
        } else {
          throw err;
        }
      }
      // 必須在 try 之外檢查：tombstone 的 NOT_FOUND 不是讀檔失敗，不得走退回路徑而讓日記復活
      if (existing.deletedAt !== null) {
        throw new AppFailure('NOT_FOUND', 'Entry has been deleted');
      }
      if (existing.revision !== input.baseRevision) {
        throw new AppFailure('REVISION_CONFLICT', 'Entry revision conflict');
      }

      const { starred: wasStarred, ...rest } = existing;
      const nextPayload: StoredEntryPayload = {
        ...rest,
        ...((input.starred ?? wasStarred) ? { starred: true } : {}),
        ...(input.moment
          ? {
              localDate: input.moment.localDate,
              createdAt: momentToCreatedAt(
                input.moment,
                existing.tzOffsetMinutes,
                existing.createdAt,
              ),
            }
          : {}),
        updatedAt: this.now().toISOString(),
        revision: existing.revision + 1,
        deviceId: this.deviceId,
        title: input.title,
        body: input.body,
      };

      const plaintext = Buffer.from(JSON.stringify(nextPayload), 'utf8');
      const encrypted = sealEnvelope({ kind: 'entry', id: input.id, dek, plaintext });
      const durability = await this.vaultFiles.writeEntry(input.id, encrypted);

      const summary = this.indexPayload(nextPayload);

      return { entry: { ...summary }, durability };
    });
  }

  async delete(id: EntryId): Promise<void> {
    return this.serializeEntry(id, async () => {
      const dek = this.requireDek();
      const indexed = this.index.get(id);
      if (indexed === undefined) {
        throw new AppFailure('NOT_FOUND', 'Entry not found');
      }

      const nowIso = this.now().toISOString();
      // Tombstone：清除 title、body 與所有未知欄位（CRYPTO_STORAGE §5.3）
      const tombstone: EntryPayload = {
        schema: 1,
        id,
        localDate: indexed.summary.localDate,
        createdAt: indexed.summary.createdAt,
        tzOffsetMinutes: indexed.summary.tzOffsetMinutes,
        updatedAt: nowIso,
        revision: indexed.summary.revision + 1,
        deviceId: this.deviceId,
        deletedAt: nowIso,
        title: '',
        body: '',
      };

      const plaintext = Buffer.from(JSON.stringify(tombstone), 'utf8');
      const encrypted = sealEnvelope({ kind: 'entry', id, dek, plaintext });
      const durability = await this.vaultFiles.writeEntry(id, encrypted);

      const candidateAssetIds = indexed.assetIds;
      this.index.delete(id);

      // unreadableCount > 0 時無法得知讀不到的日記是否引用這些圖片，留待孤兒清理
      if (
        durability === 'disk' &&
        this.unreadableCount === 0 &&
        this.assetRepository &&
        candidateAssetIds.size > 0
      ) {
        const stillReferenced = this.getAllReferencedAssetIds();
        for (const assetId of candidateAssetIds) {
          if (!stillReferenced.has(assetId)) {
            try {
              await this.assetRepository.delete(assetId);
            } catch {
              // 日記已刪除，圖片刪除失敗不應讓 delete 回報失敗，留待孤兒清理
            }
          }
        }
      }
    });
  }

  getAllReferencedAssetIds(): Set<AssetId> {
    const referenced = new Set<AssetId>();
    for (const item of this.index.values()) {
      for (const id of item.assetIds) {
        referenced.add(id);
      }
    }
    return referenced;
  }

  getUnreadableCount(): number {
    return this.unreadableCount;
  }

  dispose(): void {
    this.index.clear();
    this.unreadableCount = 0;
    this.dek = null;
  }
}
