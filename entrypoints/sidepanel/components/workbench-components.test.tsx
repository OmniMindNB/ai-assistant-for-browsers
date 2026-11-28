import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRecord } from '@/lib/db';
import type { PendingAttachment } from '@/lib/chat/attachments';
import { interpolate, LocaleProvider } from '@/lib/i18n';
import { en } from '@/lib/i18n/locales/en';
import { zh } from '@/lib/i18n/locales/zh';
import type { ProviderConfig } from '@/lib/settings';
import type { ResolvedShortcutCommand } from '@/lib/workbench/presentation';
import { STATUS_MIN_INTERVAL_MS } from '@/lib/workbench/status-throttle';
import type { ActivityStep, PageContextState } from '../store';
import App from '../App';
import MessageEditor from '../MessageEditor';
import { ActivityStepList } from './ActivityStepList';
import { HistoryDrawer } from './HistoryDrawer';
import { WorkbenchEmptyState } from './WorkbenchEmptyState';
import { WorkbenchHeader } from './WorkbenchHeader';
import { WorkbenchComposer, type WorkbenchComposerProps } from './WorkbenchComposer';
import { AttachmentChip } from './AttachmentChip';
import { Toast, TOAST_SUCCESS_MS } from './Toast';

const chatStore = {
  messages: [],
  activitySteps: [],
  busy: false,
  error: null,
  pendingConfirmation: null,
  pendingQuestion: null,
  providers: [],
  selectedProviderId: null,
  selectedModel: '',
  conversations: [],
  conversationId: 'active',
  shortcuts: [],
  shortcutErrors: [],
  pageContext: {
    status: 'available' as const,
    tabId: 1,
    title: 'Example article',
    url: 'https://example.com/article',
  } as PageContextState,
  quotedSelection: null,
  quotedSource: 'page' as const,
  // 必须和 store.ts 的初值一致：非 0 会让 composer 以为收到了划词提问，在挂载时抢走焦点。
  pendingFocusToken: 0,
  selectionHintToken: 0,
  pendingAttachments: [],
  referencedTabs: [],
  clearQuotedSelection: vi.fn(),
  quoteReply: vi.fn(),
  addAttachmentFiles: vi.fn(),
  capturePageScreenshot: vi.fn(),
  removeAttachment: vi.fn(),
  retryAttachment: vi.fn(),
  disposeAttachments: vi.fn(),
  loadReferencableTabs: vi.fn().mockResolvedValue([]),
  addTabReference: vi.fn(),
  removeTabReference: vi.fn(),
  refreshProvider: vi.fn(),
  refreshShortcuts: vi.fn(),
  refreshConversations: vi.fn(),
  refreshPageContext: vi.fn(),
  selectProviderAndModel: vi.fn(),
  send: vi.fn(),
  editMessage: vi.fn(),
  regenerate: vi.fn(),
  runShortcut: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn(),
  openConversation: vi.fn(),
  removeConversation: vi.fn(),
  clearAllConversations: vi.fn(),
  respondToConfirmation: vi.fn(),
  respondToQuestion: vi.fn(),
  restoreTabConversation: vi.fn(),
  exportConversation: vi.fn(),
};
let storageChangeListener: ((changes: Record<string, unknown>, areaName: string) => void) | undefined;

vi.mock('../store', () => ({ useChat: () => chatStore }));

const now = new Date(2026, 6, 30, 12, 0, 0);
const records: ConversationRecord[] = [
  {
    id: 'google',
    title: 'Google page summary',
    createdAt: new Date(2026, 6, 30, 8, 0, 0).getTime(),
    updatedAt: new Date(2026, 6, 30, 9, 0, 0).getTime(),
  },
  {
    id: 'shopping',
    title: 'Shopping comparison',
    createdAt: new Date(2026, 6, 29, 8, 0, 0).getTime(),
    updatedAt: new Date(2026, 6, 29, 9, 0, 0).getTime(),
  },
];

function Harness() {
  const [historyOpen, setHistoryOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <LocaleProvider>
      <WorkbenchHeader
        historyOpen={historyOpen}
        onToggleHistory={() => setHistoryOpen((open) => !open)}
        onNewChat={vi.fn()}
        onOpenSettings={vi.fn()}
        historyTriggerRef={triggerRef}
      />
      <HistoryDrawer
        open={historyOpen}
        conversations={records}
        activeConversationId="google"
        now={now}
        onClose={() => setHistoryOpen(false)}
        onNewChat={vi.fn()}
        onPick={vi.fn()}
        onRemove={vi.fn()}
        onClearAll={vi.fn()}
        returnFocusRef={triggerRef}
      />
    </LocaleProvider>
  );
}

function renderDrawer(onRemove = vi.fn(), onClearAll = vi.fn(), conversations = records, onExport?: (id: string) => void) {
  return render(
    <LocaleProvider>
      <HistoryDrawer
        open
        conversations={conversations}
        activeConversationId="google"
        now={now}
        onClose={vi.fn()}
        onNewChat={vi.fn()}
        onPick={vi.fn()}
        onRemove={onRemove}
        onClearAll={onClearAll}
        onExport={onExport}
      />
    </LocaleProvider>,
  );
}

function renderDrawerWithBackground() {
  return render(
    <LocaleProvider>
      <button type="button">Background control</button>
      <HistoryDrawer
        open
        conversations={records}
        activeConversationId="google"
        now={now}
        onClose={vi.fn()}
        onNewChat={vi.fn()}
        onPick={vi.fn()}
        onRemove={vi.fn()}
        onClearAll={vi.fn()}
      />
    </LocaleProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn().mockReturnValue({ addEventListener: vi.fn(), removeEventListener: vi.fn(), matches: false });
  HTMLElement.prototype.scrollTo = vi.fn();
  // jsdom 不实现 scrollIntoView，确认卡挂载时会调它。
  HTMLElement.prototype.scrollIntoView = vi.fn();
  (globalThis as any).browser.storage.onChanged = {
    addListener: vi.fn((listener) => { storageChangeListener = listener; }),
    removeListener: vi.fn(),
  };
  Object.assign(chatStore, {
    messages: [],
    activitySteps: [],
    busy: false,
    error: null,
    pendingConfirmation: null,
    pendingQuestion: null,
    pendingFocusToken: 0,
    pendingAttachments: [],
    referencedTabs: [],
    shortcuts: [],
    conversations: [],
    pageContext: {
      status: 'available' as const,
      tabId: 1,
      title: 'Example article',
      url: 'https://example.com/article',
    },
  });
  chatStore.send.mockResolvedValue(true);
  storageChangeListener = undefined;
});

afterEach(() => vi.restoreAllMocks());

const availableContext: PageContextState = {
  status: 'available',
  tabId: 1,
  title: 'Example article',
  url: 'https://example.com/article',
  favIconUrl: 'https://example.com/favicon.ico',
};

const emptyStateShortcuts: ResolvedShortcutCommand[] = Array.from({ length: 5 }, (_, index) => ({
  config: {
    id: `shortcut-${index + 1}`,
    origin: 'custom',
    scope: 'none',
    customized: true,
    name: `Shortcut ${index + 1}`,
    prompt: `Prompt ${index + 1}`,
  },
  resolved: {
    id: `shortcut-${index + 1}`,
    origin: 'custom',
    scope: 'none',
    customized: true,
    name: `Shortcut ${index + 1}`,
    prompt: `Prompt ${index + 1}`,
  },
}));

const readingShortcut: ResolvedShortcutCommand = {
  config: {
    id: 'reading',
    origin: 'builtin',
    scope: 'page',
    customized: false,
    name: 'Reading',
    prompt: 'Read the page',
  },
  resolved: {
    id: 'reading',
    origin: 'builtin',
    scope: 'page',
    customized: false,
    name: '阅读页面',
    prompt: 'Read the page',
  },
};

const composerProps: WorkbenchComposerProps = {
  busy: false,
  pageContext: availableContext,
  providers: [],
  selectedProviderId: null,
  selectedModel: '',
  shortcuts: [readingShortcut],
  pendingFocusToken: 0,
  quotedSelection: null,
  onSend: vi.fn(),
  onStop: vi.fn(),
  onRetryPageContext: vi.fn(),
  onRunShortcut: vi.fn(),
  onSelectProviderModel: vi.fn(),
  onClearQuotedSelection: vi.fn(),
  attachments: [],
  onAddAttachmentFiles: vi.fn(),
  onCapturePageScreenshot: vi.fn(),
  onRemoveAttachment: vi.fn(),
  onRetryAttachment: vi.fn(),
  tabReferences: [],
  onLoadReferencableTabs: async () => [],
  onAddTabReference: vi.fn(),
  onRemoveTabReference: vi.fn(),
};

const configuredProvider: ProviderConfig = {
  id: 'provider-1',
  name: 'Configured provider',
  baseURL: 'https://example.com/v1',
  apiKey: 'test-key',
  model: 'model-one',
  models: ['model-one', 'model-two'],
};

const readyPdf: PendingAttachment = {
  id: 'ready-pdf',
  name: 'ready.pdf',
  mimeType: 'application/pdf',
  size: 10,
  kind: 'pdf',
  status: 'ready',
  attachment: {
    id: 'ready-pdf',
    name: 'ready.pdf',
    mimeType: 'application/pdf',
    size: 10,
    kind: 'pdf',
    pageCount: 2,
    extractedChars: 20,
    truncated: false,
  },
  transientText: 'ready text',
};

const retryablePdfError: PendingAttachment = {
  id: 'failed-pdf',
  name: 'report.pdf',
  mimeType: 'application/pdf',
  size: 10,
  kind: 'pdf',
  status: 'error',
  file: new File(['%PDF-x'], 'report.pdf'),
  reason: 'parse-failed',
  retryable: true,
};

const parsingPdf: PendingAttachment = {
  status: 'parsing',
  id: 'parsing-pdf',
  taskId: 'parsing-task',
  file: new File([], 'parsing.pdf'),
  name: 'parsing.pdf',
  mimeType: 'application/pdf',
  size: 10,
  kind: 'pdf',
  completedPages: 1,
  pageCount: 4,
};

function ComposerHarness(props: Partial<WorkbenchComposerProps>) {
  return (
    <LocaleProvider>
      <WorkbenchComposer {...composerProps} {...props} />
    </LocaleProvider>
  );
}

