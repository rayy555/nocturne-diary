import { buildResetLink } from '../deep-link';
import type { MailMessage } from './mail-sender';

/** 與深色主題的 token 相近。信件不能引用 CSS 變數，郵件程式也多半只支援行內樣式與表格排版。 */
const COLOR = {
  page: '#1b1a18',
  card: '#24221f',
  well: '#1b1a18',
  border: '#3a362f',
  heading: '#ece6d9',
  text: '#d6d0c4',
  muted: '#aca698',
  accent: '#dcb880',
  onAccent: '#211b12',
} as const;

const FONT = "'Segoe UI','Microsoft JhengHei','PingFang TC','Noto Sans TC',sans-serif";

/** 不含圖片、追蹤連結、收件地址與電腦名稱；除了驗證碼沒有任何可辨識的資訊。 */
export function buildResetMail(code: string): MailMessage {
  const link = buildResetLink(code);
  const text = [
    '重設 Nocturne 主密碼',
    '',
    '在執行 Nocturne 的這台電腦上開啟以下連結，驗證碼會自動帶入：',
    link,
    '',
    '連結沒有反應時，請在 Nocturne 視窗輸入這組驗證碼：',
    '',
    code,
    '',
    '僅限本機有效，10 分鐘內只能使用一次。',
    '如果不是你本人操作，請不要理會這封信，並確認是誰在使用你的電腦。',
  ].join('\n');

  const html = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="dark">
<title>重設 Nocturne 主密碼</title>
</head>
<body style="margin:0;padding:0;background:${COLOR.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${COLOR.page}" style="background:${COLOR.page};">
<tr><td align="center" style="padding:40px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${COLOR.card}" style="max-width:480px;background:${COLOR.card};border:1px solid ${COLOR.border};border-radius:16px;font-family:${FONT};">
<tr><td align="center" style="padding:36px 32px 0;font-size:22px;letter-spacing:1px;color:${COLOR.heading};">Nocturne</td></tr>
<tr><td align="center" style="padding:20px 32px 0;font-size:16px;line-height:1.8;color:${COLOR.text};">你正在重設日記庫的主密碼。</td></tr>
<tr><td align="center" style="padding:24px 32px 0;">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td align="center" bgcolor="${COLOR.accent}" style="background:${COLOR.accent};border-radius:10px;">
<a href="${link}" style="display:inline-block;padding:14px 32px;font-size:16px;font-weight:600;color:${COLOR.onAccent};text-decoration:none;">點此重設主密碼</a>
</td></tr></table>
</td></tr>
<tr><td align="center" style="padding:12px 32px 0;font-size:13px;line-height:1.7;color:${COLOR.muted};">僅限本機有效，10 分鐘內只能使用一次。</td></tr>
<tr><td style="padding:28px 32px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${COLOR.well}" style="background:${COLOR.well};border:1px solid ${COLOR.border};border-radius:12px;">
<tr><td align="center" style="padding:18px 16px 0;font-size:13px;line-height:1.7;color:${COLOR.muted};">按鈕沒有反應時（例如 Gmail 網頁版），<br>請在 Nocturne 視窗輸入這組驗證碼</td></tr>
<tr><td align="center" style="padding:10px 16px 20px;font-family:Consolas,'Courier New',monospace;font-size:32px;letter-spacing:8px;color:${COLOR.accent};">${code}</td></tr>
</table>
</td></tr>
<tr><td align="center" style="padding:24px 32px 32px;font-size:12px;line-height:1.7;color:${COLOR.muted};">如果不是你本人操作，請不要理會這封信，<br>並確認是誰在使用你的電腦。</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject: 'Nocturne 重設主密碼', text, html };
}
