import { afterEach, describe, expect, it, vi } from "vitest";

import {
  callAssistantProviderWithTools,
  consumeAssistantProviderStream,
  consumeAssistantProviderToolStream,
  isOpenCodeGatewayProvider,
  parseAssistantProviderFallbackToolCalls,
  buildAssistantProviderJsonFallbackInstruction,
  testAssistantProviderConnection,
  type ProviderToolSchema,
} from "@/lib/assistant-provider-client";

describe("assistant provider streaming", () => {
  it("streams public answer text and ignores private reasoning fields", async () => {
    const encoder = new TextEncoder();
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"hidden reasoning"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"项目"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"正常"}}]}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
    const onDelta = vi.fn();

    const result = await consumeAssistantProviderStream(response, onDelta);

    expect(result).toBe("项目正常");
    expect(onDelta.mock.calls.flat()).toEqual(["项目", "正常"]);
    expect(onDelta.mock.calls.flat().join("")).not.toContain("hidden reasoning");
  });
});

const encoder = new TextEncoder();

const sseResponse = (chunks: string[], contentType = "text/event-stream") => new Response(new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
    controller.close();
  },
}), { headers: { "Content-Type": contentType } });

const jsonResponse = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { "Content-Type": "application/json" },
});

const testProvider = {
  id: "llm-1",
  providerKind: "LLM" as const,
  providerType: "OPENAI_COMPATIBLE" as const,
  name: "测试模型",
  baseUrl: "http://model.local/v1",
  model: "test-model",
  apiKey: "sk-test",
};

const readTool: ProviderToolSchema = {
  type: "function",
  function: {
    name: "read.gantt.tasks",
    description: "查询项目甘特任务",
    parameters: { type: "object", properties: { keyword: { type: "string" } } },
  },
};

describe("assistant provider native tool calling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("aggregates fragmented tool_calls by index while streaming content deltas", async () => {
    const response = sseResponse([
      'data: {"choices":[{"delta":{"content":"我先查一下"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"read.risks.query","arguments":"{\\"lev"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"read.","arguments":"{\\"limit\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"gantt.tasks","arguments":"10}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"el\\":\\"高\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const onDelta = vi.fn();

    const result = await consumeAssistantProviderToolStream(response, onDelta);

    expect(onDelta.mock.calls.flat()).toEqual(["我先查一下"]);
    expect(result.content).toBe("我先查一下");
    expect(result.finishReason).toBe("tool_calls");
    expect(result.toolCalls).toEqual([
      { id: "call_a", name: "read.gantt.tasks", argumentsJson: '{"limit":10}' },
      { id: "call_b", name: "read.risks.query", argumentsJson: '{"level":"高"}' },
    ]);
  });

  it("preserves nested braces and repeated single-character tokens in streamed tool arguments", async () => {
    const response = sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_nested","type":"function","function":{"name":"risk.create.batch","arguments":"{\\"items\\":["}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"title\\":\\"联调延迟\\",\\"score\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":",\\"note\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\""}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\""}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}]}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]);

    const result = await consumeAssistantProviderToolStream(response);

    expect(result.toolCalls).toHaveLength(1);
    expect(JSON.parse(result.toolCalls[0].argumentsJson)).toEqual({
      items: [{ title: "联调延迟", score: 11, note: "" }],
    });
  });

  it("supports cumulative argument fragments and non-streaming message.tool_calls", async () => {
    const cumulative = sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read.gantt.tasks","arguments":"{\\"keyword\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"keyword\\":\\"联调\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const streamed = await consumeAssistantProviderToolStream(cumulative);
    expect(streamed.toolCalls).toEqual([{ id: "call_1", name: "read.gantt.tasks", argumentsJson: '{"keyword":"联调"}' }]);

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      choices: [{
        message: {
          content: "已准备好参数",
          tool_calls: [{ id: "call_full", type: "function", function: { name: "read.risks.query", arguments: '{"level":"高"}' } }],
        },
        finish_reason: "tool_calls",
      }],
    })));
    const result = await callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "user", content: "查一下高风险" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
    });
    expect(result).toEqual({
      content: "已准备好参数",
      toolCalls: [{ id: "call_full", name: "read.risks.query", argumentsJson: '{"level":"高"}' }],
      finishReason: "tool_calls",
    });
    const [, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { stream?: boolean; tools?: unknown[]; message?: unknown; messages?: unknown };
    expect(body.stream).toBe(false);
    expect(body.tools).toEqual([readTool]);
  });

  it("streams native tool calls through callAssistantProviderWithTools and sends OpenAI tools", async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      'data: {"choices":[{"delta":{"content":"正在查询"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read.gantt.tasks","arguments":"{\\"keyword\\":\\"联调\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    vi.stubGlobal("fetch", fetchMock);
    const onDelta = vi.fn();

    const result = await callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "system", content: "你是佳佳" }, { role: "user", content: "查延期任务" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
      onDelta,
    });

    expect(onDelta.mock.calls.flat()).toEqual(["正在查询"]);
    expect(result.content).toBe("正在查询");
    expect(result.toolCalls).toEqual([{ id: "call_1", name: "read.gantt.tasks", argumentsJson: '{"keyword":"联调"}' }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://model.local/v1/chat/completions");
    const body = JSON.parse(String(init.body)) as { stream?: boolean; tools?: unknown[]; messages: Array<{ role: string; content: string }> };
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual([readTool]);
    expect(body.messages[0]).toEqual({ role: "system", content: "你是佳佳" });
  });
});

