import type { Session } from 'electron';
import { ASSET_HOST, ASSET_SCHEME } from '@shared/constants';
import { isAppFailure } from '../app-error';

const ASSET_PATH_REGEX =
  /^\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

export interface AssetProtocolDeps {
  isUnlocked(): boolean;
  readAsset(id: string): Promise<{ webp: Buffer }>;
}

/**
 * 處理 `nocturne-asset://image/<uuid>` 請求。
 * 鎖定時回傳 403（S4）；非法 host、路徑穿越或非 UUID v4 回傳 404。
 */
export function createAssetProtocolHandler(
  deps: AssetProtocolDeps,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (!deps.isUnlocked()) {
      return new Response(null, { status: 403 });
    }

    if (/\.\.|%2e|%2f|%5c|\\/i.test(request.url)) {
      return new Response(null, { status: 404 });
    }

    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response(null, { status: 404 });
    }

    if (
      url.protocol !== `${ASSET_SCHEME}:` ||
      url.host !== ASSET_HOST ||
      url.search !== '' ||
      url.hash !== ''
    ) {
      return new Response(null, { status: 404 });
    }

    const match = ASSET_PATH_REGEX.exec(url.pathname);
    const id = match?.[1];
    if (id === undefined) {
      return new Response(null, { status: 404 });
    }

    try {
      const { webp } = await deps.readAsset(id);
      return new Response(new Uint8Array(webp), {
        status: 200,
        headers: {
          'Content-Type': 'image/webp',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      if (isAppFailure(error) && error.code === 'LOCKED') {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 404 });
    }
  };
}

export function registerAssetProtocol(targetSession: Session, deps: AssetProtocolDeps): void {
  targetSession.protocol.handle(ASSET_SCHEME, createAssetProtocolHandler(deps));
}
