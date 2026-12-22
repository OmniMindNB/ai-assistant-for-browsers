import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeOnce, MIN_RESPONSES_OUTPUT_TOKENS } from './one-shot-completion';

afterEach(() => {
  vi.unstubAllGlobals();
});

const openai = { baseURL: 'https://llm.test/v1', apiKey: 'sk-test', model: 'm1', api: 'openai-completions' as const };
const anthropic = { baseURL: 'https://api.anthropic.com', apiKey: 'sk-ant', model: 'claude-x', api: 'anthropic-messages' as const };
const responses = { baseURL: 'https://api.openai.com/v1', apiKey: 'sk-oa', model: 'gpt-6-astra', api: 'openai-responses' as const };

describe('completeOnce', () => {
  // 与 pi-ai 的 openai-completions 一致：默认 supportsUsageInStreaming 为真，
  // stream 与 stream_options 成对发送，SSE 正文收齐后一次返回。推理增量不进
  // 正文，include_usage 的末尾 chunk（choices 为空）跳过。
  it('sends stream and stream_options together and joins the streamed reply text', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"想"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"content":"hel"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"total_tokens":3}}',
      'data: [DONE]',
      '',
    ].join('\n');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await completeOnce(openai, { system: 'sys', user: 'hi', maxTokens: 50 });

    expect(result).toEqual({ ok: true, text: 'hello', truncated: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://llm.test/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'm1',
      max_tokens: 50,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
    });
  });

  it('reports truncated: true when the streamed reply ends with finish_reason "length"', async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\ndata: [DONE]\n';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(sse, { status: 200 })));
    const result = await completeOnce(openai, { user: 'hi', maxTokens: 50 });
    expect(result).toEqual({ ok: true, text: 'partial', truncated: true });
  });

  it('omits the system message when none is given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await completeOnce(openai, { user: 'ping', maxTokens: 1 });
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.messages).toEqual([{ role: 'user', content: 'ping' }]);
  });

  it('sends an Anthropic Messages request with a top-level system and joins every text block', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'a' }, { type: 'tool_use', id: 'x' }, { type: 'text', text: 'b' }] }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await completeOnce(anthropic, { system: 'sys', user: 'hi', maxTokens: 50 });

    expect(result).toEqual({ ok: true, text: 'ab', truncated: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'claude-x',
      max_tokens: 50,
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
    });
  });

  it('sends a non-streaming Responses request (instructions, store:false) and reads output_text from message items', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: null,
          incomplete_details: null,
          output: [
            { type: 'reasoning', id: 'rs_1', summary: [] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'a' }, { type: 'output_text', text: 'b' }] },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await completeOnce(responses, { system: 'sys', user: 'hi', maxTokens: 50 });

    expect(result).toEqual({ ok: true, text: 'ab', truncated: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-oa');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'gpt-6-astra',
      max_output_tokens: 50,
      instructions: 'sys',
      input: [{ role: 'user', content: 'hi' }],
      store: false,
    });
  });

  it('raises max_output_tokens to the Responses minimum for the 1-token connection probe', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await completeOnce(responses, { user: 'ping', maxTokens: 1 });
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.max_output_tokens).toBe(MIN_RESPONSES_OUTPUT_TOKENS);
  });

  it('reports truncated: true for a Responses reply incomplete on max_output_tokens', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }), {
          status: 200,
        }),
      ),
    );
    expect(await completeOnce(responses, { user: 'hi', maxTokens: 50 })).toEqual({ ok: true, text: '', truncated: true });
  });

  it('returns an empty text for a 200 response without a recognisable reply', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    expect(await completeOnce(openai, { user: 'ping', maxTokens: 1 })).toEqual({ ok: true, text: '', truncated: false });
  });

  it('reports truncated: true for an OpenAI-compatible reply with finish_reason "length"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"name": "Exp' }, finish_reason: 'length' }] }),
          { status: 200 },
        ),
      ),
    );
    const result = await completeOnce(openai, { user: 'hi', maxTokens: 50 });
    expect(result).toEqual({ ok: true, text: '{"name": "Exp', truncated: true });
  });

  it('reports truncated: true for an Anthropic reply with stop_reason "max_tokens"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ content: [{ type: 'text', text: '{"name": "Exp' }], stop_reason: 'max_tokens' }),
          { status: 200 },
        ),
      ),
    );
    const result = await completeOnce(anthropic, { user: 'hi', maxTokens: 50 });
    expect(result).toEqual({ ok: true, text: '{"name": "Exp', truncated: true });
  });

  it('formats a non-2xx response with the status, URL and model', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"bad key"}', { status: 401 })));
    const result = await completeOnce(openai, { user: 'hi', maxTokens: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('401');
      expect(result.error).toContain('https://llm.test/v1/chat/completions');
      expect(result.error).toContain('m1');
    }
  });

  it('treats a 200 response whose body is an error as a failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":{"message":"quota exceeded"}}', { status: 200 })));
    const result = await completeOnce(openai, { user: 'hi', maxTokens: 10 });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain('quota exceeded');
  });

  it('passes the abort signal to fetch and reports an aborted request as a failure', async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const pending = completeOnce(openai, { user: 'hi', maxTokens: 10, signal: controller.signal });
    controller.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].signal).toBe(controller.signal);
  });
});
