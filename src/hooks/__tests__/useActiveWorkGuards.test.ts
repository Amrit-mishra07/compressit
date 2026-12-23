// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useActiveWorkGuards } from '../useActiveWorkGuards';

// Tell React 19 testing environment that act() is supported.
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ active }: { active: boolean }) {
  useActiveWorkGuards(active);
  return null;
}

describe('useActiveWorkGuards', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator as object, 'wakeLock');
  });

  it('registers beforeunload only while active and removes it when idle', async () => {
    await act(async () => {
      root.render(createElement(Harness, { active: false }));
    });

    const idleEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(idleEvent);
    expect(idleEvent.defaultPrevented).toBe(false);

    await act(async () => {
      root.render(createElement(Harness, { active: true }));
    });

    const activeEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(activeEvent);
    expect(activeEvent.defaultPrevented).toBe(true);

    await act(async () => {
      root.render(createElement(Harness, { active: false }));
    });

    const afterIdleEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(afterIdleEvent);
    expect(afterIdleEvent.defaultPrevented).toBe(false);
  });

  it('acquires wake lock while active and visible, releases on unmount, and re-acquires on visibilitychange', async () => {
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const requestMock = vi.fn(async () => {
      const release = vi.fn(async () => {});
      releases.push(release);
      return {
        release,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    });

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestMock },
    });

    await act(async () => {
      root.render(createElement(Harness, { active: true }));
    });

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith('screen');

    // Tab becomes hidden -> release current sentinel
    visibility = 'hidden';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(releases[0]).toHaveBeenCalledTimes(1);

    // Tab becomes visible again while still active -> re-acquire sentinel
    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requestMock).toHaveBeenCalledTimes(2);

    // Becoming idle releases the second sentinel
    await act(async () => {
      root.render(createElement(Harness, { active: false }));
    });
    expect(releases[1]).toHaveBeenCalledTimes(1);
  });

  it('silently ignores rejected wake lock requests and missing API', async () => {
    const requestMock = vi.fn(async () => {
      throw new DOMException('Not allowed', 'NotAllowedError');
    });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestMock },
    });

    await expect(
      act(async () => {
        root.render(createElement(Harness, { active: true }));
      }),
    ).resolves.toBeUndefined();
    expect(requestMock).toHaveBeenCalledTimes(1);

    Reflect.deleteProperty(navigator as object, 'wakeLock');
    await expect(
      act(async () => {
        root.render(createElement(Harness, { active: false }));
        root.render(createElement(Harness, { active: true }));
      }),
    ).resolves.toBeUndefined();
  });

  it('releases a wake lock resolved after unmount', async () => {
    let resolveRequest!: (value: {
      release: () => Promise<void>;
      addEventListener: () => void;
      removeEventListener: () => void;
    }) => void;

    const release = vi.fn(async () => {});
    const requestMock = vi.fn(
      () =>
        new Promise<{
          release: () => Promise<void>;
          addEventListener: () => void;
          removeEventListener: () => void;
        }>((resolve) => {
          resolveRequest = resolve;
        }),
    );

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestMock },
    });

    await act(async () => {
      root.render(createElement(Harness, { active: true }));
    });

    await act(async () => {
      root.render(createElement(Harness, { active: false }));
    });

    await act(async () => {
      resolveRequest({
        release,
        addEventListener: () => {},
        removeEventListener: () => {},
      });
    });

    expect(release).toHaveBeenCalledTimes(1);
  });
});
