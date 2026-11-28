import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useChat } from './store';
import { useTheme } from '@/lib/theme';
import { useTranslation } from '@/lib/i18n';
import { canRegenerateMessage, discardedCount, isEditableMessage } from '@/lib/chat/messages';
import { canSaveAsTask } from '@/lib/chat/recorded-task';
import { hasBusyAttachments } from '@/lib/chat/attachments';
import { isNearBottom } from '@/lib/scroll';
import {
  resolveShortcut,
  SHORTCUTS_STORAGE_KEY,
  type ShortcutConfig,
} from '@/lib/shortcuts';
import { STORAGE_KEY } from '@/lib/settings';
import MessageEditor from './MessageEditor';
import { HistoryDrawer } from './components/HistoryDrawer';
import { SaveTaskDrawer } from './components/SaveTaskDrawer';
import { WorkbenchEmptyState } from './components/WorkbenchEmptyState';
import { WorkbenchHeader, type RunStatus } from './components/WorkbenchHeader';
import { findRunningStep } from '@/lib/workbench/run-status';
import { ActivityStepList } from './components/ActivityStepList';
import { WorkbenchComposer } from './components/WorkbenchComposer';
import { AttachmentChip } from './components/AttachmentChip';
import { MarkdownBlock } from './components/MarkdownBlock';
import { ReasoningBlock } from './components/ReasoningBlock';
import { ReplyQuoteBubble } from './components/ReplyQuoteBubble';
import { Toast, type ToastMessage } from './components/Toast';
import type { PendingConfirmation, PendingQuestion, UIMessage } from './store';
import type { ActivityStep } from '@/lib/agent/activity-steps';
import { resolvePageAttached, type ResolvedShortcutCommand } from '@/lib/workbench/presentation';
import {
  IconAlertTriangle,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconMessage,
  IconPencil,
  IconRefresh,
  IconStop,
} from './icons';

