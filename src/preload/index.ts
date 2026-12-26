import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  IpcEventChannel,
  IpcEventMap,
  IpcInvokeChannel,
  IpcInvokeMap,
  NocturneApi,
  Unsubscribe,
} from '@shared/ipc';
import type { Result } from '@shared/result';

function invoke<C extends IpcInvokeChannel>(
  channel: C,
  ...args: IpcInvokeMap[C]['input'] extends void ? [] : [IpcInvokeMap[C]['input']]
): Promise<Result<IpcInvokeMap[C]['output']>> {
  return ipcRenderer.invoke(channel, ...args);
}

function subscribe<C extends IpcEventChannel>(
  channel: C,
  listener: (payload: IpcEventMap[C]) => void,
): Unsubscribe {
  // 不把 IpcRendererEvent 交給 renderer，避免洩漏 ipcRenderer 參照。
  const handler = (_event: IpcRendererEvent, payload: IpcEventMap[C]): void => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: NocturneApi = {
  vault: {
    chooseDirectory: () => invoke('vault:choose-directory'),
    prepare: (input) => invoke('vault:prepare', input),
    copyRecoveryKey: (setupId) => invoke('vault:copy-recovery-key', { setupId }),
    commit: (input) => invoke('vault:commit', input),
    openExisting: (selectionId) => invoke('vault:open-existing', { selectionId }),
  },
  session: {
    getState: () => invoke('session:get-state'),
    unlock: (password) => invoke('session:unlock', { password }),
    lock: () => invoke('session:lock'),
    changePassword: (input) => invoke('session:change-password', input),
    resetPassword: (input) => invoke('session:reset-password', input),
    onFlushRequested: (listener) => subscribe('session:flush-requested', listener),
    flushComplete: (requestId) => invoke('session:flush-complete', { requestId }),
  },
  entries: {
    list: () => invoke('entries:list'),
    get: (id) => invoke('entries:get', { id }),
    create: (input) => invoke('entries:create', input),
    save: (input) => invoke('entries:save', input),
    delete: (id) => invoke('entries:delete', { id }),
    search: (query, options) => invoke('entries:search', { query, ...options }),
    onPendingWritesChanged: (listener) => subscribe('entries:pending-writes-changed', listener),
  },
  emailRecovery: {
    getStatus: () => invoke('email-recovery:get-status'),
    sendTest: (input) => invoke('email-recovery:send-test', input),
    enable: (input) => invoke('email-recovery:enable', input),
    disable: (currentPassword) => invoke('email-recovery:disable', { currentPassword }),
    requestCode: () => invoke('email-recovery:request-code'),
    resetPassword: (input) => invoke('email-recovery:reset-password', input),
    takeResetLink: () => invoke('email-recovery:take-reset-link'),
    onResetLinkReceived: (listener) =>
      subscribe('email-recovery:reset-link-received', () => listener()),
  },
  assets: {
    importImage: (input) => invoke('assets:import-image', input),
    pickImages: () => invoke('assets:pick-images'),
    readPickedImage: (pickId) => invoke('assets:read-picked-image', { pickId }),
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (patch) => invoke('settings:update', patch),
  },
  appearance: {
    chooseMedia: (slot) => invoke('appearance:choose-media', { slot }),
    removeMedia: (slot) => invoke('appearance:remove-media', { slot }),
  },
  system: {
    openExternal: (url) => invoke('system:open-external', { url }),
    copyVaultPath: () => invoke('system:copy-vault-path'),
  },
};

contextBridge.exposeInMainWorld('nocturne', api);