describe("assistant provider JSON fallback tool protocol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses <tool_call> blocks into normalized ProviderToolCall[] and strips tags from content", () => {
    const text = [
      "先说明一下。",
      '<tool_call>{"name":"read.gantt.tasks","arguments":{"keyword":"联调"}}</tool_call>',
      "再补充：",
      '<tool_call>[{"name":"risk.create","arguments":{"riskName":"接口联调延期"}},{"name":"read.risks.query","arguments":{}}]</tool_call>',
      "无法解析的区块保留：<tool_call>{not json}</tool_call>",
    ].join("\n");

    const parsed = parseAssistantProviderFallbackToolCalls(text);

    expect(parsed.toolCalls.map((call) => call.name)).toEqual(["read.gantt.tasks", "risk.create", "read.risks.query"]);
    expect(parsed.toolCalls[0].argumentsJson).toBe('{"keyword":"联调"}');
    expect(parsed.toolCalls[1].argumentsJson).toBe('{"riskName":"接口联调延期"}');
    expect(parsed.toolCalls[2].argumentsJson).toBe("{}");
    expect(new Set(parsed.toolCalls.map((call) => call.id)).size).toBe(3);
    expect(parsed.content).not.toContain('"read.gantt.tasks"');
    expect(parsed.content).not.toContain('"risk.create"');
    expect(parsed.content).toContain("先说明一下。");
    expect(parsed.content).toContain("无法解析的区块保留");
  });

  it("parses tool_calls from fenced JSON inside <tool_call> and accepts args alias", () => {
    const parsed = parseAssistantProviderFallbackToolCalls(
      '<tool_call>```json\n{"name":"read.matters.query","args":{"onlyOpen":true}}\n```</tool_call>',
    );
    expect(parsed.toolCalls).toEqual([
      { id: "json_fallback_call_1", name: "read.matters.query", argumentsJson: '{"onlyOpen":true}' },
    ]);
    expect(parsed.content).toBe("");
  });

  it("downgrades to JSON_FALLBACK when tools request returns HTTP 400 and normalizes the text protocol", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { tools?: unknown[]; messages: Array<{ role: string; content: string }> };
      if (body.tools) return new Response("tools are not supported", { status: 400 });
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"需要登记风险。"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"<tool_call>{\\"name\\":\\"risk.create\\",\\"arguments\\":{\\"riskName\\":\\"接口联调延期\\"}}</tool_call>"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onDelta = vi.fn();
    const onFallback = vi.fn();

    const result = await callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "system", content: "你是佳佳" }, { role: "user", content: "登记风险" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
      onDelta,
      onFallback,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { tools?: unknown[] };
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body)) as {
      tools?: unknown[];
      messages: Array<{ role: string; content: string }>;
    };
    expect(firstBody.tools).toEqual([readTool]);
    expect(secondBody.tools).toBeUndefined();
    expect(secondBody.messages[0].role).toBe("system");
    expect(secondBody.messages[0].content).toContain("工具调用格式约束");
    expect(secondBody.messages[0].content).toContain("read.gantt.tasks");

    expect(onFallback).toHaveBeenCalledWith("JSON_FALLBACK");
    expect(onDelta.mock.calls.flat()).toEqual(["需要登记风险。"]);
    expect(result).toEqual({
      content: "需要登记风险。",
      toolCalls: [{ id: "json_fallback_call_1", name: "risk.create", argumentsJson: '{"riskName":"接口联调延期"}' }],
      finishReason: "tool_calls",
    });
  });

  it("honors explicit JSON_FALLBACK protocol from provider/params and skips tools in request body", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{
        message: {
          content: '好的。<tool_call>{"name":"read.gantt.tasks","arguments":{"keyword":"延期"}}</tool_call>',
        },
        finish_reason: "stop",
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onDelta = vi.fn();

    const result = await callAssistantProviderWithTools({
      provider: { ...testProvider, toolProtocol: "JSON_FALLBACK" },
      messages: [{ role: "user", content: "查延期任务" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
      onDelta,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as {
      tools?: unknown[];
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.tools).toBeUndefined();
    expect(body.messages[0]).toEqual({
      role: "system",
      content: expect.stringContaining(buildAssistantProviderJsonFallbackInstruction([readTool])),
    });
    expect(onDelta.mock.calls.flat()).toEqual(["好的。"]);
    expect(result).toEqual({
      content: "好的。",
      toolCalls: [{ id: "json_fallback_call_1", name: "read.gantt.tasks", argumentsJson: '{"keyword":"延期"}' }],
      finishReason: "tool_calls",
    });
  });

  it("parses an SSE tool-call response even when onDelta is not provided", async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sse","type":"function","function":{"name":"read.gantt.tasks","arguments":"{\\"keyword\\":\\"延期\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "user", content: "查延期任务" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
    });

    expect(result).toEqual({
      content: "",
      toolCalls: [{ id: "call_sse", name: "read.gantt.tasks", argumentsJson: '{"keyword":"延期"}' }],
      finishReason: "tool_calls",
    });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { stream?: boolean };
    expect(body.stream).toBe(false);
  });

  it("downgrades to JSON_FALLBACK on HTTP 422 as well", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { tools?: unknown[] };
      if (body.tools) return new Response("unprocessable", { status: 422 });
      return jsonResponse({
        choices: [{
          message: { content: '<tool_call>{"name":"read.gantt.tasks","arguments":{"keyword":"延期"}}</tool_call>' },
          finish_reason: "stop",
        }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onDelta = vi.fn();

    const result = await callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "user", content: "查延期任务" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
      onDelta,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onDelta).not.toHaveBeenCalled();
    expect(result).toEqual({
      content: "",
      toolCalls: [{ id: "json_fallback_call_1", name: "read.gantt.tasks", argumentsJson: '{"keyword":"延期"}' }],
      finishReason: "tool_calls",
    });
  });

  it("does not fall back on non-400/422 errors", async () => {
    const fetchMock = vi.fn(async () => new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "user", content: "你好" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
    })).rejects.toThrow("模型调用失败（HTTP 500）");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("propagates caller AbortSignal as AbortError", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.signal?.aborted) {
        throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
      }
      return jsonResponse({ choices: [{ message: { content: "ok" } }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(callAssistantProviderWithTools({
      provider: testProvider,
      messages: [{ role: "user", content: "你好" }],
      tools: [readTool],
      temperature: 0.2,
      maxTokens: 512,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("OpenCode gateway session header", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const openCodeProvider = {
    ...testProvider,
    id: "opencode-go",
    name: "opencode",
    baseUrl: "https://opencode.ai/zen/go/v1",
    model: "deepseek-v4.1-flash",
  };

  it("recognizes only opencode.ai gateways", () => {
    expect(isOpenCodeGatewayProvider({ baseUrl: "https://opencode.ai/zen/go/v1" })).toBe(true);
    expect(isOpenCodeGatewayProvider({ baseUrl: "https://api.opencode.ai/v1" })).toBe(true);
    expect(isOpenCodeGatewayProvider({ baseUrl: "https://api.deepseek.com/v1" })).toBe(false);
    expect(isOpenCodeGatewayProvider({ baseUrl: "not-a-url" })).toBe(false);
  });

  it("sends a stable x-opencode-session header when testing an OpenCode provider", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: "OK" } }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await testAssistantProviderConnection(openCodeProvider);
    const second = await testAssistantProviderConnection(openCodeProvider);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const firstHeaders = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    const secondHeaders = (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(firstHeaders["x-opencode-session"]).toMatch(/^ceastar-pms-/);
    expect(secondHeaders["x-opencode-session"]).toBe(firstHeaders["x-opencode-session"]);
    expect(firstHeaders["User-Agent"]).toBe("CeastarPMS-Assistant/1.0");
    expect(firstHeaders.Authorization).toBe("Bearer sk-test");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("https://opencode.ai/zen/go/v1/chat/completions");
  });

  it("does not leak the OpenCode session header to other OpenAI-compatible providers", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: "OK" } }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await testAssistantProviderConnection(testProvider);

    expect(result.ok).toBe(true);
    const requestHeaders = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(requestHeaders["x-opencode-session"]).toBeUndefined();
    expect(requestHeaders["User-Agent"]).toBeUndefined();
    expect(requestHeaders.Authorization).toBe("Bearer sk-test");
  });
});
