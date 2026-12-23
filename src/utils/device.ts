export interface NavigatorLike {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly deviceMemory?: number;
}

function resolveNavigator(nav?: NavigatorLike): NavigatorLike | undefined {
  if (nav !== undefined) return nav;
  if (typeof navigator !== 'undefined') return navigator as NavigatorLike;
  return undefined;
}

/**
 * Detects iOS / iPadOS devices without misclassifying touch-screen Windows laptops.
 */
export function isIosOrIpadOs(nav?: NavigatorLike): boolean {
  const n = resolveNavigator(nav);
  if (!n) return false;
  const ua = n.userAgent ?? '';
  if (/iP(hone|ad|od)/i.test(ua)) {
    return true;
  }
  const platform = n.platform ?? '';
  const touchPoints = n.maxTouchPoints ?? 0;
  return platform === 'MacIntel' && touchPoints > 1;
}

export function isAndroid(nav?: NavigatorLike): boolean {
  const n = resolveNavigator(nav);
  if (!n) return false;
  return /Android/i.test(n.userAgent ?? '');
}

export function isMobileDevice(nav?: NavigatorLike): boolean {
  const n = resolveNavigator(nav);
  if (!n) return false;
  if (isIosOrIpadOs(n) || isAndroid(n)) return true;
  return /Mobile|Silk|BlackBerry|IEMobile|Opera Mini/i.test(n.userAgent ?? '');
}

export function getMaxBatchCount(nav?: NavigatorLike): number {
  return isMobileDevice(nav) ? 15 : 30;
}

/**
 * Returns conservative worker concurrency:
 * `1` on iOS/iPadOS, low-memory devices (`deviceMemory <= 4`), or when memory is unknown;
 * `3` otherwise.
 */
export function getConcurrency(nav?: NavigatorLike): number {
  const n = resolveNavigator(nav);
  if (!n) return 1;
  if (isIosOrIpadOs(n)) return 1;
  const mem = n.deviceMemory;
  if (mem === undefined || !Number.isFinite(mem) || mem <= 4) {
    return 1;
  }
  return 3;
}
