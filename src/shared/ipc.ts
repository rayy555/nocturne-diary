import type {
  CreateEntryInput,
  EntryDocument,
  EntryId,
  EntryList,
  ImportedImage,
  ImportImageInput,
  SaveEntryInput,
  SaveEntryResult,
} from './entry';
import type { Result } from './result';
import type {
  AppSettings,
  ChangePasswordInput,
  FlushRequest,
  ResetPasswordInput,
  SessionState,
} from './session';
import type { CommitVaultInput, PreparedVault, PrepareVaultInput, VaultSelection } from './vault';

/** invoke 通道的唯一定義：preload 與主行程的 handler 都由此推導型別。 */
export interface IpcInvokeMap {
  'vault:choose-directory': { input: void; output: VaultSelection | null };
  'vault:prepare': { input: PrepareVaultInput; output: PreparedVault };
  'vault:copy-recovery-key': { input: { setupId: string }; output: void };
  'vault:commit': { input: CommitVaultInput; output: SessionState };
  'vault:open-existing': { input: { selectionId: string }; output: SessionState };

  'session:get-state': { input: void; output: SessionState };
  'session:unlock': { input: { password: string }; output: SessionState };
  'session:lock': { input: void; output: void };
  'session:change-password': { input: ChangePasswordInput; output: void };
  'session:reset-password': { input: ResetPasswordInput; output: SessionState };
  'session:flush-complete': { input: { requestId: string }; output: void };

  'entries:list': { input: void; output: EntryList };
  'entries:get': { input: { id: EntryId }; output: EntryDocument };
  'entries:create': { input: CreateEntryInput; output: SaveEntryResult };
  'entries:save': { input: SaveEntryInput; output: SaveEntryResult };
  'entries:delete': { input: { id: EntryId }; output: void };

  'assets:import-image': { input: ImportImageInput; output: ImportedImage };

  'settings:get': { input: void; output: AppSettings };
  'settings:update': { input: Partial<AppSettings>; output: AppSettings };

  'system:open-external': { input: { url: string }; output: void };
}

export type IpcInvokeChannel = keyof IpcInvokeMap;

/** main → renderer 單向事件。 */
export interface IpcEventMap {
  'session:flush-requested': FlushRequest;
}

export type IpcEventChannel = keyof IpcEventMap;

export type Unsubscribe = () => void;

/** preload 以 contextBridge 暴露為 `window.nocturne`。 */
export interface NocturneApi {
  vault: {
    /** 開啟系統資料夾選擇器；使用者取消時為 null。 */
    chooseDirectory(): Promise<Result<VaultSelection | null>>;
    prepare(input: PrepareVaultInput): Promise<Result<PreparedVault>>;
    /** 由主行程寫入剪貼簿，並在 60 秒後於內容未變時清除。 */
    copyRecoveryKey(setupId: string): Promise<Result<void>>;
    commit(input: CommitVaultInput): Promise<Result<SessionState>>;
    openExisting(selectionId: string): Promise<Result<SessionState>>;
  };
  session: {
    getState(): Promise<Result<SessionState>>;
    unlock(password: string): Promise<Result<SessionState>>;
    /** 上鎖完成後主行程會 reload 整個 renderer，因此沒有「已上鎖」事件。 */
    lock(): Promise<Result<void>>;
    changePassword(input: ChangePasswordInput): Promise<Result<void>>;
    resetPassword(input: ResetPasswordInput): Promise<Result<SessionState>>;
    onFlushRequested(listener: (request: FlushRequest) => void): Unsubscribe;
    flushComplete(requestId: string): Promise<Result<void>>;
  };
  entries: {
    list(): Promise<Result<EntryList>>;
    get(id: EntryId): Promise<Result<EntryDocument>>;
    create(input: CreateEntryInput): Promise<Result<SaveEntryResult>>;
    save(input: SaveEntryInput): Promise<Result<SaveEntryResult>>;
    delete(id: EntryId): Promise<Result<void>>;
  };
  assets: {
    importImage(input: ImportImageInput): Promise<Result<ImportedImage>>;
  };
  settings: {
    get(): Promise<Result<AppSettings>>;
    update(patch: Partial<AppSettings>): Promise<Result<AppSettings>>;
  };
  system: {
    /** 只接受 http、https、mailto。 */
    openExternal(url: string): Promise<Result<void>>;
  };
}
