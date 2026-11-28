import { create } from 'zustand';
import {
  sendMessage,
  type ActiveTabInfo,
  type ListWindowTabsResult,
  type MessageResponse,
  type PageContent,
  type PageSelection,
} from '@/lib/messaging';
import {
  buildTabRefContext,
  planTabRefBudget,
  type ReferencableTab,
  type TabRefSnapshot,
} from '@/lib/chat/tab-reference';
import {
  ensureDevProvider,
  getActiveProvider,
  loadSettings,
  providerModels,
  type ProviderConfig,
} from '@/lib/settings';
import {
  deleteConversation as deleteConversationRecord,
  getConversationMessages,
  listConversations,
  type ConversationRecord,
} from '@/lib/db';
import {
  findMessageIndex,
  findPrecedingUserMessage,
  isEditableMessage,
  restoreStrippedReasoning,
  type ChatMessage,
} from '@/lib/chat/messages';
import { buildSystemPrompt } from '@/lib/agent/system-prompt';
import {
  DEFAULT_TOOL_BUDGET_PROFILE_ID,
  loadToolBudgetProfileId,
  resolveToolBudgetProfile,
} from '@/lib/agent/budget-profile';
import { buildShortcutExecution, MAX_SHORTCUT_SELECTION_CHARS } from '@/lib/chat/shortcut-prompts';
import { planPagePrefetch, type PagePrefetchPlan } from '@/lib/chat/page-prefetch';
import { type ActivityStep } from '@/lib/agent/activity-steps';
import { getConversationIdForTab, setConversationIdForTab } from '@/lib/agent/tab-conversation';
import { clearTabSession, loadTabSession, saveTabSession } from '@/lib/agent/tab-session-storage';
import { createTabSession, MAX_REFERENCED_TABS } from '@/lib/agent/tab-session';
import { supportsVision } from '@/lib/agent/vision';
import { clearPendingAskForTab, getPendingAskForTab, pendingAskStorageKey } from '@/lib/agent/tab-pending-ask';
import {
  buildReplyQuoteTemplate,
  buildSelectionAskTemplate,
  truncateSelectionText,
  type QuoteSource,
} from '@/lib/selection-ask';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  buildPendingAttachmentText,
  classifyFile,
  hasBusyAttachments,
  isAttachmentReady,
  readAttachment,
  toMessageAttachment,
  toPendingImageContent,
  type MessageAttachment,
  type PendingAttachment,
} from '@/lib/chat/attachments';
import { PdfParseQueue } from '@/lib/chat/pdf-parse-queue';
import {
  MAX_ATTACHMENT_PDF_BYTES,
  MAX_ATTACHMENT_PDF_TEXT_CHARS,
  type PdfExtractionResult,
} from '@/lib/chat/pdf-extractor';
import { extractPdfAttachment } from '@/lib/chat/pdfjs-runtime';
import type { ImageContent } from '@earendil-works/pi-ai';
import { getCurrentLocale, t } from '@/lib/i18n';
import { loadRedactionSettings } from '@/lib/redaction';
import { buildConversationExport, exportFileName, renderConversationExportMarkdown } from '@/lib/chat/conversation-export';
import { downloadTextFile } from '@/lib/workbench/download-file';
import { captureScreenshotRegion } from '@/lib/workbench/capture-screenshot-region';
import { isCurrentTabReadable } from '@/lib/current-tab-readability';
import {
  BUILTIN_SUMMARIZE_ID,
  BUILTIN_TRANSLATE_ID,
  loadShortcutConfigs,
  resolveShortcut,
  type ResolvedShortcut,
  type ShortcutConfig,
} from '@/lib/shortcuts';
import {
  AGENT_RUN_PORT_NAME,
  type PanelToBackground,
  type BackgroundToPanel,
  type SnapshotMessage,
  type PendingConfirmation,
  type PendingQuestion,
} from '@/lib/agent/run-port-protocol';

export type UIMessage = ChatMessage;

export type { ActivityStep } from '@/lib/agent/activity-steps';

export type { PendingConfirmation, PendingQuestion };

export type PageContextState =
  | { status: 'loading' }
  | { status: 'available'; tabId: number; title: string; url: string; favIconUrl?: string }
  | { status: 'restricted'; tabId: number; title: string; url: string; favIconUrl?: string }
  | { status: 'error'; message: string };

/** 面板侧的引用条目。snapshotSent 决定这一轮要不要再抓一次正文——授权持续，快照只注入一次。 */
export interface TabReference extends ReferencableTab {
  snapshotSent: boolean;
}

interface ChatState {
  messages: UIMessage[];
  activitySteps: ActivityStep[];
  /** 每次消费一条划词提问 pending ask 后设为 Date.now()；WorkbenchComposer 据此判断"该聚焦输入框了"。 */
  pendingFocusToken: number;
  /**
   * 选区类快捷指令点下去时页面上没选中文字，就设为 Date.now()；App 据此弹一条自动消失的轻提示。
   * 不走 error：错误横幅带"重试"，可没选中文字时重试只会再失败一次。
   */
  selectionHintToken: number;
  /** 划词提问消费到的待引用文字（裁剪后）；作为独立卡片显示在输入框上方，不混入 input。 */
  quotedSelection: string | null;
  /** 与 quotedSelection 成对：选区在页面上所在的段落（已脱敏），只拼进发给模型的提问，不显示、不落库。 */
  quotedContext: string | null;
  /** quotedSelection 的来源：网页划词是 page，在侧边栏里选中助手回复追问是 reply；决定提示词模板。 */
  quotedSource: QuoteSource;
  /** 待发送附件的瞬态生命周期；只有 ready 元数据会进入历史。 */
  pendingAttachments: PendingAttachment[];
  /** 用户在 @ 选择器里点选的只读引用标签页；随每轮 startRun 全量同步给 background。 */
  referencedTabs: TabReference[];
  busy: boolean;
  error: string | null;
  /** 重试上一次导致 `error` 的动作（重新解析 tab/取选区/发送等前置失败），供顶部错误横幅的重试按钮调用；无可重试动作或 error 已清空时为 null。 */
  retryAction: (() => void) | null;
  pendingConfirmation: PendingConfirmation | null;
  pendingQuestion: PendingQuestion | null;
  provider: ProviderConfig | null;
  /** 全部已配置 Provider（输入框选择器枚举用） */
  providers: ProviderConfig[];
  /** 输入框当前选中的 Provider（运行时覆盖，默认回退到 active） */
  selectedProviderId: string | null;
  /** 输入框当前选中的模型 */
  selectedModel: string;
  conversationId: string;
  conversations: ConversationRecord[];
  shortcuts: ShortcutConfig[];
  shortcutErrors: string[];
  pageContext: PageContextState;
  clearQuotedSelection: () => void;
  /** 把侧边栏里选中的一段助手回复设为待发送引用（追问），并让输入框获得焦点。 */
  quoteReply: (text: string) => void;
  addAttachmentFiles: (files: FileList | File[]) => Promise<void>;
  capturePageScreenshot: () => Promise<void>;
  removeAttachment: (id: string) => void;
  retryAttachment: (id: string) => Promise<void>;
  disposeAttachments: () => void;
  refreshProvider: () => Promise<void>;
  refreshShortcuts: () => Promise<void>;
  refreshPageContext: () => Promise<void>;
  setSelectedProvider: (id: string) => void;
  setSelectedModel: (model: string) => void;
  selectProviderAndModel: (providerId: string, model: string) => void;
  send: (text: string, options?: { withoutBrowserTools?: boolean }) => Promise<boolean>;
  /** 成功发起（截断+提交）返回 true；任一前置校验失败返回 false，调用方据此决定是否关闭编辑框。 */
  editMessage: (id: string, newContent: string) => Promise<boolean>;
  /** 重新生成某条 assistant 回复：找到它前面最近一条 user 消息，原样重发（等价于免打开编辑框的 editMessage）。 */
  regenerate: (assistantId: string) => Promise<boolean>;
  runShortcut: (shortcut: ShortcutConfig, options?: { supplement?: string }) => Promise<void>;
  stop: () => void;
  clear: () => void;
  refreshConversations: () => Promise<void>;
  openConversation: (id: string) => Promise<boolean>;
  removeConversation: (id: string) => Promise<void>;
  clearAllConversations: () => Promise<void>;
  /**
   * 把一个会话导出成排查问题用的 .md（ref: 2026-09-24-conversation-export-design.md §5）。统一读 IndexedDB，不读面板内存。
   * 失败时返回给用户看的错误文案，成功返回 null。不写进 store 的 error：那是运行错误的位置
   * （消息流里、带重试），导出失败是一次性反馈，由面板弹成轻提示。
   */
  exportConversation: (id: string) => Promise<string | null>;
  /**
   * 第二个参数是确认卡上“本次任务内不再询问”的勾选状态：随 respondConfirm 一起发
   * 给 background，由确认门按 kind 记入本 run 的静默决定
   * （ref: 2026-11-14-confirm-silence-for-run-design.md）。takeover 卡不会传它。
   */
  respondToConfirmation: (approved: boolean, silenceForRun?: boolean) => void;
  respondToQuestion: (answer: string) => void;
  restoreTabConversation: () => Promise<void>;
  loadReferencableTabs: () => Promise<ReferencableTab[]>;
  addTabReference: (tab: ReferencableTab) => void;
  removeTabReference: (id: number) => void;
}