describe('workbench composer', () => {
  it('shows PDF progress and disables send while parsing', () => {
    render(
      <ComposerHarness
        attachments={[{
          status: 'parsing',
          id: 'a',
          taskId: 't',
          file: new File([], 'report.pdf'),
          name: 'report.pdf',
          mimeType: 'application/pdf',
          size: 10,
          kind: 'pdf',
          completedPages: 2,
          pageCount: 4,
        }]}
      />,
    );

    expect(screen.getByText('50%')).toBeVisible();
    expect(screen.getByText('Parsing')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('does not submit with Enter while an attachment is parsing', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <ComposerHarness
        attachments={[parsingPdf]}
        onSend={onSend}
      />,
    );

    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
  });

  it('enables attachment-only send for a ready PDF', () => {
    render(<ComposerHarness attachments={[readyPdf]} />);

    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    expect(screen.getByText('2 pages')).toBeVisible();
  });

  it('shows retry only for retryable errors', async () => {
    const user = userEvent.setup();
    const onRetryAttachment = vi.fn();
    const nonRetryableError: PendingAttachment = {
      ...retryablePdfError,
      id: 'no-text-pdf',
      name: 'scan.pdf',
      reason: 'no-extractable-text',
      retryable: false,
    };
    render(
      <ComposerHarness
        attachments={[retryablePdfError, nonRetryableError]}
        onRetryAttachment={onRetryAttachment}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Retry report.pdf' }));
    expect(onRetryAttachment).toHaveBeenCalledWith(retryablePdfError.id);
    expect(screen.queryByRole('button', { name: 'Retry scan.pdf' })).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });

  it('lets valid text bypass an error attachment but will not send the error alone', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness attachments={[retryablePdfError]} />);
    const textbox = screen.getByRole('textbox');

    await user.type(textbox, 'summarize');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();

    await user.clear(textbox);
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('shows queued and truncated PDF states with accessible per-file removal', async () => {
    const user = userEvent.setup();
    const onRemoveAttachment = vi.fn();
    const queued: PendingAttachment = {
      status: 'queued',
      id: 'queued-pdf',
      taskId: 'queued-task',
      file: new File([], 'queued.pdf'),
      name: 'queued.pdf',
      mimeType: 'application/pdf',
      size: 10,
      kind: 'pdf',
    };
    const truncated: PendingAttachment = {
      id: 'truncated-pdf',
      name: 'long.pdf',
      mimeType: 'application/pdf',
      size: 10,
      kind: 'pdf',
      status: 'ready',
      attachment: {
        id: 'truncated-pdf',
        name: 'long.pdf',
        mimeType: 'application/pdf',
        size: 10,
        kind: 'pdf',
        pageCount: 2,
        extractedChars: 60_000,
        truncated: true,
      },
      transientText: 'ready text',
    };
    render(
      <ComposerHarness
        attachments={[queued, truncated]}
        onRemoveAttachment={onRemoveAttachment}
      />,
    );

    expect(screen.getByText('Waiting to parse')).toBeVisible();
    expect(screen.getByText('Truncated (too long)')).toHaveAttribute(
      'title',
      'Limited to the first 60,000 extracted characters',
    );
    await user.click(screen.getByRole('button', { name: 'Remove queued.pdf' }));
    expect(onRemoveAttachment).toHaveBeenCalledWith('queued-pdf');
  });

  it('renders historical PDF chips as read-only', () => {
    render(
      <LocaleProvider>
        <AttachmentChip attachment={readyPdf.attachment} />
      </LocaleProvider>,
    );

    expect(screen.getByText('ready.pdf')).toBeVisible();
    expect(screen.getByText('2 pages')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('highlights file drag without intercepting text drag and submits dropped files', () => {
    const onAddAttachmentFiles = vi.fn();
    render(<ComposerHarness onAddAttachmentFiles={onAddAttachmentFiles} />);
    const zone = screen.getByTestId('composer-drop-zone');
    const textPreventDefault = vi.fn();
    fireEvent.dragEnter(zone, {
      dataTransfer: { types: ['text/plain'] },
      preventDefault: textPreventDefault,
    });
    expect(screen.queryByText('Drop to add PDF')).toBeNull();
    expect(textPreventDefault).not.toHaveBeenCalled();

    const pdf = new File(['%PDF-x'], 'report.pdf', { type: 'application/pdf' });
    fireEvent.dragEnter(zone, { dataTransfer: { types: ['Files'], files: [pdf] } });
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Drop to add PDF');
    fireEvent.drop(zone, { dataTransfer: { types: ['Files'], files: [pdf] } });
    expect(onAddAttachmentFiles).toHaveBeenCalledWith([pdf]);
    expect(screen.getByRole('textbox')).not.toHaveAttribute('placeholder', 'Drop to add PDF');
  });

  it('keeps the drop highlight while file drag moves across child controls', () => {
    render(<ComposerHarness />);
    const zone = screen.getByTestId('composer-drop-zone');

    fireEvent.dragEnter(zone, { dataTransfer: { types: ['Files'] } });
    fireEvent.dragEnter(screen.getByRole('textbox'), { dataTransfer: { types: ['Files'] } });
    fireEvent.dragLeave(screen.getByRole('textbox'), { dataTransfer: { types: ['Files'] } });
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Drop to add PDF');
    fireEvent.dragLeave(zone, { dataTransfer: { types: ['Files'] } });
    expect(screen.getByRole('textbox')).not.toHaveAttribute('placeholder', 'Drop to add PDF');
  });

  it('offers PDF files through the attachment picker', () => {
    const { container } = render(<ComposerHarness />);

    expect(container.querySelector('input[type="file"]')).toHaveAttribute(
      'accept',
      expect.stringContaining('.pdf,application/pdf'),
    );
  });

  it('does not intercept or submit file drops while generation is busy', () => {
    const onAddAttachmentFiles = vi.fn();
    render(<ComposerHarness busy onAddAttachmentFiles={onAddAttachmentFiles} />);
    const zone = screen.getByTestId('composer-drop-zone');
    const pdf = new File(['%PDF-x'], 'report.pdf', { type: 'application/pdf' });

    expect(fireEvent.dragEnter(zone, {
      dataTransfer: { types: ['Files'], files: [pdf] },
    })).toBe(true);
    expect(screen.getByRole('textbox')).not.toHaveAttribute('placeholder', 'Drop to add PDF');
    expect(fireEvent.drop(zone, {
      dataTransfer: { types: ['Files'], files: [pdf] },
    })).toBe(true);
    expect(onAddAttachmentFiles).not.toHaveBeenCalled();
  });

  it('exposes the PDF truncation limit as a keyboard-accessible description', () => {
    const truncated: PendingAttachment = {
      id: 'accessible-truncated-pdf',
      name: 'accessible.pdf',
      mimeType: 'application/pdf',
      size: 10,
      kind: 'pdf',
      status: 'ready',
      attachment: {
        id: 'accessible-truncated-pdf',
        name: 'accessible.pdf',
        mimeType: 'application/pdf',
        size: 10,
        kind: 'pdf',
        pageCount: 2,
        extractedChars: 60_000,
        truncated: true,
      },
      transientText: 'ready text',
    };
    render(
      <LocaleProvider>
        <AttachmentChip pending={truncated} onRemove={vi.fn()} onRetry={vi.fn()} />
      </LocaleProvider>,
    );

    const chip = screen.getByText('accessible.pdf').closest('div');
    expect(chip).toHaveAttribute('tabindex', '0');
    expect(chip).toHaveAccessibleDescription('Limited to the first 60,000 extracted characters');
  });

  it('focuses the textarea and moves the cursor to the end when pendingFocusToken advances', async () => {
    const { rerender } = render(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} pendingFocusToken={0} />
      </LocaleProvider>,
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    // fireEvent.change (unlike userEvent.type) does not focus the element, matching the scenario
    // this guards: text already sitting in the draft (e.g. restored across a panel remount)
    // before pendingFocusToken tells the composer to focus and place the cursor.
    fireEvent.change(textarea, { target: { value: 'quoted selection' } });
    expect(textarea).not.toHaveFocus();

    rerender(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} pendingFocusToken={12345} />
      </LocaleProvider>,
    );

    await waitFor(() => expect(textarea).toHaveFocus());
    expect(textarea.selectionStart).toBe('quoted selection'.length);
    expect(textarea.selectionEnd).toBe('quoted selection'.length);
  });

  it('renders the quoted selection as a dismissible card, separate from the (empty) textarea', () => {
    render(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} quotedSelection="the selected text" />
      </LocaleProvider>,
    );

    expect(screen.getByText('the selected text')).toBeInTheDocument();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });

  it('labels the quote card by its source, so a quoted reply is not announced as a page selection', () => {
    render(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} quotedSelection="part of the answer" quotedSource="reply" />
      </LocaleProvider>,
    );

    expect(screen.getByRole('note', { name: en['workbench.quotedReplyLabel'] })).toHaveTextContent('part of the answer');
  });

  it('does not render a quote card when there is no quoted selection', () => {
    render(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} quotedSelection={null} />
      </LocaleProvider>,
    );

    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('calls onClearQuotedSelection when the quote card dismiss button is clicked', async () => {
    const user = userEvent.setup();
    const onClearQuotedSelection = vi.fn();
    render(
      <LocaleProvider>
        <WorkbenchComposer
          {...composerProps}
          quotedSelection="the selected text"
          onClearQuotedSelection={onClearQuotedSelection}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: en['workbench.clearQuotedSelection'] }));

    expect(onClearQuotedSelection).toHaveBeenCalledOnce();
  });

  it('sends on Enter with an empty input when a quoted selection is pending', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(true);
    render(
      <LocaleProvider>
        <WorkbenchComposer {...composerProps} quotedSelection="the selected text" onSend={onSend} />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');

    expect(onSend).toHaveBeenCalledWith('');
  });

  it('opens slash commands, filters, and runs the selected command', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/阅读');
    expect(screen.getByRole('menu')).toBeVisible();
    await user.keyboard('{ArrowDown}{Enter}');

    expect(onRunShortcut).toHaveBeenCalledWith(readingShortcut.config);
  });

  it('blocks slash-command submission while an attachment is parsing', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness attachments={[parsingPdf]} onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/阅读');
    await user.keyboard('{Enter}');

    expect(onRunShortcut).not.toHaveBeenCalled();
  });

  it('disables composer quick shortcuts while an attachment is parsing', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness attachments={[parsingPdf]} onRunShortcut={onRunShortcut} />);

    const shortcut = screen.getByRole('button', { name: '阅读页面' });
    expect(shortcut).toBeDisabled();
    await user.click(shortcut);
    expect(onRunShortcut).not.toHaveBeenCalled();
  });

  it('sends on Enter and inserts a newline on Shift+Enter', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);

    await user.type(screen.getByRole('textbox'), 'hello');
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledOnce();
    await user.keyboard('{Shift>}{Enter}{/Shift}');

    expect(onSend).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox')).toHaveValue('hello\n');
  });

  it('does not send while composing with an IME', () => {
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);
    const textbox = screen.getByRole('textbox');
    fireEvent.change(textbox, { target: { value: '你好' } });

    fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
  });

  it('opens the slash-command menu via the merged insert menu and keeps focus on the textarea for keyboard nav', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness onRunShortcut={onRunShortcut} />);

    const trigger = screen.getByRole('button', { name: 'Add content' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const insertMenu = screen.getByRole('menu', { name: 'Add content' });
    await user.click(within(insertMenu).getByRole('menuitem', { name: 'Slash commands' }));

    const menu = screen.getByRole('menu', { name: 'Slash commands' });
    expect(within(menu).getByText('阅读页面')).toBeVisible();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());

    // 焦点回到输入框，说明键盘导航（这里是直接 Enter 选中高亮的第一项）照常可用。
    await user.keyboard('{Enter}');
    expect(onRunShortcut).toHaveBeenCalledWith(readingShortcut.config);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('toggles the insert menu closed on a second click of the trigger button', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness />);

    const trigger = screen.getByRole('button', { name: 'Add content' });
    await user.click(trigger);
    expect(screen.getByRole('menu', { name: 'Add content' })).toBeVisible();

    await user.click(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('starts region selection from the insert menu without sending the draft', async () => {
    const user = userEvent.setup();
    const onCapturePageScreenshot = vi.fn();
    const onSend = vi.fn();
    render(<ComposerHarness onCapturePageScreenshot={onCapturePageScreenshot} onSend={onSend} />);

    const input = screen.getByRole('textbox');
    await user.type(input, 'What does this chart show?');
    await user.click(screen.getByRole('button', { name: 'Add content' }));
    await user.click(screen.getByRole('menuitem', { name: 'Capture region' }));

    expect(onCapturePageScreenshot).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue('What does this chart show?');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes slash commands with Escape without clearing the input', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness />);

    await user.type(screen.getByRole('textbox'), '/阅读');
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('/阅读');
  });

  it('does not send a slash query when no command matches', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);

    const textbox = screen.getByRole('textbox');
    await user.type(textbox, '/missing');
    expect(textbox).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('No matching commands');
    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(textbox).toHaveValue('/missing');
  });

  it('does not invoke sending for an empty input', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);

    await user.type(screen.getByRole('textbox'), '   ');
    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
  });

  it('connects the model trigger to its menu and supports keyboard selection', async () => {
    const user = userEvent.setup();
    const onSelectProviderModel = vi.fn();
    render(
      <ComposerHarness
        providers={[configuredProvider]}
        selectedProviderId={configuredProvider.id}
        selectedModel="model-one"
        onSelectProviderModel={onSelectProviderModel}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Select provider and model' });
    trigger.focus();
    await user.keyboard('{ArrowDown}');

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', 'workbench-model-menu');
    expect(screen.getByRole('menu', { name: 'Model selection' })).toBeVisible();
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'model-one' })).toHaveFocus());
    await user.keyboard('{ArrowDown}{Enter}');

    expect(onSelectProviderModel).toHaveBeenCalledWith(configuredProvider.id, 'model-two');
  });

  // 400px 的侧栏里，"火山引擎 deepseek-v4-flash" 这种带 provider 前缀的按钮会把工具条挤到折行，
  // 而 provider 名在下拉里每个分组标题上都写着，触发器上重复一遍并不增加信息。
  it('模型触发器只显示模型名，provider 名收进 title', () => {
    render(<ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />);

    const trigger = screen.getByRole('button', { name: 'Select provider and model' });
    expect(trigger).toHaveTextContent('model-one');
    expect(trigger).not.toHaveTextContent('Configured provider');
    expect(trigger).toHaveAttribute('title', 'Configured provider · model-one');
  });

  // 旧样式（纯文字+小箭头）看起来像一行说明文字，不像能点的东西（UI 走查 P2-7）。
  it('模型触发器画成描边胶囊，与快捷指令胶囊同一套视觉语法', () => {
    render(<ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />);

    const trigger = screen.getByRole('button', { name: 'Select provider and model' });
    expect(trigger.className).toContain('rounded-full');
    expect(trigger.className).toContain('border');
    expect(trigger.className).not.toContain('rounded-lg');
  });

  // 快捷指令多时横向滚动会把后面的胶囊裁没（2026-09-07 反馈），整条折行又让输入框随侧栏宽度上下跳。
  // 现在只占一行，放不下的收进"+N"，点开就是 / 面板。
  it('胶囊只占一行，放不下的收进 +N，点开是 / 面板', async () => {
    const user = userEvent.setup();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.getAttribute('data-testid') === 'composer-shortcuts' ? 254 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-chip') ? 100 : 0;
    });
    render(<ComposerHarness shortcuts={emptyStateShortcuts} />);

    const row = screen.getByTestId('composer-shortcuts');
    expect(row).toHaveClass('flex-nowrap', 'overflow-hidden');
    expect(row).not.toHaveClass('flex-wrap');
    // 250 可用：40（+N）+ 2×(100+8) = 256 放不下，只留 1 个，其余 4 个收起。
    expect(within(row).getByRole('button', { name: emptyStateShortcuts[0].resolved.name })).toBeVisible();
    expect(within(row).queryByRole('button', { name: emptyStateShortcuts[1].resolved.name })).toBeNull();

    const more = within(row).getByRole('button', { name: '4 more shortcuts' });
    expect(more).toHaveTextContent('+4');
    await user.click(more);
    const menu = screen.getByRole('menu', { name: 'Slash commands' });
    // 被收起的指令在面板里都找得到。
    for (const { resolved } of emptyStateShortcuts) {
      expect(within(menu).getByRole('menuitem', { name: resolved.name })).toBeInTheDocument();
    }
    await user.click(more);
    expect(screen.queryByRole('menu', { name: 'Slash commands' })).not.toBeInTheDocument();
  });

  it('模型选择器在输入框底栏里，不在胶囊行', () => {
    render(<ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />);

    const trigger = screen.getByRole('button', { name: 'Select provider and model' });
    expect(screen.getByTestId('composer-drop-zone')).toContainElement(trigger);
    expect(screen.getByTestId('composer-shortcuts')).not.toContainElement(trigger);
  });

  // 曾经只渲染前 4 条，设置页有 5 条时第 5 条在侧边栏里凭空消失，用户只能靠 / 面板找到它
  // （2026-09-07 反馈）。工具条既然会折行，就没有截断的理由了。
  it('渲染全部可用快捷指令，不再只取前 4 条', () => {
    render(<ComposerHarness shortcuts={emptyStateShortcuts} />);

    for (const { resolved } of emptyStateShortcuts) {
      expect(screen.getByRole('button', { name: resolved.name })).toBeVisible();
    }
  });

  it('anchors the model menu to the full composer width at narrow sidepanel sizes', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />);
    await user.click(screen.getByRole('button', { name: 'Select provider and model' }));
    // 菜单锚在输入框（drop zone）上，左右与它对齐。
    const menu = screen.getByRole('menu', { name: 'Model selection' });
    expect(menu).toHaveClass('left-0', 'right-0');
    expect(screen.getByTestId('composer-drop-zone')).toContainElement(menu);
  });

  it('closes an open model menu when focus leaves the composer', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />
        <button type="button">Outside composer</button>
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Select provider and model' }));
    expect(screen.getByRole('menu', { name: 'Model selection' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Outside composer' }));

    expect(screen.queryByRole('menu', { name: 'Model selection' })).not.toBeInTheDocument();
  });

  it('closes the model menu with Escape and after Tab leaves the composer', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />
        <button type="button">Outside composer</button>
      </>,
    );

    const trigger = screen.getByRole('button', { name: 'Select provider and model' });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Model selection' })).not.toBeInTheDocument();

    trigger.focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'model-one' })).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'model-two' })).toHaveFocus());
    // 菜单是输入框里最后一个可聚焦块，下一次 Tab 就离开 composer。
    await user.tab();

    expect(screen.getByRole('button', { name: 'Outside composer' })).toHaveFocus();
    expect(screen.queryByRole('menu', { name: 'Model selection' })).not.toBeInTheDocument();
  });

  it('uses one popover for slash commands and model selection', async () => {
    const user = userEvent.setup();
    render(
      <ComposerHarness providers={[configuredProvider]} selectedProviderId={configuredProvider.id} selectedModel="model-one" />,
    );

    await user.type(screen.getByRole('textbox'), '/阅读');
    expect(screen.getByRole('menu', { name: 'Slash commands' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Select provider and model' }));

    expect(screen.queryByRole('menu', { name: 'Slash commands' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Model selection' })).toBeVisible();
  });

  it('only shows a page-context notice for errored tabs, not restricted ones', () => {
    const { rerender } = render(<ComposerHarness pageContext={availableContext} />);
    expect(screen.queryByText('This page cannot be read.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry page context' })).not.toBeInTheDocument();

    rerender(<ComposerHarness pageContext={{ status: 'loading' }} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(<ComposerHarness pageContext={{ status: 'restricted', tabId: 2, title: 'Extensions', url: 'chrome://extensions/' }} />);
    expect(screen.queryByText('This page cannot be read.')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    const onRetryPageContext = vi.fn();
    rerender(<ComposerHarness pageContext={{ status: 'error', message: 'Offline' }} onRetryPageContext={onRetryPageContext} />);
    expect(screen.getByText('Page context unavailable: Offline')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveClass('flex-wrap', 'items-center', 'gap-2');
    expect(screen.getByRole('button', { name: 'Retry page context' })).toHaveClass('shrink-0');
    fireEvent.click(screen.getByRole('button', { name: 'Retry page context' }));
    expect(onRetryPageContext).toHaveBeenCalledOnce();
  });

  // 可读的当前页默认进上下文，不画任何常驻指示；引用行只属于用户显式加进来的页面。
  // 受限页是唯一例外——它回答“这轮为什么读不了页面”
  // （ref: 2026-11-15-composer-page-context-chip-design.md）。
  it('does not show a page chip for the default-attached page', () => {
    render(<ComposerHarness />);

    expect(screen.queryByTestId('composer-page-context')).not.toBeInTheDocument();
    // 没有可播报的页面状态：输入框不带 description。
    expect(screen.getByRole('textbox')).not.toHaveAccessibleDescription();
  });

  it('shows the restricted-page note chip when the tab cannot be read', () => {
    const { rerender } = render(
      <ComposerHarness
        pageContext={{ status: 'restricted', tabId: 2, title: 'Extensions', url: 'chrome://extensions/' }}
      />,
    );

    const chip = screen.getByTestId('composer-page-context');
    expect(chip).toHaveTextContent('Extensions');
    expect(chip).toHaveAttribute('title', en['workbench.pageRestrictedTitle']);
    // 没有 favicon 时回退文档图标，不画 img；受限不是用户能摘掉的状态，没有 ×。
    expect(chip.querySelector('img')).toBeNull();
    expect(within(chip).queryByRole('button')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription('No page context');

    // 有 favicon 时用它（favIconUrl 经 GET_ACTIVE_TAB 透传进 PageContextState）。
    rerender(
      <ComposerHarness
        pageContext={{ status: 'restricted', tabId: 2, title: 'Extensions', url: 'chrome://extensions/', favIconUrl: 'https://example.com/favicon.ico' }}
      />,
    );
    expect(screen.getByTestId('composer-page-context').querySelector('img')).toHaveAttribute(
      'src',
      'https://example.com/favicon.ico',
    );
  });

  it('keeps the page chip out of the composer for transient loading and errored tabs', () => {
    const { rerender } = render(<ComposerHarness pageContext={{ status: 'loading' }} />);
    expect(screen.queryByTestId('composer-page-context')).not.toBeInTheDocument();

    rerender(<ComposerHarness pageContext={{ status: 'error', message: 'Offline' }} />);
    expect(screen.queryByTestId('composer-page-context')).not.toBeInTheDocument();
  });

  it('keeps English and Chinese composer labels in sync', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    expect(en['chat.noMatchingSlashCommands']).toBe('No matching commands');
    expect(zh['chat.noMatchingSlashCommands']).toBe('没有匹配的快捷指令');
  });

  it('shows stop instead of send while busy', () => {
    render(<ComposerHarness busy />);

    expect(screen.getByRole('button', { name: 'Stop generating' })).toBeVisible();
  });

  const playbookDescription = { applicability: 'Any expense form with a total field', steps: ['Fill the total', 'Click next'] };
  const recordedCommand: ResolvedShortcutCommand = {
    config: {
      id: 'shortcut-rec',
      origin: 'recorded',
      scope: 'page',
      customized: true,
      name: 'Expense report',
      prompt: 'File an expense report',
      trajectory: [{ tool: 'browser_click', target: '「Next」' }],
    },
    resolved: {
      id: 'shortcut-rec',
      origin: 'recorded',
      scope: 'page',
      customized: true,
      name: 'Expense report',
      prompt: 'File an expense report',
      trajectory: [{ tool: 'browser_click', target: '「Next」' }],
    },
  };

  it('stages a recorded task instead of running it, then runs it with the typed note', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness shortcuts={[readingShortcut, recordedCommand]} onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    expect(onRunShortcut).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer-pending-task')).toHaveTextContent('Expense report');
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Anything different this time? (optional) Press Enter to run');

    await user.type(screen.getByRole('textbox'), 'amount 300{Enter}');
    expect(onRunShortcut).toHaveBeenCalledWith(recordedCommand.config, { supplement: 'amount 300' });
    expect(screen.queryByTestId('composer-pending-task')).toBeNull();
  });

  it('runs a staged recorded task with no note when Enter is pressed on an empty input', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness shortcuts={[recordedCommand]} onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    expect(onRunShortcut).toHaveBeenCalledWith(recordedCommand.config, undefined);
  });

  // 录制型指令在 / 面板里带第二行描述（playbook 适用场景）：存了十几条之后名字认不出
  // “它上次到底干了什么”，这一句才是信任的来源（UI 走查 P3-12）。没有 playbook 则不显示。
  it('describes recorded commands in the slash menu with their playbook applicability', async () => {
    const user = userEvent.setup();
    const withPlaybook = {
      ...recordedCommand,
      config: { ...recordedCommand.config, playbook: playbookDescription },
      resolved: { ...recordedCommand.resolved, playbook: playbookDescription },
    };
    render(<ComposerHarness shortcuts={[withPlaybook, recordedCommand]} />);

    await user.type(screen.getByRole('textbox'), '/');

    expect(screen.getAllByRole('menuitem', { name: 'Expense report' })).toHaveLength(2);
    // 有 playbook 的那条带第二行；没有的那条（总结失败、只存了轨迹）不显示——
    // getByText 要求恰好一个匹配，两条都画就会在这里毕掉。
    expect(screen.getByText('Any expense form with a total field')).toBeVisible();
  });

  it('cancels a staged recorded task with Escape or its close button', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    const onSend = vi.fn();
    render(<ComposerHarness shortcuts={[recordedCommand]} onRunShortcut={onRunShortcut} onSend={onSend} />);

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('composer-pending-task')).toBeNull();
    await user.keyboard('{Enter}');
    expect(onRunShortcut).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel running "Expense report"' }));
    expect(screen.queryByTestId('composer-pending-task')).toBeNull();
  });

  it('keeps recorded tasks out of the quick shortcut chips', () => {
    render(<ComposerHarness shortcuts={[readingShortcut, recordedCommand]} />);
    const chips = screen.getByTestId('composer-shortcuts');
    expect(within(chips).getByRole('button', { name: '阅读页面' })).toBeInTheDocument();
    expect(within(chips).queryByRole('button', { name: 'Expense report' })).toBeNull();
  });

  it('treats a staged task note starting with "/" as plain text, not a slash command', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness shortcuts={[recordedCommand]} onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('composer-pending-task')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox'), '/Read the thing');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');

    expect(onRunShortcut).toHaveBeenCalledOnce();
    expect(onRunShortcut).toHaveBeenCalledWith(recordedCommand.config, { supplement: '/Read the thing' });
  });

  it('treats a staged task note containing "@" as plain text, not a tab mention', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    const onLoadReferencableTabs = vi.fn().mockResolvedValue([]);
    render(
      <ComposerHarness
        shortcuts={[recordedCommand]}
        onRunShortcut={onRunShortcut}
        onLoadReferencableTabs={onLoadReferencableTabs}
      />,
    );

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('composer-pending-task')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox'), 'ping @doc');
    await user.keyboard('{Enter}');

    expect(onLoadReferencableTabs).not.toHaveBeenCalled();
    expect(onRunShortcut).toHaveBeenCalledWith(recordedCommand.config, { supplement: 'ping @doc' });
  });

  it('clears a staged task when a toolbar quick-shortcut chip is clicked', async () => {
    const user = userEvent.setup();
    const onRunShortcut = vi.fn();
    render(<ComposerHarness shortcuts={[readingShortcut, recordedCommand]} onRunShortcut={onRunShortcut} />);

    await user.type(screen.getByRole('textbox'), '/Expense');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('composer-pending-task')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '阅读页面' }));

    expect(onRunShortcut).toHaveBeenCalledWith(readingShortcut.config);
    expect(screen.queryByTestId('composer-pending-task')).toBeNull();
  });
});

