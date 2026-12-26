import { createTransport } from 'nodemailer';
import { AppFailure } from '../app-error';

export interface GmailCredentials {
  email: string;
  appPassword: string;
}

export interface MailMessage {
  subject: string;
  text: string;
  /** 有提供時與純文字一起寄出（multipart/alternative），由郵件程式擇一顯示。 */
  html?: string;
}

export interface MailSender {
  /** 只登入 SMTP，不寄信。 */
  verify(credentials: GmailCredentials): Promise<void>;
  /** 由該帳號寄給自己。 */
  sendToSelf(credentials: GmailCredentials, message: MailMessage): Promise<void>;
}

/** 固定只連 Gmail，憑證驗證維持 Node 預設（拒絕無效憑證）。 */
function buildTransportOptions(credentials: GmailCredentials) {
  return {
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: credentials.email, pass: credentials.appPassword },
    tls: { minVersion: 'TLSv1.2' as const },
    // 不在 EHLO 透露電腦名稱
    name: '[127.0.0.1]',
    dnsTimeout: 10_000,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  };
}

/** 只回傳錯誤代碼；SMTP 的原始訊息可能包含帳號，不得外流到 renderer 或 log。 */
function toFailure(error: unknown): AppFailure {
  const { code, responseCode } = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  if (code === 'EAUTH' || responseCode === 534 || responseCode === 535) {
    return new AppFailure('EMAIL_AUTH_FAILED', 'Gmail rejected the credentials');
  }
  return new AppFailure('EMAIL_SEND_FAILED', 'Could not reach Gmail SMTP');
}

export class GmailSender implements MailSender {
  async verify(credentials: GmailCredentials): Promise<void> {
    await this.withTransport(credentials, async (transport) => {
      await transport.verify();
    });
  }

  async sendToSelf(credentials: GmailCredentials, message: MailMessage): Promise<void> {
    await this.withTransport(credentials, async (transport) => {
      await transport.sendMail({
        from: { name: 'Nocturne', address: credentials.email },
        to: credentials.email,
        subject: message.subject,
        text: message.text,
        ...(message.html !== undefined ? { html: message.html } : {}),
        xMailer: false,
      });
    });
  }

  private async withTransport(
    credentials: GmailCredentials,
    run: (transport: ReturnType<typeof createTransport>) => Promise<void>,
  ): Promise<void> {
    const transport = createTransport(buildTransportOptions(credentials));
    try {
      await run(transport as ReturnType<typeof createTransport>);
    } catch (error) {
      throw toFailure(error);
    } finally {
      transport.close();
    }
  }
}