interface ConversationOrigin {
  conversationId: string;
  conversationEpoch: number;
}

// 真正的运行状态（Agent 实例、pending confirmation/question 的 resolver、活动步骤）现在都
// 在 background 的 run-registry.ts 里；面板这份 ActiveRun 只剩下"用来过滤过期事件"的身份信息
// （ref: docs/superpowers/specs/2026-09-01-agent-run-in-background-design.md）。
interface ActiveRun {
  id: number;
  origin: ConversationOrigin;
  tabId: number;
}
let activeRun: ActiveRun | null = null;

type RunPort = ReturnType<typeof browser.runtime.connect>;

let runPort: RunPort | null = null;
/** connectRunPort 的入参留存下来，好让 onDisconnect 里的自动重连不需要调用方再传一次。 */
let runPortTabId: number | null = null;
let runPortSet: StoreSet | null = null;
let runPortGet: StoreGet | null = null;
/** Port 暂时不可用期间攒下的消息；重连成功后按序补发，绝不静默丢弃用户动作。
 * 有意不设上限：这里排队的都是用户亲手触发的动作（发送/停止/确认），为了"防止无界增长"
 * 而丢掉其中任何一条，正是本次要修的问题本身；而面板文档本身生命周期很短，
 * 且 runtime.connect() 会顺带把 service worker 唤醒，队列实际上很难堆起来。 */
const pendingPortMessages: PanelToBackground[] = [];
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
/** 握手期等待 background 对 `hello` 的回包（snapshot 或 noRun）。 */
let pendingHello: ((snapshot: SnapshotMessage | undefined) => void) | null = null;

/** background 正常情况下会立刻回 `hello`（同进程消息传递），这个超时只是"背景完全不回话"
 * 时的兜底，避免面板挂载被无限期卡住。 */
const HELLO_REPLY_TIMEOUT_MS = 300;
/** 断线后重连的延迟：给 Chrome 一点时间把 service worker 拉起来，也避免背景真的不可达时
 * 变成一个紧凑的重连热循环。 */
const RECONNECT_DELAY_MS = 250;

/** 用户没输入问题时代替问题的默认提示：有引用就让模型就引用作答，否则是只有附件。 */
function emptyQuestionPrompt(quoted: string | null, source: QuoteSource = 'page'): string {
  if (!quoted) return t('store.attachmentOnlyPrompt');
  return source === 'reply' ? t('store.replyQuoteOnlyPrompt') : t('store.quoteOnlyPrompt');
}

/** 按引用来源拼引用模板：网页划词可带所在段落，追问回复不带（整条回复已在历史里）。 */
function buildQuoteTemplate(quoted: string, source: QuoteSource, context?: string | null): string {
  return source === 'reply'
    ? buildReplyQuoteTemplate(quoted, t)
    : buildSelectionAskTemplate(quoted, t, context ?? undefined);
}

function flushPendingPortMessages(): void {
  if (!runPort) return;
  while (pendingPortMessages.length > 0) {
    const message = pendingPortMessages[0];
    try {
      runPort.postMessage(message);
    } catch {
      // 刚建好的连接又断了：留在队列里等下一次重连，不丢。
      return;
    }
    pendingPortMessages.shift();
  }
}

/** 真正建立连接。成功返回 true；`browser.runtime.connect` 本身抛错（背景不可达）返回 false。 */
function openRunPort(): boolean {
  if (runPortTabId === null) return false;
  const tabId = runPortTabId;
  try {
    const port = browser.runtime.connect({ name: AGENT_RUN_PORT_NAME });
    runPort = port;
    port.onMessage.addListener(handleRunPortMessage);
    port.onDisconnect.addListener(() => {
      // MV3 会定期回收空闲的 service worker，并断开挂在它上面的每一个 Port；扩展更新和
      // 崩溃也是同一条路径。断开不代表 run 结束（background 侧 detachPort 明确不清理
      // RunState），面板要做的只是重新连上去继续订阅。
      if (runPort !== port) return;
      runPort = null;
      scheduleReconnect();
    });
    // 这里直接 postMessage 而不走 postToRunPort：hello 必须是这条连接上的第一条消息，
    // 不能排在队列里补发的那些后面。
    port.postMessage({ type: 'hello', tabId } satisfies PanelToBackground);
    flushPendingPortMessages();
    return true;
  } catch {
    runPort = null;
    return false;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null || runPortTabId === null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (runPort) return;
    if (!openRunPort()) scheduleReconnect();
  }, RECONNECT_DELAY_MS);
}

/**
 * 往 Port 发一条消息。Port 断了就地重连并重发；重连也失败就入队，等下一次重连补发。
 * 绝不能让用户的动作（发送、停止、确认卡片的批准/拒绝）在 Port 恰好处于断开状态时
 * 静默消失，或者抛一个没人接的 "Attempting to use a disconnected port object"。
 */
function postToRunPort(message: PanelToBackground): void {
  if (!runPort && !openRunPort()) {
    pendingPortMessages.push(message);
    scheduleReconnect();
    return;
  }
  try {
    runPort!.postMessage(message);
    return;
  } catch {
    runPort = null;
  }
  if (openRunPort()) {
    try {
      runPort!.postMessage(message);
      return;
    } catch {
      runPort = null;
    }
  }
  pendingPortMessages.push(message);
  scheduleReconnect();
}

/** 把一次会话删除（或删除失败后的撤销）同步给 background 的落盘闸门。 */
function notifyConversationDeleted(conversationId: string, deleted: boolean): void {
  // Port 从未建立过（restoreTabConversation 还没跑）时无从发送，也无从入队——
  // 那种时刻 background 里不可能有本面板发起的 run。
  if (runPortTabId === null) return;
  postToRunPort({ type: 'conversationDeleted', tabId: runPortTabId, conversationId, deleted });
}

function handleRunPortMessage(raw: unknown): void {
  const message = raw as BackgroundToPanel;
  // orphanResolved 目前不会被触发（见 background.ts 的注释），面板不处理这个分支——
  // 孤儿恢复写回 Dexie 后，下次这个 tab 的会话被打开时会照常从历史里读到那条 failure 消息。
  if (message.type !== 'snapshot' && message.type !== 'noRun') return;
  if (pendingHello) {
    // 握手回包：交给 restoreTabConversation 决定是采用这份快照还是走 Dexie 路径，
    // 不在这里 applySnapshot——此刻 activeRun 还没建好，applySnapshot 只会把它丢掉。
    const resolve = pendingHello;
    pendingHello = null;
    resolve(message.type === 'snapshot' ? message : undefined);
    return;
  }
  if (message.type === 'snapshot') applySnapshot(message);
}

/** panelTabId 解析出来之后调用一次（见 restoreTabConversation），建立与 background 的
 * 持久连接。面板文档被销毁时这个 Port 自然断开，不需要显式清理——不影响 background 里
 * 的 run 继续跑，见 lib/agent/run-registry.ts 的 detachPort 文档注释。
 *
 * 返回值是 background 对 `hello` 的回包：有存活 run 时是它的当前快照，没有时是 undefined。
 * 调用方必须等这个回包再决定怎么恢复 UI，否则面板重开后从 Dexie 读到的旧历史会盖掉
 * 正在跑的那一轮（本次修复的 bug 本身）。 */
function connectRunPort(tabId: number, set: StoreSet, get: StoreGet): Promise<SnapshotMessage | undefined> {
  runPortTabId = tabId;
  runPortSet = set;
  runPortGet = get;
  return new Promise<SnapshotMessage | undefined>((resolve) => {
    let settled = false;
    const finish = (snapshot: SnapshotMessage | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pendingHello === handler) pendingHello = null;
      resolve(snapshot);
    };
    const handler = (snapshot: SnapshotMessage | undefined): void => finish(snapshot);
    const timer = setTimeout(() => finish(undefined), HELLO_REPLY_TIMEOUT_MS);
    pendingHello = handler;
    if (!openRunPort()) {
      // 连不上背景：不必白等超时，直接按"没有存活 run"处理，重连由 scheduleReconnect 继续。
      scheduleReconnect();
      finish(undefined);
    }
  });
}

/**
 * 面板重开时发现 background 手上还有这个 tab 的 run：直接用它的快照重建整个 UI，
 * 并**跳过**从 Dexie 读历史那条路径。
 *
 * 为什么必须跳过：`RunSnapshot.messages` 按协议就是这一轮的完整权威历史，而 Dexie 里那份
 * 可能落后（流式增量还没等到 message_end）；更要命的是 openConversation 会顺手
 * set({ busy:false, activitySteps: [] })，正在跑的那一轮会被"恢复历史"这个动作抹掉。
 */
