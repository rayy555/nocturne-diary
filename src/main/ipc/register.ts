import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import type { IpcInvokeChannel, IpcInvokeMap } from '@shared/ipc';
import { err, ok, type Result } from '@shared/result';
import { isAppFailure } from '../app-error';
import { ipcInputSchemas } from './schemas';

/** 由 IpcInvokeMap 推導：缺少任一通道時無法通過型別檢查。 */
export type IpcHandlerMap = {
  [C in IpcInvokeChannel]: (
    input: IpcInvokeMap[C]['input'],
  ) => Promise<IpcInvokeMap[C]['output']> | IpcInvokeMap[C]['output'];
};

export interface IpcDispatcher {
  dispatch<C extends IpcInvokeChannel>(
    channel: C,
    rawInput: unknown,
    isAllowedSender: boolean,
  ): Promise<Result<IpcInvokeMap[C]['output']>>;
}

export function createIpcDispatcher(handlers: IpcHandlerMap): IpcDispatcher {
  return {
    async dispatch<C extends IpcInvokeChannel>(
      channel: C,
      rawInput: unknown,
      isAllowedSender: boolean,
    ): Promise<Result<IpcInvokeMap[C]['output']>> {
      if (!isAllowedSender) {
        return err('INVALID_INPUT', 'Unauthorized IPC sender');
      }

      const schema = ipcInputSchemas[channel];
      const parsed = schema.safeParse(rawInput);
      if (!parsed.success) {
        return err('INVALID_INPUT', 'Invalid IPC payload');
      }

      try {
        const handler = handlers[channel] as (
          input: IpcInvokeMap[C]['input'],
        ) => Promise<IpcInvokeMap[C]['output']> | IpcInvokeMap[C]['output'];
        const value = await handler(parsed.data);
        return ok(value);
      } catch (error) {
        if (isAppFailure(error)) {
          return err(error.code, error.message);
        }
        // 未預期的例外一律轉為 INTERNAL，絕不附帶原始錯誤訊息（SPEC §7、S8）
        return err('INTERNAL', 'Internal error');
      }
    },
  };
}

export function isMainWindowMainFrame(
  event: Pick<IpcMainInvokeEvent, 'senderFrame'>,
  getMainWindow: () => BrowserWindow | null,
): boolean {
  const win = getMainWindow();
  if (win === null || win.isDestroyed()) return false;
  if (event.senderFrame === null) return false;
  return event.senderFrame === win.webContents.mainFrame;
}

export function registerIpcHandlers(
  ipcMain: IpcMain,
  handlers: IpcHandlerMap,
  getMainWindow: () => BrowserWindow | null,
): void {
  const dispatcher = createIpcDispatcher(handlers);
  const channels = Object.keys(ipcInputSchemas) as IpcInvokeChannel[];

  for (const channel of channels) {
    ipcMain.handle(channel, (event, rawInput: unknown) =>
      dispatcher.dispatch(channel, rawInput, isMainWindowMainFrame(event, getMainWindow)),
    );
  }
}