export default function App() {
  const {
    messages,
    activitySteps,
    pendingFocusToken,
    selectionHintToken,
    quotedSelection,
    quotedSource,
    pendingAttachments,
    referencedTabs,
    busy,
    error,
    retryAction,
    pendingConfirmation,
    pendingQuestion,
    providers,
    selectedProviderId,
    selectedModel,
    conversations,
    conversationId,
    shortcuts,
    shortcutErrors,
    pageContext,
    clearQuotedSelection,
    quoteReply,
    addAttachmentFiles,
    capturePageScreenshot,
    removeAttachment,
    retryAttachment,
    disposeAttachments,
    loadReferencableTabs,
    addTabReference,
    removeTabReference,
    refreshProvider,
    refreshShortcuts,
    refreshConversations,
    refreshPageContext,
    selectProviderAndModel,
    send,
    editMessage,
    regenerate,
    runShortcut,
    stop,
    clear,
    openConversation,
    removeConversation,
    clearAllConversations,
    respondToConfirmation,
    respondToQuestion,
    restoreTabConversation,
    exportConversation,
  } = useChat();

  // 整理通用做法用输入框里当前选中的模型，而不是 provider 的默认模型。
  const summaryProvider = useMemo(() => {
    const selected = providers.find((item) => item.id === selectedProviderId);
    return selected ? { ...selected, model: selectedModel || selected.model } : null;
  }, [providers, selectedProviderId, selectedModel]);

  // 只为在侧边栏里加载并应用主题偏好；外观在设置页里改。
  useTheme();
  const { t } = useTranslation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [saveTaskFor, setSaveTaskFor] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const showToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    setToast({ id: Date.now(), kind, text });
  }, []);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (selectionHintToken === 0) return;
    showToast('info', t('workbench.selectTextFirst'));
    // 只跟着 token 走：t 在切换语言时换引用，带上它会让切语言也弹一次提示。
  }, [selectionHintToken]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  // 是否仍处于“跟随最新内容”状态；用户向上滚动后置 false，直到手动回到底部或发起新一轮。
  const atBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const resolvedShortcuts: ResolvedShortcutCommand[] = shortcuts.map((config) => ({
    config,
    resolved: resolveShortcut(config, t),
  }));
  const requestBlocked = busy || hasBusyAttachments(pendingAttachments);

  useEffect(() => {
    refreshProvider();
    refreshShortcuts();
    refreshConversations();
    refreshPageContext();
    restoreTabConversation();
  }, [
    refreshProvider,
    refreshShortcuts,
    refreshConversations,
    refreshPageContext,
    restoreTabConversation,
  ]);

  useEffect(() => () => disposeAttachments(), [disposeAttachments]);

  useEffect(() => {
    const listener = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (SHORTCUTS_STORAGE_KEY in changes) void refreshShortcuts();
      if (STORAGE_KEY in changes) void refreshProvider();
    };
    browser.storage.onChanged.addListener(listener);
    return () => browser.storage.onChanged.removeListener(listener);
  }, [refreshShortcuts]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const atBottom = isNearBottom(el);
      atBottomRef.current = atBottom;
      // 不看 busy：运行结束后用户往往正停在历史里读，这时候更需要一条回去的路。
      setShowJumpToBottom(!atBottom);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  const resetToFollowing = useCallback(() => {
    atBottomRef.current = true;
    setShowJumpToBottom(false);
  }, []);

  // 切换会话 / 新建会话 / 删除当前会话时，关闭尚未提交的编辑框，并回到“跟随最新内容”状态。
  useEffect(() => {
    setEditingId(null);
    resetToFollowing();
  }, [conversationId, resetToFollowing]);

  // useCallback 稳定引用：这三个（连同下方的 handleBeginEdit / handleCancelEdit）会作为
  // props 传给下面 memo 包裹的 Message；引用每次渲染都变的话 memo 形同虚设，输入框打字之类
  // 与消息列表无关的 store 更新还是会级联重渲染每一条历史消息。
  const submitEdit = useCallback(
    async (id: string, content: string) => {
      // 只有 editMessage 真正成功发起（截断+提交）才关闭编辑框；busy / id 未命中 /
      // 不可编辑 / 空内容 / Provider 未配置 / API Key 缺失 / 标签页解析失败等前置失败
      // 都会返回 false，此时编辑框保持打开、用户刚敲的内容原样保留，页面上方的
      // error 提示负责说明失败原因，不在编辑框里再加一套错误 UI。
      if (requestBlocked) return;
      resetToFollowing();
      const ok = await editMessage(id, content);
      if (ok) setEditingId(null);
    },
    [requestBlocked, resetToFollowing, editMessage],
  );

  const handleBeginEdit = useCallback((id: string) => setEditingId(id), []);
  const handleCancelEdit = useCallback(() => setEditingId(null), []);
  const handleRegenerate = useCallback(
    (id: string) => {
      if (requestBlocked) return;
      resetToFollowing();
      void regenerate(id);
    },
    [requestBlocked, resetToFollowing, regenerate],
  );
  const handleSaveTask = useCallback(
    (id: string) => {
      if (requestBlocked) return;
      setSaveTaskFor(id);
    },
    [requestBlocked],
  );

  useEffect(() => {
    if (atBottomRef.current) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    }
  }, [messages, activitySteps]);

  function jumpToBottom() {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    atBottomRef.current = true;
    setShowJumpToBottom(false);
  }

  async function submitMessage(text: string): Promise<boolean> {
    resetToFollowing();
    const attached = resolvePageAttached(pageContext.status);
    return send(text, { withoutBrowserTools: !attached });
  }

  // 空状态的写操作示例只填进输入框，不直接发送：一次误点就动了用户的页面是不可接受的，
  // 填进去也让用户能按自己的页面改措辞。用 token 传递，草稿仍留在 composer 本地。
  function executeShortcut(shortcut: ShortcutConfig, options?: { supplement?: string }) {
    if (requestBlocked) return;
    resetToFollowing();
    runShortcut(shortcut, options);
  }

  function toggleHistory() {
    setHistoryOpen((prev) => {
      const next = !prev;
      if (next) refreshConversations();
      return next;
    });
  }

  async function openSettings() {
    try {
      await browser.runtime.openOptionsPage();
      // 这次打开成功了，之前那条"打开失败"就过时了；别的提示不动。
      setToast((current) => (current?.kind === 'error' && current.text === t('settings.openOptionsFailed') ? null : current));
    } catch {
      showToast('error', t('settings.openOptionsFailed'));
    }
  }

  function newChat() {
    clear();
    setHistoryOpen(false);
  }

  async function pickConversation(id: string) {
    if (await openConversation(id)) {
      setHistoryOpen(false);
    }
  }

  const hasRunningActivityStep = activitySteps.some((step) => step.status === 'running');
  // 运行中的步骤直接画进最后一条助手消息里，也就是这一轮结束后存档版（"查看 N 步"）所在的位置：
  // 结束时只是原地折起来，而不是从气泡外的一块列表"跳"进气泡里。确认卡/提问卡挂起时照旧藏起来，
  // 让人只盯着那张卡。最后一条还不是助手消息（快照尚未带上占位）时退回气泡外单独渲染。
  const showLiveSteps = activitySteps.length > 0 && !pendingConfirmation && !pendingQuestion;
  const liveStepsInBubble = showLiveSteps && busy && messages.at(-1)?.role === 'assistant';

  // header 常驻状态：有工具在跑时只给进度（"执行中 · 第 N 步"），完整描述已经写在消息里的
  // 步骤列表上，header 再抄一遍就是两句一模一样的话；没有工具在跑（例如还在等首个 token）就说"思考中"。
  const running = findRunningStep(activitySteps);
  const headerRunStatus: RunStatus | null = !busy
    ? null
    : running
      ? {
          label: running.ordinal !== undefined
            ? t('chat.headerRunningStep', { count: String(running.ordinal) })
            : running.step.description,
          detail: running.step.description,
        }
      : { label: t('chat.headerThinking'), detail: t('chat.headerThinking') };

  return (
    <div className="flex h-screen overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <HistoryDrawer
        open={historyOpen}
        conversations={conversations}
        activeConversationId={conversationId}
        onClose={() => setHistoryOpen(false)}
        onNewChat={newChat}
        onPick={pickConversation}
        onRemove={removeConversation}
        onClearAll={clearAllConversations}
        onExport={(id) => {
          void exportConversation(id).then((failure) => {
            if (failure) showToast('error', failure);
          });
        }}
        returnFocusRef={historyTriggerRef}
      />

      <SaveTaskDrawer
        open={saveTaskFor !== null}
        messages={messages}
        messageId={saveTaskFor}
        provider={summaryProvider}
        onClose={() => setSaveTaskFor(null)}
        onSaved={(name) => {
          setSaveTaskFor(null);
          void refreshShortcuts();
          showToast('success', t('recordedTask.savedNotice', { name }));
        }}
      />

      <div className="relative flex min-w-0 flex-1 flex-col">
          <WorkbenchHeader
            historyOpen={historyOpen}
            runStatus={headerRunStatus}
            onToggleHistory={toggleHistory}
            onNewChat={newChat}
            onOpenSettings={openSettings}
            historyTriggerRef={historyTriggerRef}
          />

          {providers.length === 0 && <ProviderBanner onOpenSettings={openSettings} />}

          <div className="relative flex-1 overflow-hidden">
            <main ref={scrollRef} className="h-full overflow-y-auto">
              <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-6 px-4 py-6">
                {messages.length === 0 ? (
                  <WorkbenchEmptyState />
                ) : (
                  messages.map((m, i) => (
                    <Message
                      key={m.id}
                      message={m}
                      busy={busy}
                      requestBlocked={requestBlocked}
                      showThinkingIndicator={
                        i === messages.length - 1 &&
                        busy &&
                        !pendingConfirmation &&
                        !pendingQuestion &&
                        !hasRunningActivityStep
                      }
                      editing={editingId === m.id}
                      discardCount={editingId === m.id ? discardedCount(messages, m.id) : 0}
                      isLastMessage={i === messages.length - 1}
                      canRegenerate={m.role === 'assistant' && canRegenerateMessage(messages, m.id)}
                      canSaveTask={m.role === 'assistant' && canSaveAsTask(messages, m.id)}
                      onQuote={quoteReply}
                      onBeginEdit={handleBeginEdit}
                      onCancelEdit={handleCancelEdit}
                      onSubmitEdit={submitEdit}
                      onRegenerate={handleRegenerate}
                      onSaveTask={handleSaveTask}
                      liveSteps={liveStepsInBubble && i === messages.length - 1 ? activitySteps : undefined}
                    />
                  ))
                )}
                {showLiveSteps && !liveStepsInBubble && <ActivityStepList steps={activitySteps} />}
                {pendingConfirmation && (
                  <ConfirmationCard
                    confirmation={pendingConfirmation}
                    onApprove={(silenceForRun) => respondToConfirmation(true, silenceForRun)}
                    onDeny={(silenceForRun) => respondToConfirmation(false, silenceForRun)}
                  />
                )}
                {pendingQuestion && (
                  <QuestionCard question={pendingQuestion} onSubmit={respondToQuestion} />
                )}
                {error && (
                  <div
                    role="alert"
                    className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                  >
                    <span>{error}</span>
                    {retryAction && (
                      <button
                        type="button"
                        onClick={retryAction}
                        className="shrink-0 rounded-full px-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                      >
                        {t('common.retry')}
                      </button>
                    )}
                  </div>
                )}
                {shortcutErrors.length > 0 && (
                  <div
                    role="alert"
                    className="rounded-lg border border-neutral-200 bg-neutral-100 p-3 text-sm text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300"
                  >
                    {t('chat.shortcutConfigError')}
                  </div>
                )}
              </div>
            </main>
            <ReplyQuoteBubble containerRef={scrollRef} onQuote={quoteReply} />
            {/* 浮在输入区正上方的一列：一次性提示和"回到底部"共用这个位置，各占一行而不是互相压住。
                容器本身不吃点击（pointer-events-none），否则这一整条会挡住下面消息里的按钮。 */}
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center gap-2 px-4">
              {toast && <Toast toast={toast} onDismiss={() => setToast(null)} />}
              {showJumpToBottom && (
                <button
                  type="button"
                  onClick={jumpToBottom}
                  className="pointer-events-auto flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 shadow-lg transition-colors hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
                >
                  <IconChevronDown className="h-3.5 w-3.5" />
                  {t('chat.jumpToBottom')}
                </button>
              )}
            </div>
          </div>

          <WorkbenchComposer
            busy={busy}
            pageContext={pageContext}
            providers={providers}
            selectedProviderId={selectedProviderId}
            selectedModel={selectedModel}
            pendingFocusToken={pendingFocusToken}
            quotedSelection={quotedSelection}
            quotedSource={quotedSource}
            attachments={pendingAttachments}
            onSend={submitMessage}
            onStop={stop}
            shortcuts={resolvedShortcuts}
            onRetryPageContext={refreshPageContext}
            onRunShortcut={executeShortcut}
            onSelectProviderModel={selectProviderAndModel}
            onClearQuotedSelection={clearQuotedSelection}
            onAddAttachmentFiles={addAttachmentFiles}
            onCapturePageScreenshot={capturePageScreenshot}
            onRemoveAttachment={removeAttachment}
            onRetryAttachment={retryAttachment}
            tabReferences={referencedTabs}
            onLoadReferencableTabs={loadReferencableTabs}
            onAddTabReference={addTabReference}
            onRemoveTabReference={removeTabReference}
          />
      </div>
    </div>
  );
}
function ProviderBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
      <span>{t('banner.noProviderPrefix')}</span>
      <button
        onClick={onOpenSettings}
        className="font-medium underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200"
      >
        {t('common.settings')}
      </button>
      <span>{t('banner.noProviderSuffix')}</span>
    </div>
  );
}

