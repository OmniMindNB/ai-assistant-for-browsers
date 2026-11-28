import type { CaptureScreenshotPayload } from '../messaging';
import { resolveTargetTab } from './tab-target';

const TAB_CHANGED_ERROR = '目标标签页当前不是可见标签页，无法截图。请切换回该标签页后重试。';

export async function captureScreenshot(
  payload: CaptureScreenshotPayload | undefined,
  tabId: number,
): Promise<{ dataUrl: string }> {
  const tab = await resolveTargetTab(tabId);
  if (!tab.active) throw new Error(TAB_CHANGED_ERROR);

  // Chrome 按窗口截取活动标签页。用户在捕获期间切走再切回时，仅检查最终的活动页会漏掉切换。
  let switchedAway = false;
  const onActivated = (info: { windowId: number; tabId: number }) => {
    if (info.windowId === tab.windowId && info.tabId !== tabId) switchedAway = true;
  };
  browser.tabs.onActivated.addListener(onActivated);
  try {
    const format = payload?.format ?? 'png';
    const dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, {
      format,
      quality: format === 'jpeg' ? payload?.quality : undefined,
    });
    const current = await resolveTargetTab(tabId);
    if (switchedAway || !current.active || current.windowId !== tab.windowId) throw new Error(TAB_CHANGED_ERROR);
    return { dataUrl };
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
  }
}
