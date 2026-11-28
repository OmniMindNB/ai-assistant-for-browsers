import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureScreenshot } from './screenshot-tab';

type Activation = { tabId: number; windowId: number };

describe('captureScreenshot', () => {
  const tab = { id: 7, windowId: 19, active: true };
  const dataUrl = 'data:image/png;base64,AQID';
  const get = vi.fn();
  const captureVisibleTab = vi.fn();
  const listeners = new Set<(info: Activation) => void>();

  beforeEach(() => {
    get.mockReset().mockResolvedValue(tab);
    captureVisibleTab.mockReset().mockResolvedValue(dataUrl);
    listeners.clear();
    vi.stubGlobal('browser', {
      tabs: {
        get,
        captureVisibleTab,
        onActivated: {
          addListener: (listener: (info: Activation) => void) => listeners.add(listener),
          removeListener: (listener: (info: Activation) => void) => listeners.delete(listener),
        },
      },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('captures the target tab in its own window', async () => {
    await expect(captureScreenshot(undefined, tab.id)).resolves.toEqual({ dataUrl });
    expect(captureVisibleTab).toHaveBeenCalledWith(tab.windowId, { format: 'png', quality: undefined });
    expect(listeners.size).toBe(0);
  });

  it('skips capture when the target tab is already inactive', async () => {
    get.mockResolvedValue({ ...tab, active: false });
    await expect(captureScreenshot(undefined, tab.id)).rejects.toThrow('无法截图');
    expect(captureVisibleTab).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it('discards the capture when another tab becomes active even if the user switches back', async () => {
    captureVisibleTab.mockImplementation(async () => {
      for (const listener of listeners) {
        listener({ windowId: tab.windowId, tabId: 8 });
        listener({ windowId: tab.windowId, tabId: tab.id });
      }
      return dataUrl;
    });

    await expect(captureScreenshot(undefined, tab.id)).rejects.toThrow('无法截图');
    expect(listeners.size).toBe(0);
  });
});