/* ---------------- 消息区 ---------------- */

// memo 包裹：App 把整个 store 一次性解构订阅，任何字段变化（比如输入框打字）都会
// 重渲染 App，进而重渲染 messages.map 生成的每一个 <Message>。没有 memo 的话，这会
// 连带把每条历史消息里的 <Markdown> 解析树在完全无关的按键上重新构建一遍。配合调用方
// 传入的 handleBeginEdit / handleCancelEdit / submitEdit（均为 useCallback 稳定引用），
// 这里的浅比较才能真正跳过没变化的消息。
const Message = memo(function Message({
  message,
  busy,
  requestBlocked,
  showThinkingIndicator,
  editing,
  discardCount,
  isLastMessage,
  canRegenerate,
  canSaveTask,
  onQuote,
  onBeginEdit,
  onCancelEdit,
  onSubmitEdit,
  onRegenerate,
  onSaveTask,
  liveSteps,
}: {
  message: UIMessage;
  busy: boolean;
  requestBlocked: boolean;
  showThinkingIndicator: boolean;
  editing: boolean;
  discardCount: number;
  isLastMessage: boolean;
  canRegenerate: boolean;
  canSaveTask: boolean;
  /** 把整条回复作为引用交给面板（store.quoteReply，会自行截断）——划词气泡的键盘可达替代入口。 */
  onQuote: (text: string) => void;
  onBeginEdit: (id: string) => void;
  onCancelEdit: () => void;
  onSubmitEdit: (id: string, content: string) => void;
  onRegenerate: (id: string) => void;
  onSaveTask: (id: string) => void;
  /** 本轮运行中的实时步骤；只有正在运行的最后一条助手消息会拿到。 */
  liveSteps?: ActivityStep[];
}) {
  const { t } = useTranslation();
  const { role, content } = message;

  if (role === 'user') {
    if (editing) {
      return (
        <div className="flex justify-end">
          <div className="w-full max-w-[85%]">
            <MessageEditor
              initialContent={content}
              discardCount={discardCount}
              disabled={requestBlocked}
              onCancel={onCancelEdit}
              onSubmit={(content) => onSubmitEdit(message.id, content)}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-end gap-1">
        {message.quotedText && (
          <div
            role="note"
            aria-label={t(message.quoteSource === 'reply' ? 'workbench.quotedReplyLabel' : 'workbench.quotedSelectionLabel')}
            className="max-w-[85%] rounded-xl border-l-2 border-indigo-400 bg-neutral-100 px-3 py-1.5 dark:border-indigo-500 dark:bg-neutral-900"
          >
            <p className="line-clamp-3 text-xs text-neutral-500 dark:text-neutral-400">{message.quotedText}</p>
          </div>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {message.attachments.map((attachment) => (
              <AttachmentChip key={attachment.id} attachment={attachment} />
            ))}
          </div>
        )}
        {message.tabReferences && message.tabReferences.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {message.tabReferences.map((reference) => (
              <span
                key={reference.id}
                title={reference.url}
                className="inline-flex max-w-[12rem] items-center rounded-full border border-neutral-300 px-2 py-0.5 text-xs text-neutral-500 dark:border-neutral-700"
              >
                <span className="truncate">{reference.title}</span>
              </span>
            ))}
          </div>
        )}
        {/* max-w 必须挂在这一行上：它是 items-end 列的直接子项，百分比才会参照消息列宽度。
            若挂到里面的气泡上，参照系会退化成气泡自身被内容撑出的宽度，短文本也会被截到 85% 而换行。 */}
        <div className="group flex max-w-[85%] items-center gap-1.5">
          {!requestBlocked && isEditableMessage(message) && (
            <button
              type="button"
              onClick={() => onBeginEdit(message.id)}
              aria-label={t('chat.editMessageAriaLabel')}
              title={t('chat.editMessageAriaLabel')}
              // 只挂 hover 会让这个功能对键盘用户不存在，因此同时响应 focus-visible。
              className="shrink-0 rounded-md p-1.5 text-neutral-400 opacity-0 transition-opacity hover:text-neutral-600 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 group-hover:opacity-100 dark:hover:text-neutral-200"
            >
              <IconPencil className="h-3.5 w-3.5" />
            </button>
          )}
          {/* 浅灰而不是近黑：用户自己的话是已知信息，视觉上不该比助手的回答还重。 */}
          <div className="min-w-0 whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-neutral-200/80 px-4 py-2.5 text-sm text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100">
            {content}
          </div>
        </div>
      </div>
    );
  }
  // 会话中段的空 assistant 占位（例如第一个 token 到达前中止了一轮，随后又发了新消息）
  // 是 toMessageRecords 设计明确要保留的（承载轮次结构），但渲染层没有理由把它画出来：
  // 非 busy 且无内容时整行都不渲染，避免出现「一个头像 + 一张空卡片」。
  // busy && !content（当前这一轮还没收到首个 token）必须继续走下面的 TypingDots 分支。
  if (!busy && !content) return null;
  // 有工具正在跑时，步骤列表里闪烁的"进行中"那一行已经是等待反馈，不再叠一个 TypingDots。
  const liveStepRunning = liveSteps?.some((step) => step.status === 'running') ?? false;
  return (
    // 不再画 "R" 头像：只有两方的对话里，左白卡片 / 右灰气泡已经说清了谁在说话，
    // 头像加间距却要在 360~400px 的侧栏里吃掉约 40px，长表格、代码块因此多折一行。
    <div className="group flex">
      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-white px-4 py-3 shadow-sm ring-1 ring-neutral-200/70 dark:bg-neutral-900 dark:ring-neutral-800">
        {message.reasoning && message.reasoning.length > 0 && (
          <ReasoningBlock
            segments={message.reasoning}
            trimmedChars={message.reasoningTrimmedChars}
            droppedSegments={message.reasoningDroppedSegments}
            omittedChars={message.reasoningOmittedChars}
            running={busy && isLastMessage}
            autoExpand={busy && isLastMessage && !content}
          />
        )}
        {content ? (
          // data-reply-body 是 ReplyQuoteBubble 认定"选中的是回复正文"的唯一标记（思考过程、步骤列表不挂）。
          <div data-reply-body="">
            <MarkdownBlock content={content} />
          </div>
        ) : busy && !liveStepRunning && !(isLastMessage && message.reasoning?.length) ? (
          // 正在流式输出推理时，"思考中…"标题已经是等待反馈，不再叠一个 TypingDots。
          <TypingDots />
        ) : null}
        {content && showThinkingIndicator && (
          <div className="mt-1">
            <TypingDots />
          </div>
        )}
        {message.taskOutcome && (
          <div className="mt-2">
            <div
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                message.taskOutcome.outcome === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : message.taskOutcome.outcome === 'partial'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-red-700 dark:text-red-400'
              }`}
              title={message.taskOutcome.reason}
            >
              {message.taskOutcome.outcome === 'success' ? (
                <IconCheck className="h-3.5 w-3.5" />
              ) : message.taskOutcome.outcome === 'partial' ? (
                <IconAlertTriangle className="h-3.5 w-3.5" />
              ) : (
                <IconClose className="h-3.5 w-3.5" />
              )}
              <span>{t(`chat.taskOutcome.${message.taskOutcome.outcome}`)}</span>
            </div>
            {/* 没做成时"为什么"才是用户最需要的那句，不能只藏在悬停提示里（侧栏里也常常没有鼠标悬停）。
                成功时原因多半是复述回答，照旧只放 title，不再多占一行。 */}
            {message.taskOutcome.outcome !== 'success' && message.taskOutcome.reason && (
              <p
                title={message.taskOutcome.reason}
                className="mt-0.5 line-clamp-3 pl-5 text-xs text-neutral-600 dark:text-neutral-300"
              >
                {message.taskOutcome.reason}
              </p>
            )}
          </div>
        )}
        {message.stopped && (
          <div className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400">
            <IconStop className="h-3.5 w-3.5" />
            <span>{t('chat.stoppedBadge')}</span>
          </div>
        )}
        {message.contextTruncated && (
          <div className="mt-2 inline-flex items-center gap-1.5 text-xs text-neutral-400 dark:text-neutral-500">
            <IconAlertTriangle className="h-3.5 w-3.5" />
            <span>{t('chat.contextTruncatedNotice')}</span>
          </div>
        )}
        {liveSteps && liveSteps.length > 0 ? (
          <div className={content || message.reasoning?.length ? 'mt-2' : undefined}>
            <ActivityStepList steps={liveSteps} />
          </div>
        ) : (
          message.activitySteps && message.activitySteps.length > 0 && (
            <ArchivedActivitySteps steps={message.activitySteps} />
          )
        )}
        {content && (!busy || !isLastMessage) && (
          // 最后一条回复的操作常驻可见：复制、重新生成、保存为指令几乎都发生在刚收到的这条上，
          // 只靠悬停才出现等于让人先猜到"这里有按钮"。更早的消息保持悬停/聚焦才显示，免得满屏图标。
          <div
            className={`mt-2 flex items-center gap-1 transition-opacity ${
              isLastMessage ? '' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'
            }`}
          >
            <CopyMessageButton content={content} />
            {/* 划词“追问”气泡只对鼠标可达：键盘/读屏用户没有任何入口。这条按钮把整条回复
                （store.quoteReply 自带截断）作为引用，补上这块（UI 走查 P3-10）；
                精确到段落的引用仍然靠气泡。与复制同属“对这段文字做点什么”，排在它旁边。 */}
            <button
              type="button"
              onClick={() => onQuote(content)}
              aria-label={t('chat.quoteReplyAriaLabel')}
              title={t('chat.quoteReplyAriaLabel')}
              className="inline-flex items-center gap-1 rounded-md p-1.5 text-neutral-400 transition-colors hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:text-neutral-200"
            >
              <IconMessage className="h-3.5 w-3.5" />
            </button>
            {isLastMessage && !requestBlocked && canRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(message.id)}
                aria-label={t('chat.regenerateAriaLabel')}
                title={t('chat.regenerateAriaLabel')}
                className="inline-flex items-center gap-1 rounded-md p-1.5 text-neutral-400 transition-colors hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:text-neutral-200"
              >
                <IconRefresh className="h-3.5 w-3.5" />
              </button>
            )}
            {!requestBlocked && canSaveTask && (
              <button
                type="button"
                onClick={() => onSaveTask(message.id)}
                aria-label={t('chat.saveAsTaskAriaLabel')}
                title={t('chat.saveAsTaskAriaLabel')}
                className="inline-flex items-center gap-1 rounded-md p-1.5 text-neutral-400 transition-colors hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:text-neutral-200"
              >
                <IconBookmark className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function CopyMessageButton({ content }: { content: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      return;
    }
    setCopied(true);
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={t(copied ? 'chat.copiedLabel' : 'chat.copyMessageAriaLabel')}
      title={t(copied ? 'chat.copiedLabel' : 'chat.copyMessageAriaLabel')}
      className="inline-flex items-center gap-1 rounded-md p-1.5 text-neutral-400 transition-colors hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:text-neutral-200"
    >
      {copied ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
    </button>
  );
}

// 一轮结束后，运行期间的实时步骤条（ActivityStepList，渲染在消息列表下方）就被清空了——
// 这里是它在消息里的存档版本：默认折叠，避免每条历史消息都摊开一截步骤明细，
// 但保留"事后能看到 agent 到底做了什么"的能力（ref: [[project-ux-perf-audit-2026-09-01]] P1-6）。
function ArchivedActivitySteps({ steps }: { steps: ActivityStep[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 transition-colors hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-neutral-400 dark:hover:text-neutral-200"
      >
        <IconChevronRight className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        {t('chat.viewStepsToggle', { count: steps.length })}
      </button>
      {open && (
        <div className="mt-1.5">
          <ActivityStepList steps={steps} />
        </div>
      )}
    </div>
  );
}

function TypingDots() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1 py-1" aria-label={t('chat.generatingAriaLabel')}>
      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-neutral-400 [animation-delay:-0.3s] motion-reduce:animate-none dark:bg-neutral-500" />
      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-neutral-400 [animation-delay:-0.15s] motion-reduce:animate-none dark:bg-neutral-500" />
      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-neutral-400 motion-reduce:animate-none dark:bg-neutral-500" />
    </span>
  );
}

// 全流程唯一真正阻塞、等人做决定的交互，却和普通消息一样渲染在滚动流里——长会话下它
// 大概率落在视口外，用户只会觉得「agent 卡住了」。所以它必须自己把人带过来：
// 滚动到可见 + 抢焦点 + alertdialog 角色（读屏会主动播报）。
// 注意不加 aria-modal：面板其余部分（输入框、历史）此时仍然可用，我们也没有做焦点陷阱，
// 谎报 modal 会让读屏用户以为卡片之外的内容都不存在。
function ConfirmationCard({
  confirmation,
  onApprove,
  onDeny,
}: {
  confirmation: PendingConfirmation;
  onApprove: (silenceForRun: boolean) => void;
  onDeny: (silenceForRun: boolean) => void;
}) {
  const { t } = useTranslation();
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const summaryId = useId();
  // kind 缺省按 'submit' 处理：已持久化的旧快照里没有这个字段。
  const takeover = confirmation.kind === 'takeover';
  // 行为规则命中的提交性点击（批量填写后点按钮）：不能断言是提交，标题与按钮都不说「提交」。
  const commit = confirmation.kind === 'commit';
  // 「本次任务内不再询问」的勾选状态（ref: 2026-11-14-confirm-silence-for-run-design.md）。
  const [silenceForRun, setSilenceForRun] = useState(false);

  // 依赖 toolCallId 而不是只跑一次：同一轮里可能连着来第二个待确认的提交
  // （confirm-gate 逐次询问），换了一张卡就要重新把人带过来；勾选也一并归位——
  // 不能把上一张卡的授权悄悄带到一张用户还没看过的新卡上。
  useEffect(() => {
    setSilenceForRun(false);
    const card = cardRef.current;
    if (!card) return;
    // jsdom 及部分嵌入环境没有实现 scrollIntoView。
    card.scrollIntoView?.({ block: 'nearest' });
    // 焦点落在卡片本身而不是「确认提交」按钮上：读屏能读到完整标题+摘要，
    // 而且用户随手一个回车不会直接把表单发出去。
    card.focus();
  }, [confirmation.toolCallId]);

  return (
    <div
      ref={cardRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={summaryId}
      tabIndex={-1}
      onKeyDown={(event) => {
        // dialog 的常规约定：Esc 取消。这里的“取消”是拒绝提交，也就是安全的那一侧。
        // Esc 不携带静默授权：安全侧不携带任何形式的“记住”。
        if (event.key === 'Escape') {
          event.stopPropagation();
          onDeny(false);
        }
      }}
      className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-amber-900/60 dark:bg-amber-950/30"
    >
      <div id={titleId} className="mb-2 flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200">
        {t(takeover ? 'confirm.takeoverTitle' : commit ? 'confirm.commitTitle' : 'confirm.title')}
      </div>
      {takeover && (
        <p className="mb-1 text-amber-900/90 dark:text-amber-200/90">{t('confirm.takeoverBody')}</p>
      )}
      <p id={summaryId} className="mb-2 whitespace-pre-line text-amber-900/90 dark:text-amber-200/90">
        {confirmation.summary}
      </p>
      {confirmation.codePreview && (
        <pre className="mb-2 max-h-40 overflow-auto rounded-lg bg-neutral-900/90 p-2 text-xs text-neutral-100">
          {confirmation.codePreview}
        </pre>
      )}
      {/* 提交表单不可撤销，不能画成绿色的「安全放行」。改用与卡片同源的琥珀色（警示语义），
          并让「拒绝」保持同等尺寸和实心描边——两个选项等重，而不是一主一次。
          这是全流程唯一要人拍板的地方，按钮给足 36px 高、14px 字，各占一半宽度，不让人点偏。 */}
      <div className="flex gap-2">
        <button
          onClick={() => onApprove(silenceForRun)}
          className="h-9 flex-1 rounded-lg bg-amber-600 px-4 text-sm font-medium text-white transition-colors hover:bg-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700"
        >
          {t(takeover ? 'confirm.takeoverResume' : commit ? 'confirm.commitApprove' : 'confirm.approve')}
        </button>
        <button
          onClick={() => onDeny(silenceForRun)}
          className="h-9 flex-1 rounded-lg border border-neutral-400 bg-white px-4 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
        >
          {t(takeover ? 'confirm.takeoverStop' : 'confirm.deny')}
        </button>
      </div>
      {/* 提交/疑似提交卡才提供“本次任务内不再询问”：takeover 问的是“人插手了还要不要继续”，
          每一次都必须本人回答，没有可以沿用的答案。两个按钮都受它影响——拒绝同样可以
          “这类操作别再问我”（后续同类提交一律自动拒绝，模型会读到明确的拒绝理由）。 */}
      {!takeover && (
        <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-xs text-amber-800 dark:text-amber-300/80">
          <input
            type="checkbox"
            checked={silenceForRun}
            onChange={(event) => setSilenceForRun(event.target.checked)}
            className="h-3.5 w-3.5 cursor-pointer accent-amber-600"
          />
          {t('confirm.silenceForRun')}
        </label>
      )}
      <p className="mt-2 text-xs text-amber-800 dark:text-amber-300/80">
        {t(takeover ? 'confirm.takeoverHint' : commit ? 'confirm.commitHint' : 'confirm.approveHint')}
      </p>
    </div>
  );
}

// 提问卡答案框的自动长高封顶（4 行上下）：问的常是“收货地址”这类一句装不下的内容，
// 但答案框不能无限撑破消息流里的卡片，超出部分内部滚动。
// 与下面 textarea className 里的 max-h-28（112px）是同一上限的两处写法：改一处必须同步另一处。
const ANSWER_MAX_HEIGHT_PX = 112;

// 与 ConfirmationCard 同一套“把人带过来”的模式（ref: 该卡上方注释）：滚动到可见 + 焦点落
// 在卡片本身 + alertdialog 角色让读屏主动播报。焦点不直接放输入框：读屏得先听到完整的
// 标题和问题才谈得上回答，而且卡片不是按钮，用户随手一个回车也不会误发。依赖 toolCallId
// 而不是只跑一次：同一轮里可能连着来第二个问题，换了一张卡就要重新把人带过来。
// 不接 Esc：提问没有“拒绝”这条应答通道，agent 在等一个答案，Esc 把卡收走只会让人
// 以为问题可以就这么算了。
function QuestionCard({
  question,
  onSubmit,
}: {
  question: PendingQuestion;
  onSubmit: (answer: string) => void;
}) {
  const { t } = useTranslation();
  const [answer, setAnswer] = useState('');
  const [composing, setComposing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const questionId = useId();

  // 随内容长高、封顶后内部滚动：先归零再读 scrollHeight，删字时高度才会回落
  // （与 Composer/MessageEditor 同款手法）。
  useEffect(() => {
    const el = answerRef.current;
    if (!el) return;
    if (!answer) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, ANSWER_MAX_HEIGHT_PX)}px`;
  }, [answer]);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    // jsdom 及部分嵌入环境没有实现 scrollIntoView。
    card.scrollIntoView?.({ block: 'nearest' });
    card.focus();
  }, [question.toolCallId]);

  const submit = () => {
    const trimmed = answer.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setAnswer('');
  };

  return (
    <div
      ref={cardRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={questionId}
      tabIndex={-1}
      className="rounded-xl border border-indigo-300 bg-indigo-50 p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-indigo-900/60 dark:bg-indigo-950/30"
    >
      <div id={titleId} className="mb-2 flex items-center gap-2 font-medium text-indigo-900 dark:text-indigo-200">
        {t('askUser.title')}
      </div>
      <p id={questionId} className="mb-2 whitespace-pre-line text-indigo-900/90 dark:text-indigo-200/90">{question.question}</p>
      {/* 答案常不止一行（UI 走查 P2-9），用 textarea；键位与 Composer/MessageEditor
          保持一致：Enter 提交、Shift+Enter 换行。isComposing/composing 双保险：
          输入法里按回车确认候选词绝不能顺手把答案发出去。 */}
      <div className="flex items-end gap-2">
        <textarea
          ref={answerRef}
          rows={1}
          aria-label={t('askUser.placeholder')}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (composing || e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          placeholder={t('askUser.placeholder')}
          className="min-h-9 max-h-28 min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-indigo-800 dark:bg-neutral-900 dark:text-neutral-100"
        />
        <button
          onClick={submit}
          disabled={!answer.trim()}
          className="h-9 shrink-0 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          {t('askUser.submit')}
        </button>
      </div>
    </div>
  );
}
