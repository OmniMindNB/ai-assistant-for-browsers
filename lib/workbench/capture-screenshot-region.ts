import { sendToContentScript } from '@/lib/agent/content-script-messaging';
import {
  SCREENSHOT_SELECTION_PORT,
  newMessageId,
  sendMessage,
  type CaptureScreenshotResult,
  type ScreenshotRegion,
  type ScreenshotSelectionLabels,
  type ScreenshotSelectionResult,
} from '@/lib/messaging';

export async function captureScreenshotRegion(
  tabId: number,
  labels: ScreenshotSelectionLabels,
  signal: AbortSignal,
): Promise<CaptureScreenshotResult | null> {
  const tab = await browser.tabs.get(tabId);
  if (signal.aborted) return null;
  if (!tab.active) throw new Error('目标标签页当前不可见。');

  const ready = await sendToContentScript(tabId, { id: newMessageId(), type: 'PREPARE_SCREENSHOT_SELECTION' });
  if (signal.aborted) return null;
  if (!ready?.ok) throw new Error(ready?.error);

  const port = browser.tabs.connect(tabId, { name: SCREENSHOT_SELECTION_PORT, frameId: 0 });
  let disconnected = false;
  let cancelSelection = () => {};
  const disconnect = () => {
    if (disconnected) return;
    disconnected = true;
    port.disconnect();
  };
  const abort = () => {
    disconnect();
    cancelSelection();
  };

  signal.addEventListener('abort', abort, { once: true });
  try {
    const region = await new Promise<ScreenshotRegion | null>((resolve, reject) => {
      cancelSelection = () => resolve(null);
      port.onDisconnect.addListener(() => {
        const error = browser.runtime.lastError?.message;
        disconnected = true;
        if (error) reject(new Error(error));
        else resolve(null);
      });
      port.onMessage.addListener((message: ScreenshotSelectionResult) => {
        if ('error' in message) reject(new Error(message.error));
        else resolve(message.region);
      });
      port.postMessage(labels);
    });
    if (!region || disconnected) return null;

    const response = await sendMessage<ScreenshotRegion, CaptureScreenshotResult>('CAPTURE_SCREENSHOT_REGION', region, tabId);
    if (disconnected) return null;
    if (!response?.ok || !response.data) throw new Error(response?.error);
    return response.data;
  } finally {
    signal.removeEventListener('abort', abort);
    disconnect();
  }
}
