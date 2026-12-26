import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  nativeTheme,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from 'electron';
import { APP_LINK_SCHEME, ASSET_SCHEME, MEDIA_SCHEME } from '@shared/constants';
import type { ThemeName } from '@shared/session';
import { AppFailure } from './app-error';
import { AppearanceStore, MEDIA_PICK_EXTENSIONS } from './appearance-store';
import { borrowAppLink, findResetCode, parseResetLink, ResetLinkInbox } from './deep-link';
import { IMAGE_PICK_EXTENSIONS, ImagePicker } from './image-picker';
import { registerIpcHandlers, type IpcHandlerMap } from './ipc/register';
import { EmailRecoveryService } from './recovery/email-recovery-service';
import { EmailRecoveryStore } from './recovery/email-recovery-store';
import { GmailSender } from './recovery/mail-sender';
import { registerAssetProtocol } from './protocol/asset-protocol';
import { registerMediaProtocol } from './protocol/media-protocol';
import { IdleTimer } from './session/idle-timer';
import { SessionManager } from './session/session-manager';
import { VaultSetupService } from './session/vault-setup';
import { SettingsStore, type WindowBounds } from './settings/settings-store';
import { THEME_WINDOW_BACKGROUND } from './settings/window-theme';
import { resolveVaultLocation } from './vault/vault-location';

/** 非 `persist:` 開頭的 partition 完全存在記憶體，Chromium 不會把快取寫進磁碟。 */
const SESSION_PARTITION = 'nocturne';
/** 必須與 electron-builder 的 appId 相同，工作列圖示與捷徑才會歸在同一組。 */
const APP_USER_MODEL_ID = 'com.nocturne.diary';
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

// 必須在 app ready 之前註冊；實際的 handler 掛在上述記憶體 session。
protocol.registerSchemesAsPrivileged([
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

/**
 * 讓 Windows 把信中的 nocturne:// 連結交給目前執行的這一份。
 * 驗證碼只存在執行中的 App，因此可攜版只需要在執行期間註冊，結束時復原。
 */
async function registerAppLink(): Promise<() => void> {
  // 開發模式的執行檔是 electron.exe；另外指定資料夾的執行個體有自己的單一實例鎖，收不到連結
  if (!app.isPackaged || app.commandLine.hasSwitch('user-data-dir')) return () => undefined;
  if (process.env['PORTABLE_EXECUTABLE_FILE'] === undefined) {
    app.setAsDefaultProtocolClient(APP_LINK_SCHEME);
    return () => undefined;
  }
  return borrowAppLink(
    {
      findHandler: async () =>
        (await app.getApplicationInfoForProtocol(`${APP_LINK_SCHEME}://`)).path || null,
      register: (path) =>
        void (path === undefined
          ? app.setAsDefaultProtocolClient(APP_LINK_SCHEME)
          : app.setAsDefaultProtocolClient(APP_LINK_SCHEME, path, [])),
      unregister: () => void app.removeAsDefaultProtocolClient(APP_LINK_SCHEME),
    },
    process.execPath,
  );
}

function configureApplicationMenu(): void {
  const isDevServer = !app.isPackaged && Boolean(process.env['ELECTRON_RENDERER_URL']);
  if (isDevServer) return;

  if (process.platform === 'darwin') {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: '編輯',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } else {
    // Windows / Linux 移除預設選單，避免 Ctrl+R 略過 flush 直接重載 renderer（B4）
    Menu.setApplicationMenu(null);
  }
}

function isBoundsVisible(bounds: WindowBounds): boolean {
  if (bounds.x === undefined || bounds.y === undefined) return true;
  const rect = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    const overlapX = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
    const overlapY = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
    return overlapX >= 100 && overlapY >= 100;
  });
}

function createMainWindow(
  memSession: Electron.Session,
  savedBounds: WindowBounds | undefined,
  theme: ThemeName,
): BrowserWindow {
  const useSaved = savedBounds !== undefined && isBoundsVisible(savedBounds);

  const window = new BrowserWindow({
    width: useSaved ? savedBounds.width : 1200,
    height: useSaved ? savedBounds.height : 800,
    ...(useSaved && savedBounds.x !== undefined && savedBounds.y !== undefined
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'Nocturne',
    backgroundColor: THEME_WINDOW_BACKGROUND[theme],
    // 打包後由執行檔內嵌的圖示提供；開發模式下執行檔是 electron.exe，需自行指定
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.ico') }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
      session: memSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // 拼字檢查會把自訂字詞寫入 userData，也可能下載字典。
      spellcheck: false,
    },
  });

  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  // 以網址片段帶入主題，renderer 在第一次繪製前就能套用，淺色主題啟動時不會閃過深色
  const hash = `theme=${theme}`;
  if (!app.isPackaged && devServerUrl) {
    void window.loadURL(`${devServerUrl}#${hash}`);
  } else {
    void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)), { hash });
  }
  return window;
}

