import { describe, expect, it } from 'vitest';
import { detectInAppBrowser } from '../browser';

describe('detectInAppBrowser', () => {
  it('returns null for empty string or normal desktop/mobile browsers', () => {
    expect(detectInAppBrowser('')).toBeNull();
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      ),
    ).toBeNull();
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      ),
    ).toBeNull();
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
      ),
    ).toBeNull();
  });

  it('detects WhatsApp', () => {
    expect(
      detectInAppBrowser('Mozilla/5.0 (Linux; Android 13) WhatsApp/2.24.10.78 A'),
    ).toBe('whatsapp');
    expect(detectInAppBrowser('WhatsApp/2.23.25.81 i')).toBe('whatsapp');
  });

  it('detects Instagram', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 330.0.0.29.93',
      ),
    ).toBe('instagram');
  });

  it('detects Facebook in-app browser tokens', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) [FBAN/FBIOS;FBAV/460.0.0.0;FBBV/123456]',
      ),
    ).toBe('facebook');
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A; wv) AppleWebKit/537.36 [FB_IAB/FB4A;FBAV/450.0.0.0;]',
      ),
    ).toBe('facebook');
    expect(detectInAppBrowser('SomeBrowser FBAN/EMA')).toBe('facebook');
  });

  it('detects Line', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 Line/14.2.0/IAB',
      ),
    ).toBe('line');
  });

  it('detects Snapchat', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Snapchat/12.80.0.45',
      ),
    ).toBe('snapchat');
  });

  it('detects Telegram mobile webview tokens but excludes TelegramBot', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 13; wv) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 TelegramAndroid/10.9.1',
      ),
    ).toBe('telegram');
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Telegram/10.10',
      ),
    ).toBe('telegram');
    expect(detectInAppBrowser('TelegramBot (like TwitterBot)')).toBeNull();
    expect(detectInAppBrowser('TelegramDesktop/4.16.0 (Linux x86_64)')).toBeNull();
  });
});