function adoptLiveRunSnapshot(snapshot: SnapshotMessage, set: StoreSet): void {
  conversationEpoch += 1;
  const run: ActiveRun = {
    id: ++runEpoch,
    origin: { conversationId: snapshot.conversationId, conversationEpoch },
    tabId: snapshot.tabId,
  };
  activeRun = run;
  // 与 openConversation 的恢复路径同一个理由：这是"面板文档重建后重新挂上同一个会话"，
  // 不是用户切换会话，不能让 useChat.subscribe 顺手 clearTabSession —— 那会把正在跑的
  // 这一轮追踪的标签页列表清空。
  restoringSavedConversation = true;
  try {
    set({
      conversationId: snapshot.conversationId,
      messages: snapshot.messages,
      activitySteps: snapshot.activitySteps,
      pendingConfirmation: snapshot.pendingConfirmation,
      pendingQuestion: snapshot.pendingQuestion,
      busy: snapshot.busy,
      error: null,
    });
  } finally {
    restoringSavedConversation = false;
  }
  // 极小的时间窗：run 恰好在我们连上的那一刻收尾完毕，background 回的是一份 busy:false
  // 的终局快照。照常收下最终消息，然后立刻把 activeRun 归位。
  if (!snapshot.busy) settleRun(run);
}

function applySnapshot(snapshot: SnapshotMessage): void {
  const set = runPortSet;
  const get = runPortGet;
  if (!set || !get) return;
  const run = activeRun;
  if (!run || run.tabId !== snapshot.tabId || !isCurrentOrigin(run.origin, get)) return;
  set({
    // 运行中的快照去掉了历史消息的推理（见 lib/agent/reasoning.ts 的 stripHistoryReasoning），按 id 补回。
    messages: restoreStrippedReasoning(get().messages, snapshot.messages),
    activitySteps: snapshot.activitySteps,
    pendingConfirmation: snapshot.pendingConfirmation,
    pendingQuestion: snapshot.pendingQuestion,
    busy: snapshot.busy,
  });
  if (!snapshot.busy) settleRun(run);
}
let runEpoch = 0;
let conversationEpoch = 0;
/** 侧边栏面板自己绑定的 tabId；挂载时解析一次并缓存，用于把 conversationId 变化写回对应 tab 的映射。 */
let panelTabId: number | null = null;
let pendingAskReady = false;
let pendingAskConsumption = Promise.resolve();
/** true 只在 restoreTabConversation() 内部恢复已保存对话期间。
 * 这段时间 conversationId 的变化是"面板文档重建后重新挂载同一个对话"，
 * 不是真正的对话切换/清空——useChat.subscribe 靠这个标志跳过 clearTabSession，
 * 否则每次面板因为浏览器切走 tab 焦点而被销毁重建，追踪的标签页列表都会被清空。 */
let restoringSavedConversation = false;
/** 只允许最近一次页面上下文刷新更新 UI，避免慢响应覆盖用户主动重试。 */
let pageContextRequestId = 0;
let providerRequestId = 0;
let conversationOpenRequestId = 0;
const conversationMutationTails = new Map<string, Promise<void>>();
const successfulDeletedConversationIds = new Set<string>();
const pendingDeletionGenerations = new Map<string, number>();
let conversationMutationGeneration = 0;
const pdfParseQueue = new PdfParseQueue(2);
let screenshotSelection: { id: string; controller: AbortController } | undefined;

type StoreSet = (
  partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>),
) => void;
type StoreGet = () => ChatState;

function enqueueConversationMutation(id: string, mutation: () => Promise<void>): Promise<void> {
  const previous = conversationMutationTails.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(mutation);
  const tail = next.catch(() => undefined);
  conversationMutationTails.set(id, tail);
  void tail.finally(() => {
    if (conversationMutationTails.get(id) === tail) conversationMutationTails.delete(id);
  });
  return next;
}

function beginConversationDeletion(id: string): Promise<void> {
  const generation = ++conversationMutationGeneration;
  pendingDeletionGenerations.set(id, generation);
  return enqueueConversationMutation(id, async () => {
    try {
      await deleteConversationRecord(id);
      successfulDeletedConversationIds.add(id);
      if (pendingDeletionGenerations.get(id) === generation) pendingDeletionGenerations.delete(id);
    } catch (error) {
      if (pendingDeletionGenerations.get(id) === generation) pendingDeletionGenerations.delete(id);
      throw error;
    }
  });
}

function captureConversationOrigin(get: () => ChatState): ConversationOrigin {
  return { conversationId: get().conversationId, conversationEpoch };
}

function isCurrentOrigin(origin: ConversationOrigin, get: () => ChatState): boolean {
  return conversationEpoch === origin.conversationEpoch && get().conversationId === origin.conversationId;
}

function replacePendingAttachment(
  set: StoreSet,
  id: string,
  taskId: string,
  replace: (current: Extract<PendingAttachment, { taskId: string }>) => PendingAttachment,
): void {
  set((state) => ({
    pendingAttachments: state.pendingAttachments.map((item) =>
      item.id === id && 'taskId' in item && item.taskId === taskId ? replace(item) : item,
    ),
  }));
}

function cancelPendingAttachments(items: PendingAttachment[]): void {
  for (const item of items) {
    if (item.status === 'queued' || item.status === 'parsing') pdfParseQueue.cancel(item.taskId);
  }
}