describe('activity step list', () => {
  const steps: ActivityStep[] = [
    { id: 'call-1', description: 'Clicked "button.buy"', status: 'done' },
    { id: 'call-2', description: 'Failed to click "button.confirm"', status: 'failed' },
    { id: 'call-3', description: 'Typing into "input.name"', status: 'running' },
  ];

  it('renders one row per step with a shared status container', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    expect(screen.getByRole('list', { name: 'Execution steps' })).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('Clicked "button.buy"')).toBeVisible();
    expect(screen.getByText('Failed to click "button.confirm"')).toBeVisible();
    expect(screen.getByText('Typing into "input.name"')).toBeVisible();
  });

  it('gives the failed row distinct (red) styling', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    const failedText = screen.getByText('Failed to click "button.confirm"');
    expect(failedText.closest('li')?.className).toContain('text-red-700');
  });

  // 完成行是写操作事后唯一的追溯入口，正文字号 12px 必须过 AA 4.5:1：
  // 亮色下 neutral-400 只有约 2.4:1，暗色下 neutral-500 只有约 4.2:1，两边都得抬一档。
  it('gives the done row muted-but-AA-contrast styling in both themes', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    const className = screen.getByText('Clicked "button.buy"').closest('li')?.className ?? '';
    expect(className).toContain('text-neutral-600');
    expect(className).toContain('dark:text-neutral-400');
    expect(className).not.toContain(' text-neutral-400');
  });

  // 进行中必须比已完成更醒目，而不是更淡——这是列表里唯一“现在在发生”的一行。
  it('gives the running row accent styling stronger than the done row', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    const running = screen.getByText('Typing into "input.name"').closest('li')?.className ?? '';
    expect(running).toContain('text-indigo-700');
    expect(running).toContain('dark:text-indigo-300');
    expect(running).toContain('font-medium');
  });

  it('gives a running list more height than an all-done (archived) one', () => {
    const { rerender } = render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    expect(screen.getByRole('list').className).toContain('max-h-48');

    rerender(
      <LocaleProvider>
        <ActivityStepList steps={steps.map((step) => ({ ...step, status: 'done' as const }))} />
      </LocaleProvider>,
    );
    expect(screen.getByRole('list').className).toContain('max-h-32');
  });

  // 每新增一步整个列表都会重排，挂 aria-live 会让读屏反复重播大段内容。
  // 播报改由 header 那条经过节流的常驻状态行承担，这里只保留视觉与事后回看。
  it('不再是 live region，避免与 header 状态行重复播报', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={steps} />
      </LocaleProvider>,
    );
    const list = screen.getByRole('list');
    expect(list).not.toHaveAttribute('aria-live');
    expect(list).not.toHaveAttribute('role', 'status');
  });

  it('把合并后的重试次数显示出来', () => {
    render(
      <LocaleProvider>
        <ActivityStepList
          steps={[{ id: 'call-3', description: 'Failed to click "#pay"', status: 'failed', attempt: 3 }]}
        />
      </LocaleProvider>,
    );
    expect(screen.getByText('Failed to click "#pay"（attempt 3）')).toBeVisible();
  });

  it('第一次尝试不显示次数后缀', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={[{ id: 'call-1', description: 'Clicking "#pay"', status: 'running' }]} />
      </LocaleProvider>,
    );
    expect(screen.getByText('Clicking "#pay"')).toBeVisible();
  });

  // 序号给滚动列表位置感：24+ 步的写任务里，没有它用户不知道已经走了多远。
  it('给工具步骤编号，但跳过流程提示和接管痕迹', () => {
    render(
      <LocaleProvider>
        <ActivityStepList
          steps={[
            { id: 'c1', description: 'Read page', status: 'done', signature: 'browser_read_page:{}' },
            { id: 'takeover-c1', description: 'You took over', status: 'done' },
            { id: 'c2', description: 'Clicked "#pay"', status: 'done', signature: 'browser_click:{}' },
            { id: 'tool-phase-end', description: 'Step limit reached', status: 'notice' },
          ]}
        />
      </LocaleProvider>,
    );

    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('1.');
    expect(rows[1]).not.toHaveTextContent('2.');
    // 接管痕迹没占号，所以下一个工具步骤仍然是 2——编号数的是实际操作次数。
    expect(rows[2]).toHaveTextContent('2.');
    expect(rows[3]).not.toHaveTextContent('3.');
  });

  // notice 不是一次工具调用，拿 done 的 ✓ 冒充会读成"这件事成功了"。
  it('notice 步骤用告警样式而不是完成样式', () => {
    render(
      <LocaleProvider>
        <ActivityStepList
          steps={[{ id: 'tool-phase-end', description: 'Step limit reached', status: 'notice' }]}
        />
      </LocaleProvider>,
    );
    const row = screen.getByText('Step limit reached').closest('li');
    expect(row?.className).toContain('text-amber-700');
  });

  it('renders a running step description verbatim', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={[{ id: 'call-1', description: 'Reading page', status: 'running' }]} />
      </LocaleProvider>,
    );
    expect(screen.getByText('Reading page')).toBeVisible();
  });

  it('shows a persistent current-tab banner taken from the last step, and omits it when operating on the panel tab', () => {
    const { rerender } = render(
      <LocaleProvider>
        <ActivityStepList
          steps={[{ id: 'call-1', description: 'Clicking "#pay"', status: 'running', tabLabel: '网上银行' }]}
        />
      </LocaleProvider>,
    );
    expect(screen.getByText('Currently operating on "网上银行"')).toBeVisible();

    rerender(
      <LocaleProvider>
        <ActivityStepList steps={[{ id: 'call-1', description: 'Reading page', status: 'running' }]} />
      </LocaleProvider>,
    );
    expect(screen.queryByText(/Currently operating on/)).not.toBeInTheDocument();
  });

  it('only prefixes a row with the tab label when it differs from the previous row', () => {
    render(
      <LocaleProvider>
        <ActivityStepList
          steps={[
            { id: 'call-1', description: 'Clicking "#a"', status: 'done', tabLabel: '网上银行' },
            { id: 'call-2', description: 'Clicking "#b"', status: 'done', tabLabel: '网上银行' },
            { id: 'call-3', description: 'Reading page', status: 'done' },
          ]}
        />
      </LocaleProvider>,
    );
    expect(screen.getByText('《网上银行》Clicking "#a"')).toBeVisible();
    expect(screen.getByText('Clicking "#b"')).toBeVisible();
    expect(screen.queryByText('《网上银行》Clicking "#b"')).not.toBeInTheDocument();
    expect(screen.getByText('Reading page')).toBeVisible();
  });

  it('expands a truncated row to full text on click, and collapses again on a second click', async () => {
    const user = userEvent.setup();
    const long = 'Filled "input[name=account-number-really-long-selector]" with "1234567890123456"';
    render(
      <LocaleProvider>
        <ActivityStepList steps={[{ id: 'call-1', description: long, status: 'done' }]} />
      </LocaleProvider>,
    );

    const row = screen.getByRole('button', { name: long });
    expect(row.className).toContain('truncate');
    expect(row).toHaveAttribute('aria-expanded', 'false');

    await user.click(row);
    expect(row.className).not.toContain('truncate');
    expect(row.className).toContain('whitespace-pre-wrap');
    expect(row).toHaveAttribute('aria-expanded', 'true');

    await user.click(row);
    expect(row.className).toContain('truncate');
    expect(row).toHaveAttribute('aria-expanded', 'false');
  });

  it('hides the activity step list while a confirmation is pending, but keeps approval working', async () => {
    const user = userEvent.setup();
    (chatStore as any).activitySteps = [{ id: 'call-1', description: 'Clicking "button.buy"', status: 'running' }];
    (chatStore as any).pendingConfirmation = {
      toolCallId: 'call-1',
      toolName: 'browser_type',
      summary: 'AI wants to type a value.',
    };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByText('Clicking "button.buy"')).toBeNull();
    expect(screen.getByText(/Confirm form submission/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Submit form' }));
    expect(chatStore.respondToConfirmation).toHaveBeenCalledWith(true, false);
  });

  it('quotes a selected passage of an assistant reply as a follow-up, and labels a quoted reply in history', async () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Why?', createdAt: 1, quotedText: 'earlier part', quoteSource: 'reply' },
      { id: 'm2', role: 'assistant', content: 'It runs in a sandbox.', createdAt: 2 },
    ];
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByRole('note', { name: en['workbench.quotedReplyLabel'] })).toHaveTextContent('earlier part');

    const text = screen.getByText('It runs in a sandbox.').firstChild!;
    const range = document.createRange();
    range.setStart(text, 13);
    range.setEnd(text, 20);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));

    fireEvent.click(await screen.findByRole('button', { name: en['workbench.quoteReplyButton'] }));
    expect(chatStore.quoteReply).toHaveBeenCalledWith('sandbox');
  });

  // 划词“追问”气泡只对鼠标可达；这条按钮是键盘/读屏用户的替代入口，把整条回复作为
  // 引用交给 store（UI 走查 P3-10）。精确到段落的引用仍靠气泡。
  it('exposes a keyboard-reachable quote action on each assistant reply', async () => {
    const user = userEvent.setup();
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Why?', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'It runs in a sandbox.', createdAt: 2 },
    ];
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: en['chat.quoteReplyAriaLabel'] }));
    expect(chatStore.quoteReply).toHaveBeenCalledWith('It runs in a sandbox.');
  });

  it('shows a trailing thinking indicator on the last message while busy with no running step', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Working on it', createdAt: 2 },
    ];
    (chatStore as any).busy = true;
    (chatStore as any).activitySteps = [];
    (chatStore as any).pendingConfirmation = null;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByLabelText('Generating')).toBeVisible();
  });

  it('does not show the trailing thinking indicator while a tool step is running', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Working on it', createdAt: 2 },
    ];
    (chatStore as any).busy = true;
    (chatStore as any).activitySteps = [{ id: 'call-1', description: 'Clicking "button.buy"', status: 'running' }];
    (chatStore as any).pendingConfirmation = null;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByLabelText('Generating')).toBeNull();
  });

  // 运行中的步骤画在最后一条助手消息里，也就是结束后"查看 N 步"所在的位置，收尾时原地折起而不是换位置。
  it('renders live activity steps inside the running assistant message', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Working on it', createdAt: 2 },
    ];
    (chatStore as any).busy = true;
    (chatStore as any).activitySteps = [{ id: 'call-1', description: 'Clicking "button.buy"', status: 'running' }];
    (chatStore as any).pendingConfirmation = null;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const list = screen.getByRole('list', { name: 'Execution steps' });
    expect(screen.getAllByRole('list', { name: 'Execution steps' })).toHaveLength(1);
    expect(list.closest('.group')).toHaveTextContent('Working on it');
  });

  it('shows step progress in the header instead of repeating the step description', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Working on it', createdAt: 2 },
    ];
    (chatStore as any).busy = true;
    (chatStore as any).activitySteps = [
      { id: 'call-1', description: 'Reading page', status: 'done', signature: 'a' },
      { id: 'call-2', description: 'Clicking "button.buy"', status: 'running', signature: 'b' },
    ];
    (chatStore as any).pendingConfirmation = null;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const status = screen.getByRole('status');
    expect(within(status).getByText('Working · step 2')).toBeVisible();
    // 看得见的完整描述只有步骤列表里那一行。
    const visible = screen.getAllByText('Clicking "button.buy"').filter((el) => !el.classList.contains('sr-only'));
    expect(visible).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Execution steps' })).toContainElement(visible[0]);
  });

  it('falls back to a standalone step list when the last message is not an assistant reply', () => {
    (chatStore as any).messages = [{ id: 'm1', role: 'user', content: 'Do something', createdAt: 1 }];
    (chatStore as any).busy = true;
    (chatStore as any).activitySteps = [{ id: 'call-1', description: 'Clicking "button.buy"', status: 'running' }];
    (chatStore as any).pendingConfirmation = null;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByRole('list', { name: 'Execution steps' })).toBeVisible();
  });

  it('renders a success badge with the reported reason as a tooltip', () => {
    (chatStore as any).messages = [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Done',
        createdAt: 1,
        taskOutcome: { outcome: 'success', reason: 'Filled and submitted the form.' },
      },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByText('Task completed')).toBeVisible();
    expect(screen.getByTitle('Filled and submitted the form.')).toBeVisible();
  });

  it('renders partial and failure badges with distinct labels', () => {
    (chatStore as any).messages = [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Partly done',
        createdAt: 1,
        taskOutcome: { outcome: 'partial', reason: 'Filled 2 of 3 fields.' },
      },
      {
        id: 'm2',
        role: 'user',
        content: 'try again',
        createdAt: 2,
      },
      {
        id: 'm3',
        role: 'assistant',
        content: 'Could not finish',
        createdAt: 3,
        taskOutcome: { outcome: 'failure', reason: 'Submit button was never found.' },
      },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByText('Partially completed')).toBeVisible();
    expect(screen.getByText('Task not completed')).toBeVisible();
    // 没做成时原因直接写出来，不只藏在 title 里。
    expect(screen.getByText('Filled 2 of 3 fields.', { selector: 'p' })).toBeVisible();
    expect(screen.getByText('Submit button was never found.', { selector: 'p' })).toBeVisible();
  });

  it('keeps the success reason in the tooltip only', () => {
    (chatStore as any).messages = [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Done',
        createdAt: 1,
        taskOutcome: { outcome: 'success', reason: 'Filled and submitted the form.' },
      },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByText('Filled and submitted the form.')).toBeNull();
  });

  it('keeps the action buttons visible on the last reply and hover-only on earlier ones', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Q1', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Earlier answer', createdAt: 2 },
      { id: 'm3', role: 'user', content: 'Q2', createdAt: 3 },
      { id: 'm4', role: 'assistant', content: 'Latest answer', createdAt: 4 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const [earlier, latest] = screen.getAllByRole('button', { name: 'Copy message' }).map((button) => button.parentElement!);
    expect(earlier).toHaveClass('opacity-0');
    expect(latest).not.toHaveClass('opacity-0');
  });

  it('copies an assistant message to the clipboard and shows transient "Copied" feedback', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Here is the answer', createdAt: 2 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Copy message' }));

    expect(writeText).toHaveBeenCalledWith('Here is the answer');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();
  });

  it('offers regenerate only on the last assistant message, and calls regenerate(id) on click', async () => {
    const user = userEvent.setup();
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'first', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'first answer', createdAt: 2 },
      { id: 'm3', role: 'user', content: 'second', createdAt: 3 },
      { id: 'm4', role: 'assistant', content: 'second answer', createdAt: 4 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getAllByRole('button', { name: 'Regenerate response' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Regenerate response' }));
    expect(chatStore.regenerate).toHaveBeenCalledWith('m4');
  });

  // 快捷操作的回复同样能重新生成——按消息上带的重放配方重跑，而不是原样重发标签文本。
  it('offers regenerate on a shortcut reply that carries a rerun recipe', async () => {
    const user = userEvent.setup();
    (chatStore as any).messages = [
      {
        id: 'm1',
        role: 'user',
        content: '📄 总结当前网页',
        createdAt: 1,
        kind: 'action',
        rerun: {
          shortcut: { id: 'builtin:summarize', origin: 'builtin', scope: 'page', customized: false, name: '总结当前网页', prompt: '总结这个页面' },
        },
      },
      { id: 'm2', role: 'assistant', content: 'summary answer', createdAt: 2 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Regenerate response' }));
    expect(chatStore.regenerate).toHaveBeenCalledWith('m2');
  });

  // 存量历史里的快捷操作消息没有配方，重跑不出来——展示一个点了没反应的按钮比不展示更糟。
  it('hides regenerate on a legacy shortcut reply with no rerun recipe', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: '📄 总结当前网页', createdAt: 1, kind: 'action' },
      { id: 'm2', role: 'assistant', content: 'summary answer', createdAt: 2 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Regenerate response' })).not.toBeInTheDocument();
  });

  it('hides regenerate while a request is in flight', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'first', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'first answer', createdAt: 2 },
    ];
    (chatStore as any).busy = false;
    (chatStore as any).pendingAttachments = [parsingPdf];
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Regenerate response' })).not.toBeInTheDocument();
  });

  it('does not render a badge when the message has no taskOutcome', () => {
    (chatStore as any).messages = [
      { id: 'm1', role: 'user', content: 'Do something', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'Working on it', createdAt: 2 },
    ];
    (chatStore as any).busy = false;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByText('Task completed')).toBeNull();
    expect(screen.queryByText('Partially completed')).toBeNull();
    expect(screen.queryByText('Task not completed')).toBeNull();
  });
});

