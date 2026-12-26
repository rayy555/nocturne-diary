import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface FakeSmtpServer {
  port: number;
  /** 收到的每封信：已解碼的純文字與 HTML（沒有則為 null），以及原始內容。 */
  messages: Array<{ raw: string; text: string; html: string | null }>;
  /** 收到的登入憑證（base64 解碼後的 AUTH PLAIN）。 */
  logins: Array<{ user: string; pass: string }>;
  /** 設為 true 時模擬 Gmail 拒絕應用程式密碼。 */
  rejectAuth: boolean;
  close(): Promise<void>;
}

function decodeText(raw: string): string {
  const split = raw.indexOf('\r\n\r\n');
  const headers = raw.slice(0, split);
  const body = raw.slice(split + 4);
  if (/content-transfer-encoding:\s*base64/i.test(headers)) {
    return Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8');
  }
  if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
    const bytes = body
      .replace(/=\r\n/g, '')
      .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(bytes, 'latin1').toString('utf8');
  }
  return body;
}

/** multipart/alternative 依序拆出純文字與 HTML；單一格式的信只有 text。 */
function decodeMessage(raw: string): { text: string; html: string | null } {
  const boundary = /^content-type:\s*multipart\/alternative;\s*boundary="?([^"\r\n]+)"?/im.exec(raw)?.[1];
  if (boundary === undefined) return { text: decodeText(raw), html: null };
  const parts = raw.split(`--${boundary}`).slice(1, -1).map((part) => part.replace(/^\r\n|\r\n$/g, ''));
  const find = (type: string): string | null => {
    const part = parts.find((p) => new RegExp(`^content-type:\\s*${type}`, 'im').test(p));
    return part === undefined ? null : decodeText(part);
  };
  return { text: find('text/plain') ?? '', html: find('text/html') };
}

/** 只在 127.0.0.1 監聽的最小 SMTP 伺服器，任何信件都不會離開本機。 */
export async function startFakeSmtp(): Promise<FakeSmtpServer> {
  const sockets = new Set<Socket>();
  const state: FakeSmtpServer = {
    port: 0,
    messages: [],
    logins: [],
    rejectAuth: false,
    close: async () => undefined,
  };

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.setEncoding('latin1');
    let buffer = '';
    let readingData = false;
    const reply = (line: string): void => void socket.write(`${line}\r\n`);
    reply('220 fake ESMTP');

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      for (;;) {
        if (readingData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          readingData = false;
          state.messages.push({ raw, ...decodeMessage(raw) });
          reply('250 2.0.0 OK');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const command = line.split(' ')[0]!.toUpperCase();
        if (command === 'EHLO') {
          socket.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (command === 'AUTH') {
          const [, user = '', pass = ''] = Buffer.from(line.split(' ')[2] ?? '', 'base64')
            .toString('utf8')
            .split('\0');
          state.logins.push({ user, pass });
          reply(state.rejectAuth ? '535 5.7.8 Username and Password not accepted' : '235 2.7.0 OK');
        } else if (command === 'DATA') {
          readingData = true;
          reply('354 go');
        } else if (command === 'QUIT') {
          reply('221 bye');
          socket.end();
        } else {
          reply('250 2.1.0 OK');
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.port = (server.address() as AddressInfo).port;
  state.close = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  return state;
}

export function extractCode(text: string): string {
  const match = /^(\d{6})$/m.exec(text);
  if (match === null) throw new Error('No 6-digit code in message');
  return match[1]!;
}
