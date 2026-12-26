// 由 build/*.svg 產生 build/icon.png 與多尺寸 build/icon.ico。
// 用 Electron 內建的 Chromium 繪圖，不需要另外安裝影像工具：npm run icons
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
/** 這個尺寸以下改用簡化圖形。 */
const SMALL_MAX = 40;
const PNG_SIZE = 1024;
const buildDir = join(import.meta.dirname, '..', 'build');

// 不使用正式 App 的 userData
app.setPath('userData', mkdtempSync(join(tmpdir(), 'nocturne-icons-')));

/** ICO 容器：每個尺寸直接內嵌 PNG（Windows Vista 之後皆支援）。 */
function buildIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

app.whenReady().then(async () => {
  try {
    const window = new BrowserWindow({ show: false });
    await window.loadURL('about:blank');
    const render = async (file, size) => {
      const svg = readFileSync(join(buildDir, file), 'utf8');
      const dataUrl = await window.webContents.executeJavaScript(`(async () => {
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(svg)});
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${size};
        canvas.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
        return canvas.toDataURL('image/png');
      })()`);
      return Buffer.from(dataUrl.split(',')[1], 'base64');
    };

    const images = [];
    for (const size of ICO_SIZES) {
      images.push({ size, png: await render(size <= SMALL_MAX ? 'icon-small.svg' : 'icon.svg', size) });
    }
    writeFileSync(join(buildDir, 'icon.ico'), buildIco(images));
    writeFileSync(join(buildDir, 'icon.png'), await render('icon.svg', PNG_SIZE));
    console.log(`icon.ico (${ICO_SIZES.join(', ')}) and icon.png (${PNG_SIZE}) written`);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