async function parseReservedPdf(
  set: StoreSet,
  get: StoreGet,
  reserved: Extract<PendingAttachment, { status: 'queued' | 'parsing' }>,
  origin: ConversationOrigin,
): Promise<void> {
  const current = get().pendingAttachments.find((item) => item.id === reserved.id);
  if (
    !isCurrentOrigin(origin, get) ||
    !current ||
    !('taskId' in current) ||
    current.taskId !== reserved.taskId
  ) return;

  let result: PdfExtractionResult;
  try {
    result = await pdfParseQueue.enqueue(reserved.taskId, (signal) => {
      replacePendingAttachment(set, reserved.id, reserved.taskId, (item) => ({
        ...item,
        status: 'parsing',
      } as PendingAttachment));
      return extractPdfAttachment(reserved.file, {
        maxChars: MAX_ATTACHMENT_PDF_TEXT_CHARS,
        signal,
        onProgress: (completedPages, pageCount) => replacePendingAttachment(
          set,
          reserved.id,
          reserved.taskId,
          (item) => ({ ...item, status: 'parsing', completedPages, pageCount } as PendingAttachment),
        ),
      });
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    result = { ok: false, reason: 'parse-failed' };
  }

  if (!isCurrentOrigin(origin, get)) return;
  replacePendingAttachment(set, reserved.id, reserved.taskId, (item) => result.ok ? {
    id: item.id,
    name: item.name,
    mimeType: 'application/pdf',
    size: item.size,
    kind: 'pdf',
    status: 'ready',
    attachment: {
      id: item.id,
      name: item.name,
      mimeType: 'application/pdf',
      size: item.size,
      kind: 'pdf',
      pageCount: result.value.pageCount,
      extractedChars: result.value.extractedChars,
      truncated: result.value.truncated,
    },
    transientText: result.value.text,
  } : {
    id: item.id,
    name: item.name,
    mimeType: 'application/pdf',
    size: item.size,
    kind: 'pdf',
    status: 'error',
    file: reserved.file,
    reason: result.reason,
    retryable: result.reason === 'read-failed' || result.reason === 'parse-failed',
  });
}

function isCurrentRun(run: ActiveRun, get: () => ChatState): boolean {
  return activeRun?.id === run.id && isCurrentOrigin(run.origin, get);
}

function settleRun(run: ActiveRun): void {
  if (activeRun?.id !== run.id) return;
  activeRun = null;
}

function invalidateActiveRun(
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
): void {
  const run = activeRun;
  if (!run) return;
  activeRun = null;
  postToRunPort({ type: 'stop', tabId: run.tabId });
  if (isCurrentOrigin(run.origin, get)) {
    set({ busy: false, pendingConfirmation: null, pendingQuestion: null, activitySteps: [] });
  }
}

/** 返回整个 ActiveTabInfo 而不只是 id：标题和地址会注入系统提示词的 <runtime_context>，省掉一次工具调用。 */
async function resolveActiveTab(): Promise<ActiveTabInfo> {
  const res = (await sendMessage('GET_ACTIVE_TAB')) as MessageResponse<ActiveTabInfo>;
  if (!res.ok || typeof res.data?.id !== 'number') {
    throw new Error(res.error ?? t('store.noActiveTab'));
  }
  return res.data;
}

/**
 * 消费某个 tab 的划词提问 pending 数据：面板挂载时（restoreTabConversation）、以及面板已经打开时
 * 收到新的 pending 写入（下方的 storage.onChanged 监听器）都会调用它。
 * 用 useChat.setState 而不是闭包里的 set，是因为模块级监听器拿不到 set/get；两者等价——
 * 调用发生时 useChat 早已构造完成。
 */
function consumePendingAskForTab(tabId: number): Promise<void> {
  // 面板恢复和 storage 事件可能同时看到这一条记录。串行读取和删除，避免重复翻译。
  const consume = pendingAskConsumption.then(() => applyPendingAskForTab(tabId));
  pendingAskConsumption = consume.catch(() => undefined);
  return consume;
}

async function applyPendingAskForTab(tabId: number): Promise<void> {
  if (panelTabId !== tabId || !pendingAskReady) return;
  const pendingAsk = await getPendingAskForTab(tabId);
  if (!pendingAsk) return;
  await clearPendingAskForTab(tabId);
  if (panelTabId !== tabId || !pendingAskReady) return;
  if (pendingAsk.action === 'translate') {
    const { text } = pendingAsk;
    const { setState: set, getState: get } = useChat;
    const resolved = resolveShortcut({
      id: BUILTIN_TRANSLATE_ID, origin: 'builtin', scope: 'selection', customized: false,
    }, t);
    const origin = captureConversationOrigin(get);
    async function translateSelection(): Promise<void> {
      if (panelTabId !== tabId || !isCurrentOrigin(origin, get)) return;
      const retry = () => { void translateSelection(); };
      if (get().busy || activeRun || hasBusyAttachments(get().pendingAttachments)) {
        set({ error: t('store.selectionTranslationBusy'), retryAction: retry });
        return;
      }
      await runResolvedShortcut(set, get, resolved, {
        presetSelection: text,
        presetTab: { id: tabId },
        retry,
      });
    }
    await translateSelection();
    return;
  }
  useChat.setState({
    quotedSelection: truncateSelectionText(pendingAsk.text),
    quotedContext: pendingAsk.context ?? null,
    quotedSource: 'page',
    pendingFocusToken: Date.now(),
  });
}

function genConversationId(): string {
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// 单调自增序号：openConversation 会在同一毫秒内为一批消息连续调用 genMessageId，
// 仅靠 Date.now() + 6 位随机 base36 在低概率下会撞车，重复的 React key 是真实的渲染 bug。
// 加一个每次调用必增的序号后缀即可让同一次运行内的 id 严格唯一，代价可以忽略。
let messageIdSeq = 0;

function genMessageId(): string {
  messageIdSeq += 1;
  return `m-${Date.now()}-${messageIdSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeMessage(
  role: 'user' | 'assistant',
  content: string,
  kind?: 'input' | 'action',
  quotedText?: string,
  attachments?: MessageAttachment[],
): UIMessage {
  return { id: genMessageId(), role, content, createdAt: Date.now(), kind, quotedText, attachments };
}

export const useChat = create<ChatState>((set, get) => ({
  messages: [],
  activitySteps: [],
  pendingFocusToken: 0,
  selectionHintToken: 0,
  quotedSelection: null,
  quotedContext: null,
  quotedSource: 'page',
  pendingAttachments: [],
  referencedTabs: [],
  busy: false,
  error: null,
  retryAction: null,
  pendingConfirmation: null,
  pendingQuestion: null,
  provider: null,
  providers: [],
  selectedProviderId: null,
  selectedModel: '',
  conversationId: genConversationId(),
  conversations: [],
  shortcuts: [],
  shortcutErrors: [],
  pageContext: { status: 'loading' },

  clearQuotedSelection: () => set({ quotedSelection: null, quotedContext: null, quotedSource: 'page' }),

  quoteReply: (text) => {
    const quoted = truncateSelectionText(text);
    if (!quoted) return;
    set({ quotedSelection: quoted, quotedContext: null, quotedSource: 'reply', pendingFocusToken: Date.now() });
  },

  capturePageScreenshot: async () => {
    const { busy, pendingAttachments } = get();
    if (busy || activeRun || hasBusyAttachments(pendingAttachments)) return;
    if (pendingAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      set({ error: t('workbench.attachmentLimitReached', { max: MAX_ATTACHMENTS_PER_MESSAGE }), retryAction: null });
      return;
    }
    const tabId = panelTabId;
    if (tabId === null) {
      set({ error: t('workbench.screenshotFailed'), retryAction: null });
      return;
    }

    const id = crypto.randomUUID();
    const name = t('workbench.screenshotName');
    const pending = { id, name, kind: 'image', status: 'capturing' } as const;
    const selection = { id, controller: new AbortController() };
    screenshotSelection = selection;
    set({ pendingAttachments: [...pendingAttachments, pending], error: null, retryAction: null });

    try {
      const screenshot = await captureScreenshotRegion(tabId, {
        hint: t('workbench.screenshotSelectionHint'),
        cancel: t('common.cancel'),
      }, selection.controller.signal);
      if (!get().pendingAttachments.includes(pending)) return;
      if (!screenshot || panelTabId !== tabId) {
        get().removeAttachment(id);
        return;
      }

      const { dataUrl, base64, mimeType } = screenshot;
      const base = { id, name, kind: 'image', size: atob(base64).length, mimeType } as const;
      const ready: PendingAttachment = { ...base, status: 'ready', attachment: { ...base, dataUrl } };
      set((state) => ({
        pendingAttachments: state.pendingAttachments.map((item) => item === pending ? ready : item),
      }));
    } catch {
      if (!get().pendingAttachments.includes(pending)) return;
      set((state) => ({
        pendingAttachments: state.pendingAttachments.filter((item) => item !== pending),
        error: t('workbench.screenshotFailed'),
        retryAction: null,
      }));
    } finally {
      if (screenshotSelection === selection) screenshotSelection = undefined;
    }
  },

  addAttachmentFiles: async (files) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const available = MAX_ATTACHMENTS_PER_MESSAGE - get().pendingAttachments.length;
    const selected = list.slice(0, Math.max(0, available));
    const origin = captureConversationOrigin(get);
    const reserved = selected.map((file) => {
      const id = crypto.randomUUID();
      const taskId = crypto.randomUUID();
      const kind = classifyFile(file);
      const base = {
        id,
        file,
        name: file.name,
        mimeType: file.type || (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        size: file.size,
      };
      if (kind === 'unsupported') {
        return { ...base, kind, status: 'error', reason: 'unsupported-type', retryable: false };
      }
      if (kind === 'pdf' && file.size > MAX_ATTACHMENT_PDF_BYTES) {
        return { ...base, kind, status: 'error', reason: 'too-large', retryable: false };
      }
      return { ...base, kind, taskId, status: 'queued' };
    }) satisfies PendingAttachment[];
    const limitMessage = list.length > selected.length
      ? t('workbench.attachmentLimitReached', { max: MAX_ATTACHMENTS_PER_MESSAGE })
      : undefined;
    set((s) => ({
      pendingAttachments: [...s.pendingAttachments, ...reserved],
      error: limitMessage ?? s.error,
    }));

    // Give the caller one render turn with stable queued placeholders before
    // a free queue slot promotes any PDF to parsing.
    await Promise.resolve();
    await Promise.all(reserved.map(async (item) => {
      if (item.status === 'error') return;
      if (item.kind === 'pdf') return parseReservedPdf(set, get, item, origin);

      const result = await readAttachment(item.file, item.id);
      if (!isCurrentOrigin(origin, get)) return;
      replacePendingAttachment(set, item.id, item.taskId, (current) => result.ok ? {
        id: current.id,
        name: current.name,
        mimeType: current.mimeType,
        size: current.size,
        kind: result.attachment.kind,
        status: 'ready',
        attachment: result.attachment,
      } : {
        id: current.id,
        name: current.name,
        mimeType: current.mimeType,
        size: current.size,
        kind: item.kind,
        status: 'error',
        file: item.file,
        reason: result.failure.reason,
        retryable: false,
      });
    }));
  },

  removeAttachment: (id) => {
    if (screenshotSelection?.id === id) screenshotSelection.controller.abort();
    const item = get().pendingAttachments.find((candidate) => candidate.id === id);
    if (item && (item.status === 'queued' || item.status === 'parsing')) pdfParseQueue.cancel(item.taskId);
    set((state) => ({
      pendingAttachments: state.pendingAttachments.filter((candidate) => candidate.id !== id),
    }));
  },

  retryAttachment: async (id) => {
    const failed = get().pendingAttachments.find(
      (item): item is Extract<PendingAttachment, { status: 'error' }> =>
        item.id === id && item.status === 'error',
    );
    if (!failed || !failed.retryable || !failed.file || failed.kind !== 'pdf') return;
    const queued: Extract<PendingAttachment, { status: 'queued' | 'parsing' }> = {
      id: failed.id,
      name: failed.name,
      mimeType: 'application/pdf',
      size: failed.size,
      kind: 'pdf',
      status: 'queued',
      taskId: crypto.randomUUID(),
      file: failed.file,
    };
    set((state) => ({
      pendingAttachments: state.pendingAttachments.map((item) => item.id === id ? queued : item),
    }));
    await parseReservedPdf(set, get, queued, captureConversationOrigin(get));
  },

  disposeAttachments: () => {
    screenshotSelection?.controller.abort();
    const pending = get().pendingAttachments;
    cancelPendingAttachments(pending);
    set({ pendingAttachments: [] });
  },

  refreshProvider: async () => {
    const requestId = ++providerRequestId;
    await ensureDevProvider();
    const settings = await loadSettings();
    if (requestId !== providerRequestId) return;
    const all = settings.providers;
    const active = all.find((p) => p.id === settings.activeProviderId) ?? all[0] ?? null;
    set((s) => {
      const selectedId =
        s.selectedProviderId && all.some((p) => p.id === s.selectedProviderId)
          ? s.selectedProviderId
          : active?.id ?? null;
      const selectedProv = all.find((p) => p.id === selectedId) ?? null;
      const models = selectedProv ? providerModels(selectedProv) : [];
      const keepModel = Boolean(s.selectedModel) && models.includes(s.selectedModel);
      const selectedModel = selectedProv ? (keepModel ? s.selectedModel : selectedProv.model) : '';
      return { providers: all, provider: active, selectedProviderId: selectedId, selectedModel };
    });
  },

  refreshShortcuts: async () => {
    try {
      const loaded = await loadShortcutConfigs();
      set({ shortcuts: loaded.shortcuts, shortcutErrors: loaded.errors });
    } catch (error) {
      set({ shortcutErrors: [errMsg(error)] });
    }
  },

  refreshPageContext: async () => {
    const requestId = ++pageContextRequestId;
    set({ pageContext: { status: 'loading' } });
    try {
      const res = (await sendMessage('GET_ACTIVE_TAB')) as MessageResponse<ActiveTabInfo>;
      if (!res.ok || typeof res.data?.id !== 'number') {
        throw new Error(res.error ?? t('store.noActiveTab'));
      }
      if (!res.data.url) {
        throw new Error(t('store.noActiveTab'));
      }

      const { id: tabId, url } = res.data;
      let protocol = '';
      let hostname = '';
      try {
        const parsed = new URL(url);
        protocol = parsed.protocol;
        hostname = parsed.hostname;
      } catch {
        // 无法解析的 URL 对浏览器工具同样不可用，按受限页显示原始地址。
      }
      const available = res.data.source === 'pdf' || isCurrentTabReadable(url);
      const title = res.data.title?.trim() || (available && hostname ? hostname : t('workbench.untitledPage'));
      if (requestId !== pageContextRequestId) return;
      set({
        // favIconUrl 只给受限页说明 chip 画图标用（ref: 2026-11-15-composer-page-context-chip-design.md；
        // 可读页默认进上下文，不画任何指示）。
        pageContext: available
          ? { status: 'available', tabId, title, url, favIconUrl: res.data.favIconUrl }
          : { status: 'restricted', tabId, title, url, favIconUrl: res.data.favIconUrl },
      });
    } catch (error) {
      if (requestId !== pageContextRequestId) return;
      set({ pageContext: { status: 'error', message: errMsg(error) } });
    }
  },

  setSelectedProvider: (id) => {
    const prov = get().providers.find((p) => p.id === id);
    if (!prov) return;
    set({ selectedProviderId: id, selectedModel: prov.model });
  },

  setSelectedModel: (model) => set({ selectedModel: model }),

  selectProviderAndModel: (providerId, model) => {
    const prov = get().providers.find((p) => p.id === providerId);
    if (!prov) return;
    set({ selectedProviderId: providerId, selectedModel: model });
  },

  send: async (text, options) => {
    const pending = get().pendingAttachments;
    if (hasBusyAttachments(pending) || get().busy) return false;
    const ready = pending.filter(isAttachmentReady);
    const question = text.trim();
    const quoted = get().quotedSelection;
    const quotedContext = get().quotedContext;
    const quoteSource = get().quotedSource;
    // 选中内容本身常常就是问题，只引用不补充也允许发送。
    if (!question && ready.length === 0 && !quoted) return false;
    const displayText = question || emptyQuestionPrompt(quoted, quoteSource);
    return runAgent(
      set,
      get,
      makeMessage('user', displayText, 'input', quoted ?? undefined),
      displayText,
      {
        withoutBrowserTools: options?.withoutBrowserTools,
        clearQuotedSelection: true,
        clearAttachments: true,
        attachmentSubmission: {
          question,
          quoted,
          quotedContext,
          quoteSource,
          attachmentIds: ready.map((item) => item.id),
        },
        retry: () => { void get().send(text, options); },
      },
    );
  },

  editMessage: async (id, newContent) => {
    const trimmed = newContent.trim();
    if (!trimmed || get().busy || hasBusyAttachments(get().pendingAttachments)) return false;
    const messages = get().messages;
    const index = findMessageIndex(messages, id);
    if (index < 0 || !isEditableMessage(messages[index])) return false;
    // 传给 runAgent 的是 id 而不是这里算出的下标：runAgent 内部要等待若干 await 之后
    // 才会真正截断，届时会用 id 重新解析下标，避免下标跨 await 失效（见 runAgent 内注释）。
    // 引用要跟着重发："这句什么意思？"离开引用就没法回答。所在段落当初没落库，重发时不再有。
    const { quotedText, quoteSource } = messages[index];
    return runAgent(set, get, makeMessage('user', trimmed, 'input'), trimmed, {
      truncateToId: id,
      ...(quotedText
        ? { attachmentSubmission: { question: trimmed, quoted: quotedText, quoteSource: quoteSource ?? 'page', attachmentIds: [] } }
        : {}),
      retry: () => { void get().editMessage(id, newContent); },
    });
  },

  regenerate: async (assistantId) => {
    const userMessage = findPrecedingUserMessage(get().messages, assistantId);
    if (!userMessage) return false;
    // 快捷操作按配方重跑：消息上存的是标签，原样重发标签语义就是错的（见 shortcut-rerun.ts）。
    // 选区用当时存下来的那份——这会儿页面上的选区多半已经没了；页面正文则重新预取。
    const rerun = userMessage.rerun;
    if (rerun) {
      return runResolvedShortcut(set, get, rerun.shortcut, {
        presetSelection: rerun.selection,
        supplement: rerun.supplement,
        truncateToId: userMessage.id,
        retry: () => { void get().regenerate(assistantId); },
      });
    }
    return get().editMessage(userMessage.id, userMessage.content);
  },

  runShortcut: async (shortcut, options) => {
    await runResolvedShortcut(set, get, resolveShortcut({ ...shortcut }, t), {
      supplement: options?.supplement,
      retry: () => { void get().runShortcut(shortcut, options); },
    });
  },

  // stop/respondToConfirmation/respondToQuestion 不再本地 resolve 任何东西——那些 resolver
  // 现在活在 background 的 run-registry.ts 里。这里把用户的动作转发成 Port 消息，并顺带做一次
  // 乐观的本地 UI 清理（清空 pending 状态/活动步骤），让按钮反馈是即时的；权威状态仍然是随后
  // 推回来的 snapshot，走 applySnapshot 那条统一路径覆盖
  // （ref: lib/agent/run-registry.ts 的 respondConfirm/respondQuestion/stopRun，它们处理完
  // 都会 broadcast(tabId, snapshotOf(state))）。
  stop: () => {
    const run = activeRun;
    if (!run || !isCurrentRun(run, get)) return;
    postToRunPort({ type: 'stop', tabId: run.tabId });
    set({ pendingConfirmation: null, pendingQuestion: null, activitySteps: [] });
  },

  respondToConfirmation: (approved, silenceForRun) => {
    const run = activeRun;
    if (!run || !isCurrentRun(run, get)) return;
    const pending = get().pendingConfirmation;
    if (!pending) return;
    postToRunPort({
      type: 'respondConfirm',
      tabId: run.tabId,
      toolCallId: pending.toolCallId,
      approved,
      silenceForRun,
    });
    set({ pendingConfirmation: null });
  },

  respondToQuestion: (answer) => {
    const run = activeRun;
    if (!run || !isCurrentRun(run, get)) return;
    const pending = get().pendingQuestion;
    if (!pending) return;
    postToRunPort({
      type: 'respondQuestion',
      tabId: run.tabId,
      toolCallId: pending.toolCallId,
      answer,
    });
    set({ pendingQuestion: null });
  },

  clear: () => {
    get().disposeAttachments();
    ++conversationOpenRequestId;
    invalidateActiveRun(set, get);
    conversationEpoch += 1;
    set({
      messages: [],
      activitySteps: [],
      error: null,
      busy: false,
      conversationId: genConversationId(),
      pendingConfirmation: null,
      pendingQuestion: null,
    });
  },

  refreshConversations: async () => {
    set({ conversations: await listConversations() });
  },

  openConversation: async (id) => {
    get().disposeAttachments();
    const requestId = ++conversationOpenRequestId;
    invalidateActiveRun(set, get);
    conversationEpoch += 1;
    const records = await getConversationMessages(id).catch(() => null);
    if (records === null) return false;
    if (requestId !== conversationOpenRequestId) return false;
    // A run or attachment can start while IndexedDB is loading. Clear them
    // before installing the new conversation so they stay with its predecessor.
    invalidateActiveRun(set, get);
    if (get().pendingAttachments.length > 0) get().disposeAttachments();
    conversationEpoch += 1;
    const messages: UIMessage[] = records
      .filter((r) => r.role !== 'system')
      .map((r) => ({
        id: genMessageId(),
        role: r.role as 'user' | 'assistant',
        content: r.content,
        createdAt: r.createdAt,
        kind: r.kind,
        quotedText: r.quotedText,
        quoteSource: r.quoteSource,
        attachments: r.attachments,
        tabReferences: r.tabReferences,
        taskOutcome: r.taskOutcome,
        stopped: r.stopped,
        activitySteps: r.activitySteps,
        contextTruncated: r.contextTruncated,
        rerun: r.rerun,
        trajectory: r.trajectory,
        runDiagnostics: r.runDiagnostics,
        reasoning: r.reasoning,
        reasoningOmittedChars: r.reasoningOmittedChars,
        reasoningTrimmedChars: r.reasoningTrimmedChars,
        reasoningDroppedSegments: r.reasoningDroppedSegments,
      }));
    set({
      messages,
      activitySteps: [],
      conversationId: id,
      error: null,
      busy: false,
      pendingConfirmation: null,
      pendingQuestion: null,
    });
    return true;
  },

  restoreTabConversation: async () => {
    pendingAskReady = false;
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs[0]?.id;
    if (typeof tabId !== 'number') return;
    panelTabId = tabId;
    // 先握手、再决定怎么恢复：Chrome 销毁面板文档不会终止 background 里的 run，重开的这个
    // 面板必须先问一句"这个 tab 现在还有没有在跑的 run"。有的话它的快照就是权威状态，
    // 从 Dexie 读历史那条路径会把它盖掉（openConversation 会顺手 busy:false + 清活动步骤）。
    const liveSnapshot = await connectRunPort(tabId, set, get);
    if (liveSnapshot) {
      adoptLiveRunSnapshot(liveSnapshot, set);
      await setConversationIdForTab(tabId, liveSnapshot.conversationId);
    } else {
      const savedId = await getConversationIdForTab(tabId);
      if (savedId) {
        restoringSavedConversation = true;
        try {
          await get().openConversation(savedId);
        } finally {
          restoringSavedConversation = false;
        }
      } else {
        await setConversationIdForTab(tabId, get().conversationId);
      }
    }

    if (panelTabId !== tabId) return;
    pendingAskReady = true;
    await consumePendingAskForTab(tabId);
  },

  loadReferencableTabs: async (): Promise<ReferencableTab[]> => {
    // panelTabId 是本文件的模块级变量（不是 store 字段），restoreTabConversation 里赋值。
    if (panelTabId === null) return [];
    try {
      const response = (await sendMessage(
        'LIST_WINDOW_TABS',
        undefined,
        panelTabId,
      )) as MessageResponse<ListWindowTabsResult>;
      return response.ok && response.data ? response.data.tabs : [];
    } catch {
      return [];
    }
  },

  addTabReference: (tab: ReferencableTab): void => {
    const current = get().referencedTabs;
    if (current.some((item) => item.id === tab.id)) return;
    if (current.length >= MAX_REFERENCED_TABS) return;
    set({ referencedTabs: [...current, { ...tab, snapshotSent: false }] });
  },

  removeTabReference: (id: number): void => {
    set({ referencedTabs: get().referencedTabs.filter((item) => item.id !== id) });
  },

  removeConversation: async (id) => {
    ++conversationOpenRequestId;
    const removingActive = get().conversationId === id;
    if (removingActive) {
      get().disposeAttachments();
      invalidateActiveRun(set, get);
      conversationEpoch += 1;
    }
    // 落盘现在完全在 background；不把"这个会话被删了"同步过去，一轮还在飞的 run 结束时
    // 会用 replaceConversationMessages 把刚删掉的会话整行写回去，用户看到它复活
    // （CLAUDE.md 的 delete tombstone 约束，跨进程版本）。
    // 无条件发送、且发在删除动作之前：历史抽屉里删掉的会话可能正在另一个 tab 上跑，
    // 只有 background 能把 conversationId 关联回持有它的 RunState；而等删除完成再发的话，
    // 这段等待窗口正好是最容易被迟到快照复活的那一段。
    notifyConversationDeleted(id, true);
    try {
      await beginConversationDeletion(id);
    } catch (error) {
      // 删除最终失败 = 会话还在。撤销上面的标记，否则这个会话此后再也写不进 Dexie。
      notifyConversationDeleted(id, false);
      if (removingActive && get().conversationId === id) set({ error: errMsg(error) });
      return;
    }
    try {
      await get().refreshConversations();
    } finally {
      if (get().conversationId === id) {
        // A run can start while deletion/list refresh awaits. Do not let it
        // persist the record that has just been deleted. This cleanup is
        // authoritative even when refreshing the drawer fails afterward.
        get().disposeAttachments();
        invalidateActiveRun(set, get);
        conversationEpoch += 1;
        set({
          messages: [],
          activitySteps: [],
          conversationId: genConversationId(),
          busy: false,
          pendingConfirmation: null,
          pendingQuestion: null,
        });
      }
    }
  },

  // 逐个走 removeConversation 同款的 tombstone 管道（通知 background、Dexie 删除、失败回滚），
  // 批量收尾——不区分"是否正在看被清空的会话"：一键清空之后，面板本就该落在一个全新的空会话上。
  clearAllConversations: async () => {
    const ids = get().conversations.map((conversation) => conversation.id);
    if (ids.length === 0) return;
    for (const id of ids) notifyConversationDeleted(id, true);
    const results = await Promise.allSettled(ids.map((id) => beginConversationDeletion(id)));
    results.forEach((result, index) => {
      if (result.status === 'rejected') notifyConversationDeleted(ids[index], false);
    });
    await get().refreshConversations();
    get().clear();
  },

  exportConversation: async (id) => {
    try {
      const [conversations, records, redaction] = await Promise.all([
        listConversations(),
        getConversationMessages(id),
        loadRedactionSettings(),
      ]);
      const conversation = conversations.find((c) => c.id === id);
      if (!conversation) throw new Error(t('export.notFound'));
      const doc = buildConversationExport({
        conversation,
        records,
        redaction,
        extensionVersion: browser.runtime.getManifest().version,
        locale: getCurrentLocale(),
        exportedAt: Date.now(),
        t,
      });
      downloadTextFile(exportFileName(doc.conversation.title, doc.exportedAt), renderConversationExportMarkdown(doc, t));
      return null;
    } catch (error) {
      return t('export.failed', { error: errMsg(error) });
    }
  },
}));

// conversationId 的每次变化（clear() / openConversation() / removeConversation() 的兜底新建）
// 都通过这里统一写回 tabId -> conversationId 映射，不需要在各个 action 里分别插入持久化代码。
useChat.subscribe((state, prevState) => {
  if (state.conversationId === prevState.conversationId) return;
  if (panelTabId === null) return;
  setConversationIdForTab(panelTabId, state.conversationId).catch(() => undefined);
  if (restoringSavedConversation) return;
  clearTabSession(panelTabId).catch(() => undefined);
  // 授权在"用户移除 / 标签页关闭 / 切换会话"三种情况下终止（设计文档 §2）。上面这一行清掉了
  // background 侧的 trackedTabs，面板侧的 chip 也必须一起清：留着的话 chip 的 snapshotSent
  // 还是 true，下一轮 startRun 会把这些 tab 重新登记成 'read'，但正文永远不再注入——
  // 模型拿到一份没有内容的只读授权，用户却以为引用的内容跟着过来了
  // （ref: 2026-09-05 跨标签页上下文最终评审 Important）。
  if (state.referencedTabs.length > 0) useChat.setState({ referencedTabs: [] });
});

// 面板已经打开时（sidePanel.open() 对已打开的面板是 no-op，不会重新触发挂载时的
// restoreTabConversation），靠这个监听器实时消费新写入的 pending ask——否则用户在已打开的
// 面板前再次点击气泡会看起来毫无反应，直到面板下次被销毁重建才会“迟到”地预填进去。
// 与上面的 subscribe 一样是"绑定在 panelTabId 上、每个面板文档生命周期内注册一次"的模块级副作用，
// 不需要显式移除：Chrome 销毁/重建面板文档时整个模块也随之重建，没有泄漏可言。
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'session' || panelTabId === null || !pendingAskReady) return;
  const change = changes[pendingAskStorageKey(panelTabId)];
  // 跳过删除侧的变化——那正是本函数自己 clearPendingAskForTab 触发的回声。
  if (!change || !change.newValue) return;
  void consumePendingAskForTab(panelTabId).catch((error: unknown) =>
    console.error('[Runi] consume pending selection:', error),
  );
});

// pageContext 只在面板挂载时取过一次快照；submitMessage 用它的 status 决定
// withoutBrowserTools（见 App.tsx 的 resolvePageAttached）。面板绑定的 tab 导航后不刷新的话，
// 快照会一直停在旧页面上，导致新页面的这一轮 browser_* 工具被静默摘掉且没有任何提示。
// 只关心面板自己绑定的这一个 tab；其余 tab 的更新与本面板无关。
browser.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
  if (tabId !== panelTabId) return;
  if (changeInfo.status !== 'complete' && changeInfo.url === undefined) return;
  void useChat.getState().refreshPageContext();
});

// 引用的标签页被用户关掉时立刻摘掉 chip。面板是扩展页，本来就能用 tabs API；
// background 侧不做清理——session 以面板 tab 为键，摘一个被引用的 tab 要扫全表，
// 而 reference() 每轮全量同步，下一次发送本来就会自愈（ref: 设计文档 §7）。
browser.tabs?.onRemoved?.addListener((tabId) => {
  const state = useChat.getState();
  if (state.referencedTabs.some((item) => item.id === tabId)) state.removeTabReference(tabId);
});

interface RunAgentOptions {
  /** 已解析好的目标标签页（选区快捷方式会先取一次），避免 runAgent 里重复查询。 */
  presetTab?: ActiveTabInfo;
  truncateToId?: string;
  withoutBrowserTools?: boolean;
  systemPromptSuffix?: string;
  origin?: ConversationOrigin;
  /** 本轮若在前置校验阶段失败，赋给 `retryAction` 供错误横幅的重试按钮重新发起同一个动作。 */
  retry?: () => void;
  /** 提交本轮时是否顺带清空 quotedSelection；只有主输入框发送需要，编辑历史消息/运行快捷指令时不动它。 */
  clearQuotedSelection?: boolean;
  images?: ImageContent[];
  /** 提交本轮时是否顺带清空 pendingAttachments；语义与 clearQuotedSelection 完全对称。 */
  clearAttachments?: boolean;
  /**
   * 主输入框发送开始时允许提交的 ready 附件 ID。真正的 prompt 和历史投影在异步
   * 前置检查结束后重建，因此期间被移除/清空的附件不能借旧闭包进入请求或持久化；
   * 期间新添加的附件也不会被并入已经点击发送的这一轮。
   */
  attachmentSubmission?: {
    question: string;
    quoted: string | null;
    quotedContext?: string | null;
    /** 缺省为 page。 */
    quoteSource?: QuoteSource;
    attachmentIds: string[];
  };
}

interface RunShortcutOptions {
  /** 原生选区来自菜单事件绑定的标签页。 */
  presetTab?: ActiveTabInfo;
  /** 重新生成时用当时存下的选区，跳过读取页面当前选区——那会儿的选区多半已经没了。 */
  presetSelection?: string;
  /** 重新生成时截断到这条消息之前，替换掉原来那一轮，而不是在末尾再追加一轮。 */
  truncateToId?: string;
  /** 录制型指令的补充说明（见 shortcut-rerun.ts）。 */
  supplement?: string;
  retry: () => void;
}

/**
 * 跑一条已解析的快捷方式：按 scope 取选区 / 预取页面正文，拼出 prompt 后交给 runAgent。
 *
 * 首次执行（runShortcut）和重新生成（regenerate 走 rerun 配方）共用这里：两条路必须拼出
 * 同样的 prompt，各写一份迟早会分叉。差别只有 presetSelection 与 truncateToId 两个参数。
 */
async function runResolvedShortcut(
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
  resolved: ResolvedShortcut,
  options: RunShortcutOptions,
): Promise<boolean> {
  if (get().busy || hasBusyAttachments(get().pendingAttachments)) return false;
  const origin = captureConversationOrigin(get);
  let tab = options.presetTab;
  let selectionText: string | undefined = options.presetSelection;
  let pagePrefetch: PagePrefetchPlan | undefined;
  let summarizePdf = false;

  if (resolved.scope === 'selection' && selectionText === undefined) {
    set({ busy: true, error: null });
    try {
      tab = await resolveActiveTab();
      if (!isCurrentOrigin(origin, get)) return false;
      const response = (await sendMessage(
        'GET_SELECTION',
        undefined,
        tab.id,
      )) as MessageResponse<PageSelection>;
      if (!isCurrentOrigin(origin, get)) return false;
      if (!response.ok || !response.data) {
        throw new Error(response.error ?? t('store.getSelectionFailed'));
      }
      selectionText = response.data.text;
    } catch (error) {
      if (!isCurrentOrigin(origin, get)) return false;
      set({ busy: false, error: errMsg(error), retryAction: options.retry });
      return false;
    }
    if (!selectionText.trim()) {
      set({ busy: false, selectionHintToken: Date.now() });
      return false;
    }
    set({ busy: false });
  } else if (resolved.scope === 'page') {
    // 预取页面正文并直接塞进首轮 user turn：不预取的话，"总结本页"这类最高频 page-scope
    // 快捷方式要先让模型发起 browser_read_page 才能拿到内容，白白多花一整轮 LLM 往返
    // （ref: [[project-sidepanel-perf-profile]]，减少轮数是目前唯一真正的提速杠杆）。
    // resolveActiveTab 失败是真错误，走跟 selection 分支一致的失败路径；EXTRACT_PAGE
    // 本身失败（受限页、内容脚本未注入等）则静默降级——不设置 pagePrefetch，
    // buildShortcutExecution 退回原本"不预取"的路径，模型仍可自己调用 browser_read_page 兜底。
    set({ busy: true, error: null });
    try {
      tab = await resolveActiveTab();
    } catch (error) {
      if (!isCurrentOrigin(origin, get)) return false;
      set({ busy: false, error: errMsg(error), retryAction: options.retry });
      return false;
    }
    if (!isCurrentOrigin(origin, get)) return false;
    // 录制型指令不预取正文：回放要的是表单和按钮，起始页也可能不是当前页（见 shortcut-prompts.ts）。
    summarizePdf = resolved.id === BUILTIN_SUMMARIZE_ID && tab.source === 'pdf';
    if (resolved.origin !== 'recorded') {
      try {
        const response = (await sendMessage(
          'EXTRACT_PAGE',
          undefined,
          tab.id,
        )) as MessageResponse<PageContent>;
        if (!isCurrentOrigin(origin, get)) return false;
        summarizePdf ||= resolved.id === BUILTIN_SUMMARIZE_ID && response.data?.source === 'pdf';
        if (summarizePdf && (!response.ok || response.data?.source !== 'pdf')) {
          throw new Error(response.error ?? t('pdfViewer.documentChanged'));
        }
        if (response.ok && response.data) {
          if (summarizePdf && !response.data.text.trim()) {
            throw new Error(response.data.pdfError ?? t('pdfViewer.noText'));
          }
          // 预取跑在脱敏之后的正文上（background.ts 的 extractActivePage 已经过了 redactText），
          // 所以长度判断和头尾切分用的就是模型最终会看到的那份文本。
          // 正文太短时 planPagePrefetch 给出 skip：不设 pagePrefetch，退回工具路径，
          // 模型自己调 browser_read_page，读不到就如实说读不到——比拿着空串断言「页面内容太少」诚实。
          const plan = planPagePrefetch(response.data);
          if (plan.kind !== 'skip') pagePrefetch = plan;
        }
      } catch (error) {
        if (!isCurrentOrigin(origin, get)) return false;
        if (summarizePdf) {
          set({ busy: false, error: errMsg(error), retryAction: options.retry });
          return false;
        }
        // 普通网页沿用快捷指令的静默降级路径。
      }
    }
    set({ busy: false });
  }

  let execution;
  try {
    execution = buildShortcutExecution(resolved, t, selectionText, pagePrefetch, options.supplement);
  } catch (error) {
    if (!isCurrentOrigin(origin, get)) return false;
    set({ busy: false, error: errMsg(error), retryAction: options.retry });
    return false;
  }

  // 配方跟着消息走，这样这一轮之后（含重开会话）还能再重新生成一次。
  // 选区按 buildShortcutExecution 的同一上限截断后再存：超出的部分本来就不会进 prompt，
  // 存了只是白白把整篇选中的正文塞进 IndexedDB。
  const display: UIMessage = {
    ...makeMessage('user', execution.display, 'action'),
    rerun: {
      shortcut: resolved,
      selection: selectionText?.slice(0, MAX_SHORTCUT_SELECTION_CHARS),
      ...(options.supplement?.trim() ? { supplement: options.supplement.trim() } : {}),
    },
  };

  return runAgent(set, get, display, execution.agentUserContent, {
    presetTab: tab,
    withoutBrowserTools: execution.browserTools === 'none' || (summarizePdf && pagePrefetch?.kind === 'full'),
    systemPromptSuffix: execution.systemPromptSuffix,
    truncateToId: options.truncateToId,
    origin,
    retry: options.retry,
  });
}

async function runAgent(
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
  display: UIMessage,
  agentUserContent: string,
  options: RunAgentOptions = {},
): Promise<boolean> {
  const initialState = get();
  if (hasBusyAttachments(initialState.pendingAttachments)) return false;
  const origin = options.origin ?? captureConversationOrigin(get);
  if (origin.conversationId !== initialState.conversationId || origin.conversationEpoch !== conversationEpoch) return false;
  const run: ActiveRun = {
    id: ++runEpoch,
    origin,
    // tabId 在这里还不知道（要等下面 resolveActiveTab() 完成）——先用占位值让 isCurrentRun
    // 在此之前的 await（getActiveProvider 等）期间能正常按 id/origin 判断race，
    // tab 解析出来后立刻用真实 tabId 覆盖（见下面 `run.tabId = tabId;`）。
    tabId: -1,
  };
  activeRun = run;
  const all = initialState.providers;
  const provider =
    all.find((p) => p.id === initialState.selectedProviderId) ??
    (await getActiveProvider()) ??
    null;
  if (!isCurrentRun(run, get)) return false;
  if (!provider) {
    set({ error: t('store.noProviderConfigured'), retryAction: options.retry ?? null });
    settleRun(run);
    return false;
  }
  if (!provider.apiKey) {
    set({ error: t('store.missingApiKey'), retryAction: options.retry ?? null });
    settleRun(run);
    return false;
  }

  // 输入框选中的模型覆盖 Provider 默认模型
  const desiredModel = initialState.selectedModel || provider.model;
  const agentProvider: ProviderConfig =
    desiredModel && desiredModel !== provider.model ? { ...provider, model: desiredModel } : provider;

  let tab: ActiveTabInfo;
  try {
    tab = options.presetTab ?? (await resolveActiveTab());
  } catch (e) {
    if (isCurrentRun(run, get)) set({ error: errMsg(e), retryAction: options.retry ?? null });
    settleRun(run);
    return false;
  }
  if (!isCurrentRun(run, get)) return false;
  const tabId = tab.id;
  run.tabId = tabId;
  const tabSession = await loadTabSession(tabId).catch(() => createTabSession(tabId));
  // 每轮现读一次，不做模块级缓存：用户在设置页改完档位后，下一条消息就该按新档位跑，
  // 而不用重开面板。读失败按标准档处理——预算档位不该成为发不出消息的理由。
  const budget = resolveToolBudgetProfile(
    await loadToolBudgetProfileId().catch(() => DEFAULT_TOOL_BUDGET_PROFILE_ID),
  );
  if (!isCurrentRun(run, get)) return false;

  // 截断必须放在 Provider 校验与 resolveActiveTabId 之后：那两处失败会 set({ error }) 直接 return，
  // 若此时历史已被截断，用户的消息就被不可恢复地丢弃了，而这是用户完全没有预期的失败路径
  // （ref: docs/superpowers/specs/2026-07-26-edit-history-message-design.md §4）。
  //
  // 这里用 id 重新解析下标，而不是复用 editMessage 里同步算出的下标：从那里到这里之间
  // 经过了上面两个 await（getActiveProvider / resolveActiveTabId），若用户在这个 10-50ms
  // 窗口内切换到了另一个会话，get().messages 已经变成了另一个会话的数组，此时若仍拿着
  // 「对旧会话算出的下标」去 slice，会把错误的切片当成新历史提交；而 replaceConversationMessages
  // 是先整体删除该会话的消息再整体写入，届时会把用户根本没有编辑的会话静默且不可恢复地截断。
  // 用 id 在这个最后一次 await 之后重新查找，天然规避了这个问题：id 在另一个会话里查不到，
  // 会直接落入下面的「未命中」分支报错退出，不会误伤。
  const current = get().messages;
  let history = current;
  if (options.truncateToId !== undefined) {
    const index = findMessageIndex(current, options.truncateToId);
    if (index < 0) {
      set({ error: t('store.messageNotFound'), retryAction: options.retry ?? null });
      settleRun(run);
      return false;
    }
    history = current.slice(0, index);
  }
  let committedDisplay = display;
  let committedAgentUserContent = agentUserContent;
  let committedImages = options.images;
  if (options.attachmentSubmission) {
    const { question, quoted, quotedContext, attachmentIds } = options.attachmentSubmission;
    const quoteSource = options.attachmentSubmission.quoteSource ?? 'page';
    const allowedIds = new Set(attachmentIds);
    const ready = get().pendingAttachments.filter(
      (item) => allowedIds.has(item.id) && isAttachmentReady(item),
    );
    if (!question && ready.length === 0 && !quoted) {
      settleRun(run);
      return false;
    }
    const displayText = question || emptyQuestionPrompt(quoted, quoteSource);
    const storedAttachments = ready
      .map(toMessageAttachment)
      .filter((item): item is MessageAttachment => item !== null);
    const attachmentText = ready.map((item) => buildPendingAttachmentText(item, t)).join('');
    committedDisplay = {
      ...display,
      content: displayText,
      quotedText: quoted ?? undefined,
      quoteSource: quoted && quoteSource === 'reply' ? 'reply' : undefined,
      attachments: storedAttachments.length ? storedAttachments : undefined,
    };
    committedAgentUserContent =
      (quoted ? buildQuoteTemplate(quoted, quoteSource, quotedContext) : '') + attachmentText + displayText;
    const images = ready
      .map(toPendingImageContent)
      .filter((item): item is ImageContent => item !== null);
    committedImages = images.length ? images : undefined;
  }
  if (options.clearAttachments) cancelPendingAttachments(get().pendingAttachments);

  // 引用页正文：只对还没注入过的引用抓一次。授权持续到用户移除，但快照不持续——
  // 每轮重注入的正文量由 TAB_REF_SINGLE_MAX_CHARS（lib/chat/tab-reference.ts）封顶，
  // 反复重注入会把 MAX_CONTEXT_MESSAGES 的窗口吃光
  // （ref: 2026-09-05-cross-tab-context-design.md §5.6）。
  const references = get().referencedTabs;
  const pendingReferences = references.filter((item) => !item.snapshotSent);
  const referenceBudget = planTabRefBudget(pendingReferences.length);
  const referenceSnapshots: TabRefSnapshot[] = [];
  const closedReferenceIds = new Set<number>();
  // 点选时记下的 title/url 可能已经过期（用户 @ 了"Docs"，又把那个 tab 导航去了别处）。
  // 正文是发送这一刻现抓的，chip 和落库的引用元数据必须跟着现抓的这一份走，否则用户看到的
  // 是"Docs"、模型收到的却是另一个页面——同意的对象和实际发出去的对象对不上
  // （ref: 2026-09-05 跨标签页上下文最终评审 Important）。
  const liveMeta = new Map<number, { title: string; url: string }>();
  for (const item of pendingReferences) {
    try {
      const response = (await sendMessage(
        'EXTRACT_PAGE',
        undefined,
        item.id,
      )) as MessageResponse<PageContent>;
      if (response.ok && response.data) {
        referenceSnapshots.push({
          id: item.id,
          title: response.data.title,
          url: response.data.url,
          text: response.data.text.slice(0, referenceBudget),
        });
        liveMeta.set(item.id, { title: response.data.title, url: response.data.url });
      } else {
        closedReferenceIds.add(item.id);
      }
    } catch {
      // 抓不到就当这个引用失效：标签页可能已经关了，也可能是内容脚本注入不进去。
      // 不阻塞发送——其余引用照常，模型仍可切过去自己读。
      closedReferenceIds.add(item.id);
    }
  }
  const survivingReferences = references
    .filter((item) => !closedReferenceIds.has(item.id))
    .map((item) => {
      const live = liveMeta.get(item.id);
      return {
        ...item,
        // 空标题的页面退回点选时的记录，总比 chip 变成一片空白强。
        ...(live ? { title: live.title || item.title, url: live.url || item.url } : {}),
        snapshotSent: true,
      };
    });
  set({ referencedTabs: survivingReferences });
  committedAgentUserContent = buildTabRefContext(referenceSnapshots) + committedAgentUserContent;

  // 落库只留身份信息（id/title/url），正文不进 committedDisplay——回看历史能看出这一轮
  // 引用过哪些标签页，但不恢复授权（tab id 重启即失效，见 lib/chat/tab-reference.ts）。
  if (survivingReferences.length > 0) {
    committedDisplay = {
      ...committedDisplay,
      tabReferences: survivingReferences.map(({ id, title, url }) => ({ id, title, url })),
    };
  }

  set({
    messages: [...history, committedDisplay, makeMessage('assistant', '')],
    activitySteps: [],
    ...(options.clearQuotedSelection ? { quotedSelection: null, quotedContext: null, quotedSource: 'page' as const } : {}),
    ...(options.clearAttachments ? { pendingAttachments: [] } : {}),
    busy: true,
    error: null,
    retryAction: null,
    pendingConfirmation: null,
    pendingQuestion: null,
  });
  activeRun = { id: run.id, origin: run.origin, tabId };
  postToRunPort({
    type: 'startRun',
    tabId,
    conversationId: run.origin.conversationId,
    provider: agentProvider,
    systemPrompt: buildSystemPrompt({
      locale: getCurrentLocale(),
      ...budget,
      now: new Date(),
      page: options.withoutBrowserTools ? undefined : { tabId, title: tab.title, url: tab.url },
      constraints: options.systemPromptSuffix,
      vision: supportsVision(agentProvider, agentProvider.model),
    }),
    withoutBrowserTools: options.withoutBrowserTools,
    // history 是提交前的历史，不含本轮新增的用户消息——run-registry.ts 的 startRun 会自己
    // 拼接 [...historyMessages, displayMessage, 占位 assistant]。这里传 history 而不是
    // 上面 set({messages:[...history, committedDisplay, ...]}) 用过的那个拼接结果，否则
    // committedDisplay 会在 run-registry.ts 那边被重复拼接一次。
    historyMessages: history,
    displayMessage: committedDisplay,
    agentUserContent: committedAgentUserContent,
    images: committedImages,
    ...budget,
    referencedTabs: survivingReferences.map(({ id, title, url }) => ({ id, title, url })),
  });
  return true;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

if (import.meta.env.DEV) {
  (window as unknown as { __useChat: typeof useChat }).__useChat = useChat;
}