app.setAppUserModelId(APP_USER_MODEL_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  let settingsStore: SettingsStore | null = null;
  let vaultSetup: VaultSetupService | null = null;
  let sessionManager: SessionManager | null = null;
  let idleTimer: IdleTimer | null = null;
  let emailRecovery: EmailRecoveryService | null = null;

  const resetLinks = new ResetLinkInbox({
    isUnlocked: () => sessionManager?.isUnlocked() ?? false,
    hasPendingCode: async () => (await emailRecovery?.hasPendingCode()) ?? false,
    notify: () => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('email-recovery:reset-link-received', null);
      }
    },
  });
  const receiveLink = (code: string | null): void => {
    if (code !== null) resetLinks.receive(code);
  };
  let unregisterAppLink = (): void => undefined;

  app.on('second-instance', (_event, argv) => {
    receiveLink(findResetCode(argv));
    if (mainWindow === null || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  // macOS 以事件傳遞連結
  app.on('open-url', (event, url) => {
    event.preventDefault();
    receiveLink(parseResetLink(url));
  });
  receiveLink(findResetCode(process.argv));

  // 不在 before-quit 清理（早於視窗 close 會打斷草稿 flush）；改於 close 確認後與 will-quit 兜底（A5）
  app.on('will-quit', () => {
    unregisterAppLink();
    void vaultSetup?.dispose();
    idleTimer?.stop();
    emailRecovery?.clearChallenge();
    sessionManager?.dispose();
  });

  app.on('window-all-closed', () => app.quit());

  void app.whenReady().then(async () => {
    configureApplicationMenu();
    unregisterAppLink = await registerAppLink();

    const memSession = session.fromPartition(SESSION_PARTITION);

    settingsStore = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
    await settingsStore.load();
    // 標題列與系統對話框跟隨 App 主題，而不是系統設定
    nativeTheme.themeSource = settingsStore.getAppSettings().theme;

    vaultSetup = new VaultSetupService({
      clipboard: {
        readText: () => clipboard.readText(),
        writeText: (text) => clipboard.writeText(text),
        clear: () => clipboard.clear(),
      },
    });

    const timer = new IdleTimer({
      minutes: settingsStore.getAppSettings().autoLockMinutes,
      onTimeout: () => {
        void sessionManager?.lock('idle');
      },
    });
    idleTimer = timer;

    const imagePicker = new ImagePicker({
      watchUnlock: () => manager.watchCurrentUnlock(),
      showDialog: async () => {
        const options: Electron.OpenDialogOptions = {
          title: '選擇要插入的圖片',
          buttonLabel: '插入',
          filters: [{ name: '圖片', extensions: [...IMAGE_PICK_EXTENSIONS] }],
          // 不把圖片留在 Windows 的「最近使用的檔案」
          properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? [] : result.filePaths;
      },
    });

    const appearance = new AppearanceStore({
      directory: join(app.getPath('userData'), 'appearance'),
      settings: settingsStore,
      watchUnlock: () => manager.watchCurrentUnlock(),
      showDialog: async (slot) => {
        const options: Electron.OpenDialogOptions = {
          title: slot === 'wallpaper' ? '選擇背景圖片或影片' : '選擇角落立繪',
          buttonLabel: '使用',
          filters: [
            {
              name: slot === 'wallpaper' ? '圖片與影片' : '去背圖片',
              extensions: [...MEDIA_PICK_EXTENSIONS[slot]],
            },
          ],
          properties: ['openFile', 'dontAddToRecent'],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
    });
    await appearance.initialize();

    const manager = new SessionManager({
      settingsStore,
      requestFlush: (request) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('session:flush-requested', request);
        }
      },
      reloadRenderer: () => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.reload();
        }
      },
      onUnlocked: () => {
        timer.start();
        emailRecovery?.clearChallenge();
      },
      onLocked: () => {
        timer.stop();
        imagePicker.clear();
      },
      onPendingWritesChanged: (pendingEntryIds) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('entries:pending-writes-changed', { pendingEntryIds });
        }
      },
    });
    sessionManager = manager;
    await manager.initialize();

    const recovery = new EmailRecoveryService({
      session: manager,
      store: new EmailRecoveryStore(join(app.getPath('userData'), 'email-recovery'), {
        // Linux 沒有鑰匙圈時的 basic_text 後端等同明文，視為不可用
        isAvailable: () =>
          safeStorage.isEncryptionAvailable() &&
          (process.platform !== 'linux' ||
            safeStorage.getSelectedStorageBackend() !== 'basic_text'),
        protect: (plaintext) => safeStorage.encryptString(plaintext),
        unprotect: (ciphertext) => safeStorage.decryptString(ciphertext),
      }),
      sender: new GmailSender(),
    });
    emailRecovery = recovery;

    registerAssetProtocol(memSession, {
      isUnlocked: () => manager.isUnlocked(),
      readAsset: (id) => manager.readAsset(id),
    });
    registerMediaProtocol(memSession, {
      isUnlocked: () => manager.isUnlocked(),
      resolve: (fileName) => appearance.resolve(fileName),
    });

    const activeSettings = settingsStore;
    const activeSetup = vaultSetup;

    const handlers: IpcHandlerMap = {
      'vault:choose-directory': async () => {
        if (!manager.canSetupOrOpenVault()) {
          throw new AppFailure('BUSY', 'Lock current vault before choosing another directory');
        }
        const parent = mainWindow;
        const result = parent
          ? await dialog.showOpenDialog(parent, {
              properties: ['openDirectory', 'createDirectory'],
            })
          : await dialog.showOpenDialog({
              properties: ['openDirectory', 'createDirectory'],
            });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        const resolved = await resolveVaultLocation(
          result.filePaths[0]!,
          app.getAppPath(),
          app.isPackaged ? dirname(app.getPath('exe')) : null,
        );
        return activeSetup.registerSelection(resolved);
      },
      'vault:prepare': async (input) => {
        if (!manager.canSetupOrOpenVault()) {
          throw new AppFailure('BUSY', 'Vault setup is not allowed while unlocked');
        }
        await manager.assertCanSwitchVault();
        return activeSetup.prepare(input);
      },
      'vault:copy-recovery-key': async ({ setupId }) => {
        if (!manager.canSetupOrOpenVault()) {
          throw new AppFailure('BUSY', 'Vault setup is not allowed while unlocked');
        }
        await activeSetup.copyRecoveryKey(setupId);
      },
      'vault:commit': async (input) => {
        if (!manager.canSetupOrOpenVault()) {
          throw new AppFailure('BUSY', 'Vault setup is not allowed while unlocked');
        }
        await manager.assertCanSwitchVault();
        const committed = await activeSetup.commit(input);
        return manager.enterUnlockedAfterCommit(committed.vaultPath, committed.dek);
      },
      'vault:open-existing': async ({ selectionId }) => {
        if (!manager.canSetupOrOpenVault()) {
          throw new AppFailure('BUSY', 'Lock current vault before opening another');
        }
        const selection = activeSetup.consumeSelection(selectionId);
        recovery.clearChallenge();
        return manager.openExisting(selection.vaultPath);
      },

      'session:get-state': () => manager.refreshState(),
      'session:unlock': ({ password }) => manager.unlock(password),
      'session:lock': () => manager.lock('manual'),
      'session:change-password': (input) => manager.changePassword(input),
      'session:reset-password': (input) => manager.resetPassword(input),
      'session:flush-complete': ({ requestId }) => {
        manager.flushComplete(requestId);
      },

      'email-recovery:get-status': () => recovery.getStatus(),
      'email-recovery:send-test': (input) => recovery.sendTest(input),
      'email-recovery:enable': (input) => recovery.enable(input),
      'email-recovery:disable': ({ currentPassword }) => recovery.disable(currentPassword),
      'email-recovery:request-code': () => recovery.requestCode(),
      'email-recovery:reset-password': (input) => recovery.resetPassword(input),
      'email-recovery:take-reset-link': () => resetLinks.take(),

      'entries:list': () => manager.listEntries(),
      'entries:get': ({ id }) => manager.getEntry(id),
      'entries:create': (input) => manager.createEntry(input),
      'entries:save': (input) => manager.saveEntry(input),
      'entries:delete': ({ id }) => manager.deleteEntry(id),
      'entries:search': ({ query, ...options }) => manager.searchEntries(query, options),

      'assets:import-image': (input) => manager.importImage(input),
      'assets:pick-images': () => imagePicker.pick(),
      'assets:read-picked-image': ({ pickId }) => imagePicker.read(pickId),

      'settings:get': () => activeSettings.getAppSettings(),
      'settings:update': async (patch) => {
        try {
          return await activeSettings.updateAppSettings(patch);
        } finally {
          // 設定檔寫不進去時，本次執行仍採用新值，畫面與實際行為才會一致
          const current = activeSettings.getAppSettings();
          if (patch.autoLockMinutes !== undefined) {
            timer.setMinutes(current.autoLockMinutes);
          }
          if (patch.theme !== undefined) {
            nativeTheme.themeSource = current.theme;
            mainWindow?.setBackgroundColor(THEME_WINDOW_BACKGROUND[current.theme]);
          }
        }
      },

      'appearance:choose-media': async ({ slot }) =>
        (await appearance.choose(slot)) ? activeSettings.getAppSettings() : null,
      'appearance:remove-media': async ({ slot }) => {
        await appearance.remove(slot);
        return activeSettings.getAppSettings();
      },

      'system:copy-vault-path': () => {
        const state = manager.getState();
        if (state.status !== 'unlocked') {
          throw new AppFailure('LOCKED', 'Vault is locked');
        }
        clipboard.writeText(state.vaultPath);
      },
      'system:open-external': async ({ url }) => {
        if (!manager.isUnlocked()) {
          throw new AppFailure('LOCKED', 'Vault is locked');
        }
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new AppFailure('INVALID_INPUT', 'Invalid URL');
        }
        if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
          throw new AppFailure('INVALID_INPUT', 'URL protocol is not allowed');
        }
        await shell.openExternal(parsed.toString());
      },
    };

    registerIpcHandlers(ipcMain, handlers, () => mainWindow);

    mainWindow = createMainWindow(
      memSession,
      activeSettings.getWindowBounds(),
      activeSettings.getAppSettings().theme,
    );

    // 活動事件更新閒置時間戳（高頻事件維持 O(1)）
    mainWindow.webContents.on('input-event', () => {
      timer.activity();
    });

    // 主行程直接攔截 Ctrl+L / Cmd+L，即使 renderer 停止回應仍能上鎖
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return;
      const isLockShortcut =
        process.platform === 'darwin'
          ? input.meta && !input.control && !input.alt && !input.shift
          : input.control && !input.meta && !input.alt && !input.shift;
      if (isLockShortcut && input.key.toLowerCase() === 'l') {
        event.preventDefault();
        void manager.lock('manual');
      }
    });

    // 系統睡眠恢復後立即檢查閒置期限
    powerMonitor.on('resume', () => {
      timer.check();
    });

    // 視窗位置與大小變更時節流儲存
    let boundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSaveBounds = (): void => {
      if (boundsSaveTimer !== null) clearTimeout(boundsSaveTimer);
      boundsSaveTimer = setTimeout(() => {
        boundsSaveTimer = null;
        if (mainWindow === null || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
        const b = mainWindow.getBounds();
        void activeSettings.setWindowBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
      }, 500);
      boundsSaveTimer.unref?.();
    };
    mainWindow.on('resize', scheduleSaveBounds);
    mainWindow.on('move', scheduleSaveBounds);

    // 視窗關閉前 flush 草稿、等待非同步剪貼簿清除與檢查待寫密文佇列，避免無限 close 迴圈
    let isClosingConfirmed = false;
    let closeInProgress = false;

    mainWindow.on('close', (event) => {
      if (isClosingConfirmed) return;
      if (boundsSaveTimer !== null) {
        clearTimeout(boundsSaveTimer);
        boundsSaveTimer = null;
      }

      const needsAsyncClose =
        manager.isUnlocked() || manager.hasPendingWrites() || activeSetup.hasPendingClipboardClear();
      if (!needsAsyncClose) {
        void activeSetup.dispose();
        timer.stop();
        manager.dispose();
        return;
      }

      event.preventDefault();
      if (closeInProgress) return;
      closeInProgress = true;

      void (async () => {
        try {
          if (manager.isUnlocked()) {
            await manager.flushForQuit();
          }
          if (manager.hasPendingWrites()) {
            await manager.flushPendingWrites();
          }
          if (manager.hasPendingWrites() && mainWindow !== null && !mainWindow.isDestroyed()) {
            const response = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              buttons: ['繼續等待', '放棄未寫入的內容並離開'],
              defaultId: 0,
              cancelId: 0,
              message: '尚有內容未能寫入磁碟',
              detail:
                '目前仍有日記變更等待寫入磁碟。你可以繼續等待磁碟恢復，或放棄這些尚未寫入的內容並離開。',
            });
            if (response.response === 0) {
              closeInProgress = false;
              return;
            }
          }
          await activeSetup.dispose();
          timer.stop();
          manager.dispose();
          isClosingConfirmed = true;
          if (mainWindow !== null && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
        } catch {
          // 發生未預期錯誤且仍有待寫密文時，不得靜默放棄並關閉視窗（A6）
          if (manager.hasPendingWrites()) {
            closeInProgress = false;
            return;
          }
          await activeSetup.dispose().catch(() => undefined);
          timer.stop();
          manager.dispose();
          isClosingConfirmed = true;
          if (mainWindow !== null && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
        }
      })();
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  });
}
