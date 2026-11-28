import {
  SCREENSHOT_SELECTION_PORT,
  type ScreenshotRegion,
  type ScreenshotSelectionLabels,
  type ScreenshotSelectionResult,
} from '@/lib/messaging';
import { SIDE_PANEL_PATH } from '@/lib/tab-panel-scope';

type SelectionPort = Parameters<Parameters<typeof browser.runtime.onConnect.addListener>[0]>[0];
type Point = { x: number; y: number };
const MIN_REGION_SIZE = 3;
const DIM_COLOR = 'rgba(0, 0, 0, .38)';

function visibleViewport() {
  const visual = window.visualViewport;
  return visual && visual.scale !== 1
    ? { left: visual.offsetLeft, top: visual.offsetTop, width: visual.width, height: visual.height }
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

export function handleScreenshotSelectionPort(port: SelectionPort): void {
  if (port.name !== SCREENSHOT_SELECTION_PORT || port.sender?.url !== browser.runtime.getURL(`/${SIDE_PANEL_PATH}`)) return;

  const controller = new AbortController();
  port.onDisconnect.addListener(() => controller.abort());
  const start = (labels: ScreenshotSelectionLabels) => {
    port.onMessage.removeListener(start);
    void selectScreenshotRegion(labels, controller.signal)
      .then(
        (region): ScreenshotSelectionResult => ({ region }),
        (error: unknown): ScreenshotSelectionResult => ({ error: String(error) }),
      )
      .then((result) => {
        if (!controller.signal.aborted) port.postMessage(result);
      })
      .catch(() => controller.abort());
  };
  port.onMessage.addListener(start);
}

function selectScreenshotRegion(
  labels: ScreenshotSelectionLabels,
  signal: AbortSignal,
): Promise<ScreenshotRegion | null> {
  if (signal.aborted || document.hidden) return Promise.resolve(null);

  const host = document.createElement('div');
  host.setAttribute('data-runi-screenshot-selection', '');
  const shadow = host.attachShadow({ mode: 'closed' });
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', labels.hint);
  Object.assign(dialog.style, {
    position: 'fixed', inset: 'auto',
    maxWidth: 'none', maxHeight: 'none', margin: '0', padding: '0', border: '0',
    overflow: 'hidden', background: DIM_COLOR,
    cursor: 'crosshair', touchAction: 'none', userSelect: 'none',
  });
  function resizeDialog() {
    const { left, top, width, height } = visibleViewport();
    Object.assign(dialog.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  }
  resizeDialog();
  const frame = document.createElement('div');
  Object.assign(frame.style, {
    position: 'absolute', display: 'none', pointerEvents: 'none',
    outline: '2px solid #fff', boxShadow: `0 0 0 200vmax ${DIM_COLOR}`,
  });
  const toolbar = document.createElement('div');
  Object.assign(toolbar.style, {
    position: 'absolute', top: '16px', left: '50%', transform: 'translateX(-50%)',
    maxWidth: 'calc(100% - 32px)', display: 'flex', alignItems: 'center', gap: '12px',
    borderRadius: '10px', padding: '8px 10px', background: '#171717', color: '#fafafa',
    font: '14px/1.4 system-ui, sans-serif', boxShadow: '0 4px 16px rgba(0, 0, 0, .25)',
    pointerEvents: 'none',
  });
  const hint = document.createElement('span');
  hint.textContent = labels.hint;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = labels.cancel;
  Object.assign(cancel.style, {
    pointerEvents: 'auto', cursor: 'pointer', padding: '4px 8px', whiteSpace: 'nowrap',
    font: 'inherit', color: 'inherit', border: '1px solid #737373', borderRadius: '6px', background: '#262626',
  });
  toolbar.append(hint, cancel);
  dialog.append(frame, toolbar);
  shadow.append(dialog);
  document.documentElement.append(host);

  return new Promise((resolve, reject) => {
    try {
      dialog.showModal();
    } catch (error) {
      host.remove();
      reject(error);
      return;
    }

    const events = new AbortController();
    const options = { signal: events.signal };
    let drag: { start: Point; pointerId: number } | undefined;
    let frameRequest = 0;

    function finish(region: ScreenshotRegion | null) {
      events.abort();
      cancelAnimationFrame(frameRequest);
      host.remove();
      resolve(region);
    }
    const stop = () => finish(null);
    signal.addEventListener('abort', stop, options);
    window.addEventListener('pagehide', stop, options);
    window.addEventListener('resize', resizeDialog, options);
    window.visualViewport?.addEventListener('resize', resizeDialog, options);
    window.visualViewport?.addEventListener('scroll', resizeDialog, options);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
    }, options);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      stop();
    }, options);
    cancel.addEventListener('click', stop, options);
    dialog.addEventListener('wheel', (event) => event.preventDefault(), options);

    function pointAt(event: PointerEvent): Point {
      const { left, top, width, height } = dialog.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(width, event.clientX - left)),
        y: Math.max(0, Math.min(height, event.clientY - top)),
      };
    }
    function regionAt(start: Point, { x, y }: Point) {
      return {
        x: Math.min(start.x, x), y: Math.min(start.y, y),
        width: Math.abs(start.x - x), height: Math.abs(start.y - y),
      };
    }
    dialog.addEventListener('pointerdown', (event) => {
      if (event.target === cancel || event.button !== 0 || drag || frameRequest) return;
      drag = { start: pointAt(event), pointerId: event.pointerId };
      dialog.setPointerCapture(event.pointerId);
      event.preventDefault();
    }, options);
    dialog.addEventListener('pointermove', (event) => {
      if (drag?.pointerId !== event.pointerId) return;
      const { x, y, width, height } = regionAt(drag.start, pointAt(event));
      dialog.style.background = 'transparent';
      Object.assign(frame.style, {
        left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, display: 'block',
      });
    }, options);
    dialog.addEventListener('pointerup', (event) => {
      if (drag?.pointerId !== event.pointerId) return;
      const region = regionAt(drag.start, pointAt(event));
      drag = undefined;
      if (region.width < MIN_REGION_SIZE || region.height < MIN_REGION_SIZE) {
        frame.style.display = 'none';
        dialog.style.background = DIM_COLOR;
        return;
      }
      // 等当前指针事件结束，再留一帧让浏览器绘制撤掉选区遮罩后的页面。
      frameRequest = requestAnimationFrame(() => {
        host.remove();
        frameRequest = requestAnimationFrame(() => {
          const pixelRatio = window.devicePixelRatio * (window.visualViewport?.scale ?? 1);
          finish({ ...region, pixelRatio });
        });
      });
    }, options);
    dialog.addEventListener('pointercancel', stop, options);
  });
}
