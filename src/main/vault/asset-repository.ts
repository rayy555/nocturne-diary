import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ASSET_HOST,
  ASSET_SCHEME,
  IMAGE_MAX_EDGE_PX,
  IMAGE_MAX_OUTPUT_BYTES,
} from '@shared/constants';
import type { AssetId, AssetMeta, ImportedImage, ImportImageInput } from '@shared/entry';
import { AppFailure } from '../app-error';
import { openEnvelope, sealEnvelope } from '../crypto/envelope';
import type { VaultFiles } from './vault-files';
import { inspectWebp } from './webp-inspect';

const MAX_ASSET_META_JSON_BYTES = 4096;
const ORPHAN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const assetMetaSchema = z.strictObject({
  schema: z.literal(1),
  id: z.string().regex(UUID_V4_REGEX),
  mime: z.literal('image/webp'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  createdAt: z.string().min(1),
});

export interface AssetRepositoryOptions {
  vaultFiles: VaultFiles;
  dek: Buffer;
  now?: () => Date;
}

export class AssetRepository {
  private readonly vaultFiles: VaultFiles;
  private dek: Buffer | null;
  private readonly now: () => Date;

  constructor(options: AssetRepositoryOptions) {
    this.vaultFiles = options.vaultFiles;
    this.dek = options.dek;
    this.now = options.now ?? (() => new Date());
  }

  private requireDek(): Buffer {
    if (this.dek === null) {
      throw new AppFailure('LOCKED', 'Vault is locked');
    }
    return this.dek;
  }

  async importImage(input: ImportImageInput): Promise<ImportedImage> {
    const dek = this.requireDek();
    if (input.webp.byteLength > IMAGE_MAX_OUTPUT_BYTES) {
      throw new AppFailure('IMAGE_TOO_LARGE', 'Image exceeds maximum allowed size');
    }

    const info = inspectWebp(input.webp);
    if (info.hasExif || info.hasXmp) {
      throw new AppFailure('IMAGE_INVALID', 'Image must not contain EXIF or XMP metadata');
    }
    if (info.width !== input.width || info.height !== input.height) {
      throw new AppFailure('IMAGE_INVALID', 'Declared image dimensions do not match bitstream');
    }
    if (info.width > IMAGE_MAX_EDGE_PX || info.height > IMAGE_MAX_EDGE_PX) {
      throw new AppFailure('IMAGE_INVALID', 'Image dimensions exceed maximum allowed edge');
    }

    const id = randomUUID();
    const meta: AssetMeta = {
      schema: 1,
      id,
      mime: 'image/webp',
      width: info.width,
      height: info.height,
      createdAt: this.now().toISOString(),
    };

    const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8');
    if (metaBytes.length > MAX_ASSET_META_JSON_BYTES) {
      throw new AppFailure('INTERNAL', 'Asset metadata exceeds limit');
    }
    const lenPrefix = Buffer.allocUnsafe(4);
    lenPrefix.writeUInt32BE(metaBytes.length, 0);
    const plaintext = Buffer.concat([lenPrefix, metaBytes, Buffer.from(input.webp)]);

    const encrypted = sealEnvelope({ kind: 'asset', id, dek, plaintext });
    await this.vaultFiles.writeAsset(id, encrypted);

    return {
      id,
      url: `${ASSET_SCHEME}://${ASSET_HOST}/${id}`,
    };
  }

  async read(id: AssetId): Promise<{ meta: AssetMeta; webp: Buffer }> {
    const dek = this.requireDek();
    const file = await this.vaultFiles.readAsset(id);
    const plaintext = openEnvelope({ kind: 'asset', id, dek, file });

    if (plaintext.length < 4) {
      throw new AppFailure('DECRYPT_FAILED', 'Asset payload too short');
    }
    const jsonLen = plaintext.readUInt32BE(0);
    if (jsonLen === 0 || jsonLen > MAX_ASSET_META_JSON_BYTES || 4 + jsonLen > plaintext.length) {
      throw new AppFailure('DECRYPT_FAILED', 'Invalid asset metadata length');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.subarray(4, 4 + jsonLen).toString('utf8'));
    } catch {
      throw new AppFailure('DECRYPT_FAILED', 'Asset metadata is not valid JSON');
    }

    const result = assetMetaSchema.safeParse(parsed);
    if (!result.success || result.data.id !== id) {
      throw new AppFailure('DECRYPT_FAILED', 'Asset metadata validation failed');
    }

    const webp = Buffer.from(plaintext.subarray(4 + jsonLen));
    return { meta: result.data, webp };
  }

  async delete(id: AssetId): Promise<void> {
    await this.vaultFiles.deleteAsset(id);
  }

  /**
   * 清理孤兒圖片（CRYPTO_STORAGE §5.4）：
   * 必須同時滿足：無任何日記引用、修改時間超過 7 天、unreadableCount === 0。
   */
  async removeUnreferenced(
    referencedIds: ReadonlySet<AssetId>,
    unreadableCount: number,
  ): Promise<number> {
    if (unreadableCount > 0) return 0;

    const allAssets = await this.vaultFiles.listAssetIds();
    const cutoffMs = this.now().getTime() - ORPHAN_MAX_AGE_MS;
    let removed = 0;

    for (const id of allAssets) {
      if (referencedIds.has(id)) continue;
      try {
        const mtimeMs = await this.vaultFiles.statAssetMtimeMs(id);
        if (mtimeMs !== null && mtimeMs < cutoffMs) {
          await this.vaultFiles.deleteAsset(id);
          removed += 1;
        }
      } catch {
        // 單一孤兒圖刪不掉時盡力而為，不中斷其餘清理或解鎖
      }
    }
    return removed;
  }

  dispose(): void {
    this.dek = null;
  }
}