// 确认卡是全流程唯一真正停下来等人的交互，却渲染在滚动流里，很可能落在视口外。
// 它必须自己把用户带过来（滚动 + 焦点 + 可播报的角色），否则表现出来就是「agent 卡住了」。
describe('confirmation card', () => {
  const pendingConfirmation = {
    toolCallId: 'call-1',
    toolName: 'browser_click',
    summary: 'AI wants to submit the login form.',
  };

  it('exposes itself as an alertdialog labelled by its title and summary', () => {
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('🔒 Confirm form submission');
    expect(dialog).toHaveAccessibleDescription('AI wants to submit the login form.');
  });

  it('scrolls itself into view and takes focus when it appears', () => {
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog.scrollIntoView).toHaveBeenCalled();
    // 焦点落在卡片本身而不是「确认提交」按钮上：读屏能读到完整标题+摘要，
    // 且用户随手一个回车不会直接把表单发出去。
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveAttribute('tabindex', '-1');
  });

  it('denies on Escape', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.keyboard('{Escape}');
    expect(chatStore.respondToConfirmation).toHaveBeenCalledWith(false, false);
  });

  // 提交表单不可撤销，不该被画成一个绿色的「安全放行」按钮。
  it('does not style the irreversible approval as a safe/go action', () => {
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const approve = screen.getByRole('button', { name: 'Submit form' });
    const deny = screen.getByRole('button', { name: 'Deny' });
    expect(approve.className).not.toContain('emerald');
    expect(approve.className).toContain('amber');
    // 两颗按钮同权重：拒绝不是一个需要费劲才找得到的次要选项。
    // 又是全流程唯一要人拍板的地方，所以都给足 36px 高、14px 字，并平分宽度。
    for (const button of [approve, deny]) {
      expect(button).toHaveClass('h-9', 'flex-1', 'text-sm');
      expect(button).not.toHaveClass('text-xs');
    }
  });

  // 接管暂停复用同一条应答通道，但问的是完全不同的问题：不是"这次提交放不放行"，
  // 而是"人已经插手了，还接着做吗"。文案和按钮必须跟着换，否则用户会以为要提交表单。
  it('以接管变体呈现 kind=takeover，而不是表单提交文案', () => {
    (chatStore as any).pendingConfirmation = { ...pendingConfirmation, kind: 'takeover' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('✋ You took over this page');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop here' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Submit form' })).not.toBeInTheDocument();
  });

  it('接管变体同样会滚动到可见并取焦', () => {
    (chatStore as any).pendingConfirmation = { ...pendingConfirmation, kind: 'takeover' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog.scrollIntoView).toHaveBeenCalled();
    expect(dialog).toHaveFocus();
  });

  it('“到此为止”走的是拒绝那条应答', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingConfirmation = { ...pendingConfirmation, kind: 'takeover' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Stop here' }));
    expect(chatStore.respondToConfirmation).toHaveBeenCalledWith(false, false);
  });

  // 「本次任务内不再询问」只出现在提交/疑似提交卡上，且勾选状态随两个按钮一起发走
  // （ref: 2026-11-14-confirm-silence-for-run-design.md）。
  it('提交卡勾选「本次任务内不再询问」后，批准把勾选状态一并传给应答通道', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('checkbox', { name: en['confirm.silenceForRun'] }));
    await user.click(screen.getByRole('button', { name: 'Submit form' }));
    expect(chatStore.respondToConfirmation).toHaveBeenCalledWith(true, true);
  });

  it('拒绝同样携带勾选状态——「这类操作别再问我」对两个方向都成立', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('checkbox', { name: en['confirm.silenceForRun'] }));
    await user.click(screen.getByRole('button', { name: 'Deny' }));
    expect(chatStore.respondToConfirmation).toHaveBeenCalledWith(false, true);
  });

  it('接管卡不提供「本次任务内不再询问」——每一次都必须本人回答', () => {
    (chatStore as any).pendingConfirmation = { ...pendingConfirmation, kind: 'takeover' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  // kind 缺省必须按表单提交处理：已经落盘的旧快照里没有这个字段。
  it('缺少 kind 的旧快照仍按表单提交呈现', () => {
    (chatStore as any).pendingConfirmation = pendingConfirmation;
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('🔒 Confirm form submission');
  });
});

// 提问卡（UI 走查 P2-9）：答案常不止一行，输入框是 textarea；键位与 Composer 一致
// （Enter 提交、Shift+Enter 换行），且输入法组合中的回车绝不提交。
describe('question card', () => {
  it('submits the trimmed answer on Enter', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingQuestion = { toolCallId: 'q-1', question: 'Which address should I use?' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const box = screen.getByRole('textbox', { name: en['askUser.placeholder'] });
    await user.type(box, '  No.8 Nanjing Rd  ');
    await user.keyboard('{Enter}');

    expect(chatStore.respondToQuestion).toHaveBeenCalledWith('No.8 Nanjing Rd');
  });

  it('lets Shift+Enter insert a newline instead of submitting', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingQuestion = { toolCallId: 'q-1', question: 'Which address?' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const box = screen.getByRole('textbox', { name: en['askUser.placeholder'] });
    await user.type(box, 'Line one{Shift>}{Enter}{/Shift}Line two');
    expect(chatStore.respondToQuestion).not.toHaveBeenCalled();
    expect(box).toHaveValue('Line one\nLine two');

    await user.keyboard('{Enter}');
    expect(chatStore.respondToQuestion).toHaveBeenCalledWith('Line one\nLine two');
  });

  it('does not submit when Enter only confirms an IME composition', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingQuestion = { toolCallId: 'q-1', question: 'Which address?' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    const box = screen.getByRole('textbox', { name: en['askUser.placeholder'] });
    await user.type(box, '南京市');
    fireEvent.compositionStart(box);
    await user.keyboard('{Enter}'); // 输入法里确认候选词的回车
    expect(chatStore.respondToQuestion).not.toHaveBeenCalled();

    fireEvent.compositionEnd(box);
    await user.keyboard('{Enter}'); // 真正的提交
    expect(chatStore.respondToQuestion).toHaveBeenCalledWith('南京市');
  });
});

describe('workbench context controls', () => {
  it('disables composer shortcuts while an attachment is parsing', async () => {
    const user = userEvent.setup();
    (chatStore as any).shortcuts = emptyStateShortcuts.map(({ config }) => config);
    (chatStore as any).pendingAttachments = [parsingPdf];
    render(<LocaleProvider><App /></LocaleProvider>);

    const shortcut = screen.getByRole('button', { name: 'Shortcut 1' });
    expect(shortcut).toBeDisabled();
    await user.click(shortcut);
    expect(chatStore.runShortcut).not.toHaveBeenCalled();
  });

  it('disables an open message editor while an attachment is parsing', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <LocaleProvider>
        <MessageEditor
          initialContent="updated question"
          discardCount={0}
          disabled
          onCancel={vi.fn()}
          onSubmit={onSubmit}
        />
      </LocaleProvider>,
    );

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(screen.getByRole('textbox', { name: 'Edit message' }));
    await user.keyboard('{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // 同一个“发送这条消息”动作必须与 Composer 的发送按钮同色：近黑是“停止”的专属色
  // （UI 走查 P2-8）。
  it('styles the editor send button as the same primary action as the composer send', () => {
    render(
      <LocaleProvider>
        <MessageEditor initialContent="x" discardCount={0} onCancel={vi.fn()} onSubmit={vi.fn()} />
      </LocaleProvider>,
    );

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.className).toContain('bg-indigo-600');
    expect(send.className).not.toContain('bg-neutral-900');
  });

  it('routes attachment retries from the compact chip to the store', async () => {
    const user = userEvent.setup();
    (chatStore as any).pendingAttachments = [retryablePdfError];
    render(<LocaleProvider><App /></LocaleProvider>);

    await user.click(screen.getByRole('button', { name: 'Retry report.pdf' }));

    expect(chatStore.retryAttachment).toHaveBeenCalledWith('failed-pdf');
  });

  it('disposes transient attachments when the sidepanel unmounts', () => {
    const { unmount } = render(<LocaleProvider><App /></LocaleProvider>);

    unmount();

    expect(chatStore.disposeAttachments).toHaveBeenCalledOnce();
  });

  it('refreshes providers when browser storage changes externally', () => {
    render(<LocaleProvider><App /></LocaleProvider>);
    storageChangeListener?.({
      'runi:settings': { newValue: {} },
    }, 'local');
    expect(chatStore.refreshProvider).toHaveBeenCalled();
  });
  it('sends with browser tools on an available page by default', async () => {
    const user = userEvent.setup();
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.type(screen.getByRole('textbox', { name: 'Message input' }), 'Summarize this');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(chatStore.send).toHaveBeenCalledWith('Summarize this', { withoutBrowserTools: false }));
  });

  it('automatically sends restricted-page messages without browser tools, with no click required', async () => {
    const user = userEvent.setup();
    chatStore.pageContext = {
      status: 'restricted',
      tabId: 4,
      title: 'Extensions',
      url: 'chrome://extensions/',
    };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.type(screen.getByRole('textbox', { name: 'Message input' }), 'Open settings');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(chatStore.send).toHaveBeenCalledWith('Open settings', { withoutBrowserTools: true }));
  });

  it('automatically sends error-status messages without browser tools, with no click required', async () => {
    const user = userEvent.setup();
    chatStore.pageContext = { status: 'error', message: 'Offline' };
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByText('Page context unavailable: Offline')).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: 'Message input' }), 'Open settings');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(chatStore.send).toHaveBeenCalledWith('Open settings', { withoutBrowserTools: true }));
  });

  it('shows a single unified empty-state message regardless of intent', () => {
    render(
      <LocaleProvider>
        <WorkbenchEmptyState />
      </LocaleProvider>,
    );

    expect(screen.getByText('Ready when you are')).toBeVisible();
    expect(
      screen.getByText('I can read this page — and click, fill in, and navigate it for you.'),
    ).toBeVisible();
  });

  // 空状态和输入区曾经各渲染一排胶囊，取的是同一份快捷指令数据，
  // 于是首屏永远把同样几个快捷指令摆两遍。入口只留常驻的输入区那一处。
  it('选区类指令没选中文字时弹一条中性、会自动消失的轻提示，而不是错误', () => {
    (chatStore as any).selectionHintToken = 123;
    try {
      render(<LocaleProvider><App /></LocaleProvider>);
      expect(screen.getByRole('status')).toHaveTextContent('Select some text on the page first, then try again');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      (chatStore as any).selectionHintToken = 0;
    }
  });

  it('首屏每个快捷指令只出现一次，空状态不再重复渲染一排胶囊', () => {
    (chatStore as any).shortcuts = emptyStateShortcuts.map(({ config }) => config);
    render(<LocaleProvider><App /></LocaleProvider>);

    expect(screen.getAllByRole('button', { name: 'Shortcut 1' })).toHaveLength(1);
    expect(within(screen.getByRole('main')).queryByRole('button', { name: /Shortcut/ })).not.toBeInTheDocument();
  });

  // 示例区和输入区的快捷指令在首屏把同一件事说两遍，已整体删除：空状态不再有任何可点目标。
  it('空状态不展示示例或任何按钮', () => {
    render(
      <LocaleProvider>
        <WorkbenchEmptyState />
      </LocaleProvider>,
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});

describe('workbench history', () => {
  it('shows compact times and short dates instead of full toLocaleString stamps', () => {
    // 分组标题已把日期说了：今天/昨天两行只给时刻（两条同名由 getAllByText 兼容），
    // 更早的给短日期，往年补年；精确到秒的完整时间退到悬停（ref: UI 走查 P2-6）。
    renderDrawer(vi.fn(), vi.fn(), [
      { id: 'today-rec', title: 'Today talk', createdAt: 0, updatedAt: new Date(2026, 6, 30, 9, 5, 0).getTime() },
      { id: 'yesterday-rec', title: 'Yesterday talk', createdAt: 0, updatedAt: new Date(2026, 6, 29, 9, 5, 0).getTime() },
      { id: 'same-year-rec', title: 'Older this year', createdAt: 0, updatedAt: new Date(2026, 0, 15, 9, 5, 0).getTime() },
      { id: 'other-year-rec', title: 'Older year', createdAt: 0, updatedAt: new Date(2025, 11, 31, 9, 5, 0).getTime() },
    ]);

    expect(screen.getAllByText('9:05 AM')).toHaveLength(2);
    expect(screen.getByText('Jan 15')).toBeInTheDocument();
    expect(screen.getByText('Dec 31, 2025')).toBeInTheDocument();
    expect(
      screen.getByTitle(new Date(2026, 0, 15, 9, 5, 0).toLocaleString('en')),
    ).toBeInTheDocument();
  });

  it('opens and closes history with accessible state and returns focus to its trigger', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole('button', { name: 'Conversation history' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Conversation history' })).toBeVisible();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Conversation history' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('returns focus to the history trigger when closed with its close button', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole('button', { name: 'Conversation history' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('filters local conversation titles while retaining their date group', async () => {
    const user = userEvent.setup();
    renderDrawer();

    expect(screen.getByRole('heading', { name: 'Today' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Yesterday' })).toBeVisible();
    await user.type(screen.getByRole('searchbox'), 'Google');

    expect(screen.getByText('Google page summary')).toBeVisible();
    expect(screen.queryByText('Shopping comparison')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Today' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Yesterday' })).not.toBeInTheDocument();
  });

  it('only removes a conversation after a second confirming click, not the first', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    renderDrawer(onRemove);

    await user.click(screen.getByRole('button', { name: 'Delete conversation Shopping comparison' }));
    expect(onRemove).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm delete conversation Shopping comparison? Click again to delete.' }));
    expect(onRemove).toHaveBeenCalledWith('shopping');
  });

  it('tints the whole row red while a delete waits for its confirming click', async () => {
    const user = userEvent.setup();
    renderDrawer(vi.fn());

    await user.click(screen.getByRole('button', { name: 'Delete conversation Shopping comparison' }));
    const confirm = screen.getByRole('button', { name: 'Confirm delete conversation Shopping comparison? Click again to delete.' });
    // 整行染红而不只是角落按钮变色：第一次点击的反馈必须明显到不会被误当成“没反应”
    // （UI 走查 P3-11）。confirm 按钮的直接父元素就是会话行。
    expect(confirm.parentElement?.className).toContain('bg-red-50');
  });

  it('only clears all history after a second confirming click, not the first', async () => {
    const user = userEvent.setup();
    const onClearAll = vi.fn();
    renderDrawer(vi.fn(), onClearAll);

    await user.click(screen.getByRole('button', { name: 'Clear all conversation history' }));
    expect(onClearAll).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm clear all conversation history? Click again to delete everything.' }));
    expect(onClearAll).toHaveBeenCalledOnce();
  });

  it('hides the clear-all control when there is no history', () => {
    renderDrawer(vi.fn(), vi.fn(), []);
    expect(screen.queryByRole('button', { name: 'Clear all conversation history' })).not.toBeInTheDocument();
  });

  it('齿轮按钮直接打开设置，不再经过"更多"菜单', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(
      <LocaleProvider>
        <WorkbenchHeader
          historyOpen={false}
          onToggleHistory={vi.fn()}
          onNewChat={vi.fn()}
          onOpenSettings={onOpenSettings}
        />
      </LocaleProvider>,
    );

    expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  // 用户往上翻历史时，页面遮罩看不见、消息流底部的步骤条被滚走，此前 header 里
  // 没有任何东西能告诉他"还在跑"，停止按钮也只在最底下的输入区里。
  describe('运行状态行', () => {
    function renderHeader(props: Partial<React.ComponentProps<typeof WorkbenchHeader>> = {}) {
      return render(
        <LocaleProvider>
          <WorkbenchHeader
            historyOpen={false}
            onToggleHistory={vi.fn()}
            onNewChat={vi.fn()}
            onOpenSettings={vi.fn()}
            {...props}
          />
        </LocaleProvider>,
      );
    }

    // Chrome 侧边栏自带标题栏已经写着图标 + "Runi"，header 不再重复一遍。
    it('空闲时不显示品牌名，没有状态行也没有停止按钮', () => {
      renderHeader();
      expect(screen.queryByText('Runi')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Stop generating' })).not.toBeInTheDocument();
    });

    // 输入区不在滚动区里，它的停止按钮始终可见；header 再放一个只是重复。
    it('运行时状态行取代品牌名，不再有第二个停止按钮', () => {
      renderHeader({ runStatus: { label: 'Thinking…', detail: 'Thinking…' } });
      expect(screen.getByRole('status')).toHaveTextContent('Thinking…');
      expect(screen.queryByText('Runi')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Stop generating' })).not.toBeInTheDocument();
    });

    // 完整描述已经写在步骤列表里，header 只给进度；描述退到 title 和读屏播报。
    it('看得见的是进度，完整描述留给 title 和读屏', () => {
      renderHeader({ runStatus: { label: 'Working · step 3', detail: 'Clicking "#pay"' } });
      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('title', 'Clicking "#pay"');
      expect(within(status).getByText('Working · step 3')).toHaveAttribute('aria-hidden', 'true');
      expect(within(status).getByText('Clicking "#pay"')).toHaveClass('sr-only');
    });

    // 状态文案跟着工具调用走，一次调用至少两次变化；不节流的话快工具连成一串时会一路抖动。
    it('最小驻留时间内不换字，之后补上最新的一句', async () => {
      vi.useFakeTimers();
      try {
        const { rerender } = renderHeader({ runStatus: { label: '第一步', detail: '第一步' } });
        expect(screen.getByRole('status')).toHaveTextContent('第一步');

        rerender(
          <LocaleProvider>
            <WorkbenchHeader
              historyOpen={false}
              runStatus={{ label: '第二步', detail: '第二步' }}
              onToggleHistory={vi.fn()}
              onNewChat={vi.fn()}
              onOpenSettings={vi.fn()}
            />
          </LocaleProvider>,
        );
        expect(screen.getByRole('status')).toHaveTextContent('第一步');

        // 定时器回调里的 setState 发生在 React 之外，必须包进 act 才会被冲刷到 DOM。
        await act(async () => {
          await vi.advanceTimersByTimeAsync(STATUS_MIN_INTERVAL_MS);
        });
        expect(screen.getByRole('status')).toHaveTextContent('第二步');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps Tab and Shift+Tab focus inside the open drawer', async () => {
    const user = userEvent.setup();
    renderDrawerWithBackground();

    const search = screen.getByRole('searchbox');
    // "清空全部" 现在是抽屉里 DOM 顺序最靠前的可聚焦控件（在关闭按钮之前），焦点陷阱的边界
    // 因此从 close 挪到了它身上。
    const firstDrawerControl = screen.getByRole('button', { name: 'Clear all conversation history' });
    const lastDrawerControl = screen.getByRole('button', { name: 'Delete conversation Shopping comparison' });
    const background = screen.getByRole('button', { name: 'Background control' });

    await waitFor(() => expect(search).toHaveFocus());
    firstDrawerControl.focus();
    await user.tab({ shift: true });
    expect(lastDrawerControl).toHaveFocus();
    expect(background).not.toHaveFocus();

    await user.tab();
    expect(firstDrawerControl).toHaveFocus();
    expect(background).not.toHaveFocus();
  });

  it('shows an alert when opening the options page fails', async () => {
    const user = userEvent.setup();
    (globalThis as any).browser.storage.onChanged = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    (globalThis as any).browser.runtime.openOptionsPage = vi
      .fn()
      .mockRejectedValue(new Error('blocked'));
    window.matchMedia = vi.fn().mockReturnValue({ addEventListener: vi.fn(), removeEventListener: vi.fn(), matches: false });
    HTMLElement.prototype.scrollTo = vi.fn();
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Settings' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not open Settings. Please try again.');
    // 提示浮在输入区上方，不在 header 下面的顶栏里。
    expect(alert.compareDocumentPosition(screen.getByRole('main')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    await user.click(within(alert).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // 导出失败是一次性反馈：弹轻提示，不写进对话里的运行错误位。
  it('shows an export failure as a toast instead of a conversation error', async () => {
    const user = userEvent.setup();
    (globalThis as any).browser.storage.onChanged = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue({ addEventListener: vi.fn(), removeEventListener: vi.fn(), matches: false });
    HTMLElement.prototype.scrollTo = vi.fn();
    (chatStore as any).conversations = records;
    (chatStore.exportConversation as any).mockResolvedValueOnce('Export failed: disk full');
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Conversation history' }));
    await user.click(screen.getByRole('button', { name: 'Export conversation Google page summary' }));

    expect(chatStore.exportConversation).toHaveBeenCalledWith('google');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Export failed: disk full');
    expect(within(alert).getByRole('button', { name: 'Close' })).toBeVisible();
  });
});

describe('Toast', () => {
  function renderToast(kind: 'success' | 'error', onDismiss = vi.fn()) {
    render(
      <LocaleProvider>
        <Toast toast={{ id: 1, kind, text: 'Hello' }} onDismiss={onDismiss} />
      </LocaleProvider>,
    );
    return onDismiss;
  }

  it('成功提示过一会儿自动消失', () => {
    vi.useFakeTimers();
    try {
      const onDismiss = renderToast('success');
      expect(screen.getByRole('status')).toHaveTextContent('Hello');
      vi.advanceTimersByTime(TOAST_SUCCESS_MS - 1);
      expect(onDismiss).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onDismiss).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  // 错误一闪而过等于没说：留着直到用户关掉。
  it('错误提示不会自动消失，只能手动关掉', async () => {
    vi.useFakeTimers();
    let onDismiss: ReturnType<typeof vi.fn>;
    try {
      onDismiss = renderToast('error');
      expect(screen.getByRole('alert')).toHaveTextContent('Hello');
      vi.advanceTimersByTime(TOAST_SUCCESS_MS * 10);
      expect(onDismiss).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe('composer tab picker', () => {
  const docsTab = { id: 7, title: 'Docs', url: 'https://docs.example.com' };
  const blogTab = { id: 8, title: 'Blog', url: 'https://blog.example.com' };

  it('opens the tab picker when @ is typed and inserts the picked tab as a chip', async () => {
    const user = userEvent.setup();
    const onAddTabReference = vi.fn();
    render(
      <ComposerHarness
        onLoadReferencableTabs={async () => [docsTab]}
        onAddTabReference={onAddTabReference}
      />,
    );

    await user.type(screen.getByRole('textbox'), '对比 @');
    expect(await screen.findByText('Docs')).toBeInTheDocument();

    await user.click(screen.getByText('Docs'));
    expect(onAddTabReference).toHaveBeenCalledWith(docsTab);
  });

  it('filters candidates by the mention query', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness onLoadReferencableTabs={async () => [docsTab, blogTab]} />);
    await user.type(screen.getByRole('textbox'), '@blo');
    await waitFor(() => expect(screen.getByText('Blog')).toBeInTheDocument());
    expect(screen.queryByText('Docs')).not.toBeInTheDocument();
  });

  it('does not open the picker for an email address', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness onLoadReferencableTabs={async () => [docsTab]} />);
    await user.type(screen.getByRole('textbox'), 'me@example.com');
    expect(screen.queryByText('Docs')).not.toBeInTheDocument();
  });

  it('shows the panel tab as already included and not pickable', async () => {
    const user = userEvent.setup();
    render(<ComposerHarness onLoadReferencableTabs={async () => [docsTab]} />);
    await user.type(screen.getByRole('textbox'), '@');
    // composerProps.pageContext 默认是 available/Example article；输入框里的页面 chip 也画着
    // 同一个标题，所以查询范围必须限定在 @ 选择器里，不能对全文 findByText。
    const picker = await waitFor(() => {
      const element = document.getElementById('workbench-tab-picker');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    const row = within(picker).getByText(/Example article/);
    expect(row).toBeInTheDocument();
    expect(within(picker).getByText(en['workbench.currentPageIncluded'])).toBeInTheDocument();
    expect(row.closest('button')).toBeNull();
  });

  // 回归：候选列表摆在眼前时按 Enter 曾经直接落到 handleSend，把带着裸 "@doc" 的整条消息
  // 发了出去（ref: 2026-09-05 跨标签页上下文最终评审 Important）。
  it('picks the highlighted candidate on Enter instead of sending the raw @query', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => true);
    const onAddTabReference = vi.fn();
    render(
      <ComposerHarness
        onLoadReferencableTabs={async () => [docsTab, blogTab]}
        onAddTabReference={onAddTabReference}
        onSend={onSend}
      />,
    );

    await user.type(screen.getByRole('textbox'), '对比 @doc');
    expect(await screen.findByText('Docs')).toBeInTheDocument();

    await user.keyboard('{Enter}');

    expect(onSend).not.toHaveBeenCalled();
    expect(onAddTabReference).toHaveBeenCalledWith(docsTab);
    // "@doc" 被替换成 chip 后必须从输入框里消失，否则下一次 Enter 又会把它发出去。
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('对比 ');
  });

  it('moves the highlight with ArrowDown before Enter picks', async () => {
    const user = userEvent.setup();
    const onAddTabReference = vi.fn();
    render(
      <ComposerHarness
        onLoadReferencableTabs={async () => [docsTab, blogTab]}
        onAddTabReference={onAddTabReference}
      />,
    );

    await user.type(screen.getByRole('textbox'), '@');
    expect(await screen.findByText('Docs')).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');

    expect(onAddTabReference).toHaveBeenCalledWith(blogTab);
  });

  it('still sends normally once no candidate is visible', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => true);
    render(
      <ComposerHarness onLoadReferencableTabs={async () => [docsTab]} onSend={onSend} />,
    );

    await user.type(screen.getByRole('textbox'), 'hello');
    await user.keyboard('{Enter}');

    expect(onSend).toHaveBeenCalledWith('hello');
  });

  it('renders reference chips and removes one on click', async () => {
    const user = userEvent.setup();
    const onRemoveTabReference = vi.fn();
    render(
      <ComposerHarness
        tabReferences={[{ ...docsTab, snapshotSent: false }]}
        onRemoveTabReference={onRemoveTabReference}
      />,
    );
    const removeLabel = interpolate(en['workbench.removeTabReference'], { title: 'Docs' });
    await user.click(screen.getByRole('button', { name: removeLabel }));
    expect(onRemoveTabReference).toHaveBeenCalledWith(7);
  });
});

describe('save as task', () => {
  const recordedConversation = [
    { id: 'u1', role: 'user', content: 'File an expense report', createdAt: 1 },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Submitted.',
      createdAt: 2,
      trajectory: [
        { tool: 'browser_fill_form', values: [{ target: '「Amount」', value: '280' }] },
        { tool: 'browser_click', target: '「Next」' },
      ],
    },
  ];

  function renderApp() {
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );
  }

  const provider = { id: 'p1', name: 'P', baseURL: 'https://llm.test/v1', apiKey: 'k', model: 'm1', models: ['m1', 'm2'] };
  const playbookReply = { name: 'Expense report', applicability: 'Any expense form', steps: ['Fill in the amount', 'Click next'] };

  function withModel() {
    Object.assign(chatStore, { providers: [provider], selectedProviderId: 'p1', selectedModel: 'm2' });
  }

  function replyWith(content: string) {
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }

  afterEach(() => {
    Object.assign(chatStore, { providers: [], selectedProviderId: null, selectedModel: '' });
    vi.unstubAllGlobals();
  });

  it('offers saving only on replies that changed the page', () => {
    (chatStore as any).messages = [
      ...recordedConversation,
      { id: 'u2', role: 'user', content: 'thanks', createdAt: 3 },
    ];
    renderApp();
    expect(screen.getByRole('button', { name: 'Save as task' })).toBeInTheDocument();

    cleanup();
    (chatStore as any).messages = [
      { id: 'u1', role: 'user', content: 'hi', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'hello', createdAt: 2 },
    ];
    renderApp();
    expect(screen.queryByRole('button', { name: 'Save as task' })).toBeNull();
  });

  it('hides the button while a run is in flight', () => {
    (chatStore as any).messages = recordedConversation;
    (chatStore as any).busy = true;
    renderApp();
    expect(screen.queryByRole('button', { name: 'Save as task' })).toBeNull();
  });

  it('prefills the drawer, lets the user edit and delete steps, and saves a recorded shortcut', async () => {
    const user = userEvent.setup();
    const set = vi.spyOn((globalThis as any).browser.storage.local, 'set');
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('File an expense report');
    expect(within(dialog).getByLabelText('Goal')).toHaveValue('File an expense report');
    expect(within(dialog).getByText('Set 「Amount」 to "280"')).toBeInTheDocument();

    const amount = within(dialog).getByLabelText('Value for 「Amount」');
    await user.clear(amount);
    await user.type(amount, '300');
    await user.click(within(dialog).getByRole('button', { name: 'Delete step 2' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(chatStore.refreshShortcuts).toHaveBeenCalled());
    // vi.spyOn 拿到的是 storage.local.set<T> 的泛型签名，TS 推不出参数的具体形状（退化成 {}），
    // 这里转 any 只是绕开类型推断，断言的内容和 brief 里给的一致。
    const saved = (set.mock.calls.at(-1)?.[0] as any)?.['runi:shortcuts'] as any[];
    expect(saved.at(-1)).toMatchObject({
      origin: 'recorded',
      scope: 'page',
      name: 'File an expense report',
      trajectory: [{ tool: 'browser_fill_form', values: [{ target: '「Amount」', value: '300' }] }],
    });
    expect(screen.queryByRole('dialog', { name: 'Save as task' })).toBeNull();
    // 不用 getByRole('status')：header 的运行状态行也是 status，按文字找才不会有歧义。
    expect(screen.getByText('Saved "File an expense report". Type / to run it.')).toBeInTheDocument();
  });

  it('disables saving when the name is empty or every step was deleted', async () => {
    const user = userEvent.setup();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    await user.clear(within(dialog).getByLabelText('Name'));
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Name'), 'x');
    await user.click(within(dialog).getByRole('button', { name: 'Delete step 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete step 1' }));
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('warns when the saved range reported the task as not completed', async () => {
    const user = userEvent.setup();
    (chatStore as any).messages = recordedConversation.map((message) =>
      message.id === 'a1' ? { ...message, taskOutcome: { outcome: 'failure', reason: 'x' } } : message,
    );
    renderApp();
    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    expect(screen.getByText('This run reported the task as not completed. Save it anyway?')).toBeInTheDocument();
  });

  it('summarizes a reusable method with the selected model and saves it with the task', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(replyWith(JSON.stringify(playbookReply)));
    vi.stubGlobal('fetch', fetchMock);
    const set = vi.spyOn((globalThis as any).browser.storage.local, 'set');
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(await within(dialog).findByLabelText('Works on')).toHaveValue('Any expense form');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Expense report');
    expect(within(dialog).getByLabelText('Method step 1')).toHaveValue('Fill in the amount');
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string).model).toBe('m2');

    await user.type(within(dialog).getByLabelText('Method step 2'), ' button');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(chatStore.refreshShortcuts).toHaveBeenCalled());
    const saved = (set.mock.calls.at(-1)?.[0] as any)?.['runi:shortcuts'] as any[];
    expect(saved.at(-1)).toMatchObject({
      origin: 'recorded',
      name: 'Expense report',
      playbook: { applicability: 'Any expense form', steps: ['Fill in the amount', 'Click next button'] },
    });
    expect(saved.at(-1).trajectory).toHaveLength(2);
  });

  it('falls back to the recorded steps when summarizing fails, and still saves', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));
    const set = vi.spyOn((globalThis as any).browser.storage.local, 'set');
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(await within(dialog).findByText(/Could not summarize a reusable method/)).toBeInTheDocument();
    expect(within(dialog).getByText('Set 「Amount」 to "280"')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(chatStore.refreshShortcuts).toHaveBeenCalled());
    const saved = (set.mock.calls.at(-1)?.[0] as any)?.['runi:shortcuts'] as any[];
    expect(saved.at(-1).playbook).toBeUndefined();
  });

  it('says so when no model is configured, without sending a request', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    expect(screen.getByText(/no model is configured/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an unreadable reply and can summarize again', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(replyWith('sorry, I cannot'))
      .mockResolvedValueOnce(replyWith(JSON.stringify(playbookReply)));
    vi.stubGlobal('fetch', fetchMock);
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(await within(dialog).findByText(/the model reply could not be read/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Summarize again' }));
    expect(await within(dialog).findByLabelText('Works on')).toHaveValue('Any expense form');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports a truncated reply distinctly from an unparsable one', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"name": "Exp' }, finish_reason: 'length' }] }), {
          status: 200,
        }),
      ),
    );
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(await within(dialog).findByText(/was cut off before it finished/)).toBeInTheDocument();
  });

  it('keeps a name the user typed while the summary was loading', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { resolve = r; })));
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    expect(within(dialog).getByText('Summarizing a reusable method…')).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'My name');
    await act(async () => resolve(replyWith(JSON.stringify(playbookReply))));

    expect(await within(dialog).findByLabelText('Works on')).toHaveValue('Any expense form');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('My name');
  });

  it('aborts the request when the drawer closes', async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    }));
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(signal?.aborted).toBe(true);
  });

  it('saves without a playbook when every method step was deleted', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(replyWith(JSON.stringify(playbookReply))));
    const set = vi.spyOn((globalThis as any).browser.storage.local, 'set');
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    await within(dialog).findByLabelText('Works on');
    await user.click(within(dialog).getByRole('button', { name: 'Delete method step 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete method step 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(chatStore.refreshShortcuts).toHaveBeenCalled());
    const saved = (set.mock.calls.at(-1)?.[0] as any)?.['runi:shortcuts'] as any[];
    expect(saved.at(-1).playbook).toBeUndefined();
  });

  it('keeps saving disabled when every recorded step was deleted, even once a playbook is ready', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { resolve = r; })));
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete step 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete step 1' }));
    await act(async () => resolve(replyWith(JSON.stringify(playbookReply))));
    expect(await within(dialog).findByLabelText('Works on')).toHaveValue('Any expense form');

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('disables saving and shows a hint when the method has steps but a blank applicability', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(replyWith(JSON.stringify(playbookReply))));
    withModel();
    (chatStore as any).messages = recordedConversation;
    renderApp();

    await user.click(screen.getByRole('button', { name: 'Save as task' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as task' });
    const applicability = await within(dialog).findByLabelText('Works on');
    await user.clear(applicability);

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dialog).getByText('Works on and at least one method step must be filled in.')).toBeInTheDocument();
  });
});

