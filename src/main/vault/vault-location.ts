import { access, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { VAULT_META_BACKUP_FILE, VAULT_META_FILE } from '@shared/constants';
import { AppFailure } from '../app-error';

const FORBIDDEN_PACKAGE_NAME = 'nocturne-diary';
const SUBFOLDER_NAME = 'Nocturne';

export interface ResolvedVaultLocation {
  vaultPath: string;
  kind: 'empty' | 'subfolder' | 'existing';
}

function normalizeForCompare(p: string): string {
  const resolved = resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(candidate: string, ancestor: string): boolean {
  const normCandidate = normalizeForCompare(candidate);
  const normAncestor = normalizeForCompare(ancestor);
  if (normCandidate === normAncestor) return true;
  const rel = relative(normAncestor, normCandidate);
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith('/') && !/^[a-zA-Z]:/.test(rel);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function hasNocturnePackageAncestor(resolvedDir: string): Promise<boolean> {
  let current = resolvedDir;
  while (true) {
    const pkgPath = join(current, 'package.json');
    try {
      const raw = await readFile(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as { name?: unknown };
      if (parsed.name === FORBIDDEN_PACKAGE_NAME) {
        return true;
      }
    } catch {
      // 不存在或無法解析時繼續往上層檢查
    }
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

async function assertNotForbidden(resolvedDir: string, appPath: string): Promise<void> {
  let resolvedAppPath = resolve(appPath);
  try {
    resolvedAppPath = await realpath(appPath);
  } catch {
    // 若 appPath 無法 realpath，使用 resolve 結果
  }

  if (isSameOrInside(resolvedDir, resolvedAppPath)) {
    throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Vault path cannot be inside the application directory');
  }

  if (await hasNocturnePackageAncestor(resolvedDir)) {
    throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Vault path cannot be inside the nocturne-diary repository');
  }
}

async function hasVaultMeta(dir: string): Promise<boolean> {
  return (
    (await fileExists(join(dir, VAULT_META_FILE))) ||
    (await fileExists(join(dir, VAULT_META_BACKUP_FILE)))
  );
}

/**
 * 依 CRYPTO_STORAGE §2 規則檢查並決定實際的 Vault 路徑與狀態。
 * 先透過 fs.realpath 解析，避免經由 symlink / junction 繞過禁用檢查。
 *
 * installDir 為打包後執行檔所在的資料夾：不得在其中建立新的 Vault，免得日記與程式檔混在一起；
 * 既有的 Vault 仍可開啟，不能把使用者擋在自己的日記外面。
 */
export async function resolveVaultLocation(
  selectedDir: string,
  appPath: string,
  installDir: string | null = null,
): Promise<ResolvedVaultLocation> {
  let resolvedDir: string;
  try {
    resolvedDir = await realpath(selectedDir);
  } catch {
    throw new AppFailure('VAULT_NOT_FOUND', 'Selected directory does not exist');
  }

  const info = await stat(resolvedDir).catch(() => null);
  if (info === null || !info.isDirectory()) {
    throw new AppFailure('INVALID_INPUT', 'Selected path is not a directory');
  }

  await assertNotForbidden(resolvedDir, appPath);

  if (await hasVaultMeta(resolvedDir)) {
    return { vaultPath: resolvedDir, kind: 'existing' };
  }

  if (installDir !== null) {
    const resolvedInstallDir = await realpath(installDir).catch(() => resolve(installDir));
    if (isSameOrInside(resolvedDir, resolvedInstallDir)) {
      throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Cannot create a vault inside the install directory');
    }
  }

  const entries = await readdir(resolvedDir);
  if (entries.length === 0) {
    return { vaultPath: resolvedDir, kind: 'empty' };
  }

  const subDir = join(resolvedDir, SUBFOLDER_NAME);
  if (!(await fileExists(subDir))) {
    return { vaultPath: subDir, kind: 'subfolder' };
  }

  let resolvedSubDir: string;
  try {
    resolvedSubDir = await realpath(subDir);
  } catch {
    throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Cannot resolve Nocturne subfolder');
  }

  const subInfo = await stat(resolvedSubDir).catch(() => null);
  if (subInfo === null || !subInfo.isDirectory()) {
    throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Nocturne path exists and is not a directory');
  }

  await assertNotForbidden(resolvedSubDir, appPath);

  if (await hasVaultMeta(resolvedSubDir)) {
    return { vaultPath: resolvedSubDir, kind: 'existing' };
  }

  const subEntries = await readdir(resolvedSubDir);
  if (subEntries.length === 0) {
    return { vaultPath: resolvedSubDir, kind: 'subfolder' };
  }

  throw new AppFailure('VAULT_PATH_FORBIDDEN', 'Nocturne subfolder is not empty');
}
