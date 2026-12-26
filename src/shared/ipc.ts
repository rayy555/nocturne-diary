import type {
  CreateEntryInput,
  EntryDocument,
  EntryId,
  EntryList,
  EntrySearchOptions,
  EntrySearchResult,
  ImportedImage,
  ImportImageInput,
  PickedImage,
  SaveEntryInput,
  SaveEntryResult,
} from './entry';
import type {
  EmailRecoveryStatus,
  EmailResetPasswordInput,
  EnableEmailRecoveryInput,
  GmailCredentialsInput,
  ResetLink,
} from './email-recovery';
import type { Result } from './result';
import type {
  AppSettings,
  ChangePasswordInput,
  EditableSettings,
  FlushRequest,
  MediaSlot,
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

  'email-recovery:get-status': { input: void; output: EmailRecoveryStatus };
  'email-recovery:send-test': { input: GmailCredentialsInput | { useSaved: true }; output: void };
  'email-recovery:enable': { input: EnableEmailRecoveryInput; output: EmailRecoveryStatus };
  'email-recovery:disable': { input: { currentPassword: string }; output: EmailRecoveryStatus };
  'email-recovery:request-code': { input: void; output: EmailRecoveryStatus };
  'email-recovery:reset-password': { input: EmailResetPasswordInput; output: SessionState };
  /** 取出最近一次點擊的重設連結；取出後主行程即清除，沒有則為 null。 */
  'email-recovery:take-reset-link': { input: void; output: ResetLink | null };

  'entries:list': { input: void; output: EntryList };
  'entries:get': { input: { id: EntryId }; output: EntryDocument };
  'entries:create': { input: CreateEntryInput; output: SaveEntryResult };
  'entries:save': { input: SaveEntryInput; output: SaveEntryResult };
  'entries:delete': { input: { id: EntryId }; output: void };
  'entries:search': { input: { query: string } & EntrySearchOptions; output: EntrySearchResult };

  'assets:import-image': { input: ImportImageInput; output: ImportedImage };
  /** 開啟系統選圖對話框，依選取順序回傳一次性代號；取消時為空陣列。 */
  'assets:pick-images': { input: void; output: PickedImage[] };
  /** 讀出其中一個檔案的原始位元組。每個代號只能用一次，上鎖後全部失效。 */
  'assets:read-picked-image': { input: { pickId: string }; output: Uint8Array };

  'settings:get': { input: void; output: AppSettings };
  'settings:update': { input: Partial<EditableSettings>; output: AppSettings };

  /** 開啟系統選檔對話框並複製到 userData/appearance/；取消時為 null。 */
  'appearance:choose-media': { input: { slot: MediaSlot }; output: AppSettings | null };
  'appearance:remove-media': { input: { slot: MediaSlot }; output: AppSettings };

  'system:open-external': { input: { url: string }; output: void };
  /** 由主行程寫入目前日記庫的路徑，renderer 不能指定剪貼簿內容。 */
  'system:copy-vault-path': { input: void; output: void };
}

export type IpcInvokeChannel = keyof IpcInvokeMap;

/** main → renderer 單向事件。 */
export interface IpcEventMap {
  'session:flush-requested': FlushRequest;
  /** 等待寫入磁碟的日記有增減時送出；空陣列代表全部已寫入。 */
  'entries:pending-writes-changed': { pendingEntryIds: EntryId[] };
  /** 收到重設連結。只是通知，內容由 renderer 以 take-reset-link 取回。 */
  'email-recovery:reset-link-received': null;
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
    /** 在主行程的記憶體索引中搜尋篇名與內文；空白分隔的多個詞須全部符合。 */
    search(query: string, options?: EntrySearchOptions): Promise<Result<EntrySearchResult>>;
    onPendingWritesChanged(
      listener: (payload: { pendingEntryIds: EntryId[] }) => void,
    ): Unsubscribe;
  };
  emailRecovery: {
    getStatus(): Promise<Result<EmailRecoveryStatus>>;
    /** 帶入帳號密碼時測試表單內容；`useSaved` 使用已儲存的設定。 */
    sendTest(input: GmailCredentialsInput | { useSaved: true }): Promise<Result<void>>;
    enable(input: EnableEmailRecoveryInput): Promise<Result<EmailRecoveryStatus>>;
    disable(currentPassword: string): Promise<Result<EmailRecoveryStatus>>;
    /** 只能在鎖定時呼叫；驗證碼不會出現在回傳值。 */
    requestCode(): Promise<Result<EmailRecoveryStatus>>;
    resetPassword(input: EmailResetPasswordInput): Promise<Result<SessionState>>;
    takeResetLink(): Promise<Result<ResetLink | null>>;
    onResetLinkReceived(listener: () => void): Unsubscribe;
  };
  assets: {
    importImage(input: ImportImageInput): Promise<Result<ImportedImage>>;
    pickImages(): Promise<Result<PickedImage[]>>;
    readPickedImage(pickId: string): Promise<Result<Uint8Array>>;
  };
  settings: {
    get(): Promise<Result<AppSettings>>;
    update(patch: Partial<EditableSettings>): Promise<Result<AppSettings>>;
  };
  appearance: {
    chooseMedia(slot: MediaSlot): Promise<Result<AppSettings | null>>;
    removeMedia(slot: MediaSlot): Promise<Result<AppSettings>>;
  };
  system: {
    /** 只接受 http、https、mailto。 */
    openExternal(url: string): Promise<Result<void>>;
    copyVaultPath(): Promise<Result<void>>;
  };
}
