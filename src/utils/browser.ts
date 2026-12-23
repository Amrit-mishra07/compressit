export type InAppBrowserKind =
  | 'whatsapp'
  | 'instagram'
  | 'facebook'
  | 'line'
  | 'telegram'
  | 'snapchat';

/**
 * Pure user-agent string matcher for common mobile in-app webviews where
 * downloads, file pickers, or SW/share flows may be degraded.
 * Zero tracking, zero feature sniffing, zero network calls.
 */
export function detectInAppBrowser(ua?: string): InAppBrowserKind | null {
  const raw = ua ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (!raw) return null;

  if (/\bWhatsApp\b/i.test(raw)) return 'whatsapp';
  if (/\bInstagram\b/i.test(raw)) return 'instagram';
  if (/\b(?:FBAN|FBAV|FB_IAB|FBIOS|FB4A)\b/i.test(raw)) return 'facebook';
  if (/\bLine\//i.test(raw)) return 'line';
  if (/\bSnapchat\b/i.test(raw)) return 'snapchat';

  // Exclude link-preview crawler TelegramBot while matching mobile webview tokens.
  if (!/\bTelegramBot\b/i.test(raw)) {
    if (
      /\b(?:TelegramAndroid|TelegramiOS|TelegramX)\b/i.test(raw) ||
      /\bTelegram\//i.test(raw) ||
      (/\bTelegram\b/i.test(raw) && /\b(?:Android|iPhone|iPad|iPod|Mobile|wv)\b/i.test(raw))
    ) {
      return 'telegram';
    }
  }

  return null;
}