describe('会话导出入口', () => {
  it('历史抽屉的导出按钮带着会话 id 回调', async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    renderDrawer(vi.fn(), vi.fn(), records, onExport);
    await user.click(screen.getByRole('button', { name: 'Export conversation Shopping comparison' }));
    expect(onExport).toHaveBeenCalledWith('shopping');
  });

  it('没传 onExport 时历史抽屉不渲染导出按钮', () => {
    renderDrawer();
    expect(screen.queryByRole('button', { name: /Export conversation/ })).not.toBeInTheDocument();
  });

  it('顶栏不提供导出入口，导出只在历史抽屉里', () => {
    render(
      <LocaleProvider>
        <WorkbenchHeader historyOpen={false} onToggleHistory={vi.fn()} onNewChat={vi.fn()} onOpenSettings={vi.fn()} />
      </LocaleProvider>,
    );
    expect(screen.queryByRole('button', { name: /Export/ })).not.toBeInTheDocument();
  });
});

describe('ActivityStepList enable-user-scripts hint', () => {
  it('renders a button that opens the extension details page', () => {
    const create = vi.fn().mockResolvedValue({});
    (globalThis as any).browser.tabs = { create };
    (globalThis as any).browser.runtime.id = 'abc123';
    render(
      <LocaleProvider>
        <ActivityStepList
          steps={[{ id: 's', description: 'Script failed', status: 'failed', signature: 'sig', hint: 'enable_user_scripts' }]}
        />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open extension settings' }));
    expect(create).toHaveBeenCalledWith({ url: 'chrome://extensions/?id=abc123' });
  });

  it('renders nothing extra without a hint', () => {
    render(
      <LocaleProvider>
        <ActivityStepList steps={[{ id: 's', description: 'x', status: 'failed', signature: 'sig' }]} />
      </LocaleProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Open extension settings' })).toBeNull();
  });
});
