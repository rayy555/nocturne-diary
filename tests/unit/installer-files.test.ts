import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { APP_LINK_SCHEME } from '@shared/constants';

/** 打包時不會放進安裝資料夾，或會改名的檔案。 */
const RENAMED: Record<string, string> = {
  'electron.exe': '${APP_EXECUTABLE_FILENAME}',
  LICENSE: 'LICENSE.electron.txt',
};
const NOT_SHIPPED = new Set(['version']);

describe('解除安裝清單（build/installer.nsh）', () => {
  it('涵蓋目前 Electron 版本的所有檔案，解除安裝後不留殘檔', async () => {
    const script = await readFile('build/installer.nsh', 'utf8');
    const missing: string[] = [];
    for (const item of await readdir('node_modules/electron/dist', { withFileTypes: true })) {
      if (NOT_SHIPPED.has(item.name)) continue;
      const line = item.isDirectory()
        ? `RMDir /r "$INSTDIR\\${item.name}"`
        : `Delete "$INSTDIR\\${RENAMED[item.name] ?? item.name}"`;
      if (!script.includes(`${line}\n`)) missing.push(item.name);
    }
    expect(missing).toEqual([]);
  });

  it('絕不遞迴刪除安裝資料夾本身，也不用萬用字元，避免誤刪同資料夾的日記庫', async () => {
    const script = (await readFile('build/installer.nsh', 'utf8')).replace(/^\s*;.*$/gm, '');
    expect(script).toContain('RMDir "$INSTDIR"');
    expect(script).not.toMatch(/RMDir\s+\/r\s+"?\$INSTDIR"?\s*$/m);
    expect(script).not.toMatch(/(Delete|RMDir).*[*?]/);
    expect(script).not.toMatch(/\$INSTDIR\\(entries|assets|vault)/);
  });
});

describe('nocturne:// 連結註冊', () => {
  it('安裝時寫入開啟指令，解除安裝只移除指向這份安裝的機碼', async () => {
    const script = await readFile('build/installer.nsh', 'utf8');
    const macro = (name: string) =>
      script.slice(script.indexOf(`!macro ${name}`)).split('!macroend')[0]!.replace(/^\s*;.*$/gm, '');
    const key = `Software\\Classes\\${APP_LINK_SCHEME}`;
    expect(macro('customInstall')).toContain(
      `"${key}\\shell\\open\\command" "" '"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" "%1"'`,
    );
    expect(macro('customInstall')).toContain(`"${key}" "URL Protocol" ""`);
    expect(macro('removeAppLink')).toMatch(/\$\{if\} \$0 == \$1\s+DeleteRegKey \$\{ROOT\} "Software\\Classes\\nocturne"/);
    expect(macro('customUnInstall')).toContain('removeAppLink SHELL_CONTEXT');
    expect(script.match(/DeleteRegKey/g)).toHaveLength(1);
    expect(await readFile('electron-builder.yml', 'utf8')).toContain(`schemes: [${APP_LINK_SCHEME}]`);
  });
});
