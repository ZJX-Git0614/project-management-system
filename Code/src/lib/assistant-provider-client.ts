import type { AssistantRuntimeProvider } from "@/lib/assistant-settings";

const normalizedBaseUrl = (provider: AssistantRuntimeProvider) => {
  const base = provider.baseUrl.replace(/\/$/, "");
  return provider.providerType === "OLLAMA" && !base.endsWith("/v1") ? `${base}/v1` : base;
};

const OPENCODE_SESSION_HEADER = "x-opencode-session";
const opencodeSessionIds = new Map<string, string>();

/**
 * OpenCode Go / Zen 网关（opencode.ai）要求请求携带 `x-opencode-session` 用于会话粘性路由，
 * 缺失时会返回 HTTP 400 `MissingSessionID`。同一条会话链路上保持稳定的 session 值，
 * 其余 OpenAI 兼容 / Ollama 服务不受影响。
 */
export const isOpenCodeGatewayProvider = (provider: Pick<AssistantRuntimeProvider, "baseUrl">) => {
  try {
    const hostname = new URL(provider.baseUrl).hostname;
    return hostname === "opencode.ai" || hostname.endsWith(".opencode.ai");
  } catch {
    return false;
  }
};

const opencodeSessionIdFor = (provider: AssistantRuntimeProvider) => {
  const key = `${provider.id}|${provider.baseUrl}|${provider.model}`;
  const existing = opencodeSessionIds.get(key);
  if (existing) return existing;
  const random = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const sessionId = `ceastar-pms-${random}`;
  opencodeSessionIds.set(key, sessionId);
  return sessionId;
};

const headers = (provider: AssistantRuntimeProvider) => ({
  "Content-Type": "application/json",
  ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  ...(isOpenCodeGatewayProvider(provider)
    ? {
        [OPENCODE_SESSION_HEADER]: opencodeSessionIdFor(provider),
        "User-Agent": "CeastarPMS-Assistant/1.0",
      }
    : {}),
});

const withTimeout = async <T>(timeoutMs: number, callback: (signal: AbortSignal) => Promise<T>) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await callback(controller.signal);
  } finally {
    clearTimeout(timer);
  }
};

export const listAssistantProviderModels = async (provider: AssistantRuntimeProvider) => {
  try {
    return await withTimeout(12_000, async (signal) => {
      const response = await fetch(`${normalizedBaseUrl(provider)}/models`, {
        headers: headers(provider),
        signal,
      });
      if (!response.ok) return { ok: false, message: `获取模型列表失败（HTTP ${response.status}）`, models: [] as string[] };
      const payload = await response.json().catch(() => ({})) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ name?: string; model?: string }>;
      };
      const models = [
        ...(payload.data ?? []).map((item) => item.id || item.name || ""),
        ...(payload.models ?? []).map((item) => item.name || item.model || ""),
      ].map((item) => item.trim()).filter(Boolean);
      return { ok: true, message: "模型列表获取成功", models: Array.from(new Set(models)).sort() };
    });
  } catch {
    return { ok: false, message: "无法获取模型列表，请检查地址、密钥和网络", models: [] as string[] };
  }
};

export const testAssistantProviderConnection = async (provider: AssistantRuntimeProvider) => {
  try {
    return await withTimeout(15_000, async (signal) => {
      const llm = provider.providerKind === "LLM";
      const response = await fetch(`${normalizedBaseUrl(provider)}${llm ? "/chat/completions" : "/embeddings"}`, {
        method: "POST",
        headers: headers(provider),
        signal,
        body: JSON.stringify(llm
          ? { model: provider.model, temperature: 0, max_tokens: 8, messages: [{ role: "user", content: "只回复 OK" }] }
          : { model: provider.model, input: ["PMS connection test"] }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        return { ok: false, message: `连接失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 160)}` : ""}` };
      }
      return { ok: true, message: `${provider.name} 连接正常` };
    });
  } catch {
    return { ok: false, message: "连接超时或无法访问，请检查接口地址和网络" };
  }
};

const extractModelText = (payload: unknown) => {
  if (!payload || typeof payload !== "object") return "";
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content.map((item) => item && typeof item === "object" && "text" in item ? String(item.text || "") : "").join("\n").trim();
};

export const callAssistantProviderModel = async (params: {
  provider: AssistantRuntimeProvider;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  temperature: number;
  maxTokens: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onDelta?: (delta: string) => void;
}) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1_000, params.timeoutMs ?? 60_000));
  const abortFromCaller = () => controller.abort();
  if (params.signal?.aborted) controller.abort();
  else params.signal?.addEventListener("abort", abortFromCaller, { once: true });
  try {
    const response = await fetch(`${normalizedBaseUrl(params.provider)}/chat/completions`, {
      method: "POST",
      headers: headers(params.provider),
      signal: controller.signal,
      body: JSON.stringify({
        model: params.provider.model,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        messages: params.messages,
        stream: Boolean(params.onDelta),
      }),
    });
    if (!response.ok) throw new Error(`模型调用失败（HTTP ${response.status}）`);
    return params.onDelta
      ? consumeAssistantProviderStream(response, params.onDelta)
      : extractModelText(await response.json());
  } finally {
    clearTimeout(timeout);
    params.signal?.removeEventListener("abort", abortFromCaller);
  }
};

export const consumeAssistantProviderStream = async (
  response: Response,
  onDelta: (delta: string) => void,
) => {
  if (!response.body) throw new Error("模型未返回可读取的流");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  const consumeLine = (line: string) => {
    const normalized = line.trim();
    if (!normalized || normalized.startsWith(":")) return false;
    const data = normalized.startsWith("data:") ? normalized.slice(5).trim() : normalized;
    if (data === "[DONE]") return true;
    try {
      const parsed = JSON.parse(data) as {
        choices?: Array<{ delta?: { content?: unknown } }>;
      };
      const delta = parsed.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) {
        content += delta;
        onDelta(delta);
      }
    } catch {
      // Ignore keepalive and provider-specific event records.
    }
    return false;
  };

  let done = false;
  while (!done) {
    const chunk = await reader.read();
    buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (consumeLine(line)) {
        done = true;
        break;
      }
    }
    if (chunk.done) {
      if (buffer) consumeLine(buffer);
      break;
    }
  }
  return content.trim();
};

// ---------------------------------------------------------------------------
// P2.2: 原生 OpenAI `tools` / `tool_calls` 流式聚合与 JSON_FALLBACK 降级适配
// ---------------------------------------------------------------------------

export type AssistantProviderToolProtocol = "NATIVE" | "JSON_FALLBACK";

export interface ProviderToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ProviderToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface ProviderChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface ProviderTurnResult {
  content: string;
  toolCalls: ProviderToolCall[];
  finishReason: string | null;
}

export type AssistantProviderWithToolProtocol = AssistantRuntimeProvider & {
  toolProtocol?: AssistantProviderToolProtocol | string | null;
};

export type CallAssistantProviderWithToolsParams = {
  provider: AssistantProviderWithToolProtocol;
  messages: ProviderChatMessage[];
  tools?: ProviderToolSchema[];
  temperature: number;
  maxTokens: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onDelta?: (delta: string) => void;
  toolProtocol?: AssistantProviderToolProtocol | string | null;
  /** 默认 true；仅当原生 tools 请求返回 HTTP 400/422 时降级为提示词约束协议。 */
  allowJsonFallback?: boolean;
  /** 发生降级时回调，供 Agent Loop 记住后续轮次直接使用 JSON_FALLBACK，避免反复 400。 */
  onFallback?: (protocol: AssistantProviderToolProtocol) => void;
};

type ToolCallAccumulator = {
  id: string;
  name: string;
  argumentsJson: string;
};

const normalizeToolProtocol = (value: unknown): AssistantProviderToolProtocol | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === "JSON_FALLBACK" || normalized === "JSONFALLBACK" || normalized === "FALLBACK") return "JSON_FALLBACK";
  if (normalized === "NATIVE" || normalized === "TOOLS" || normalized === "FUNCTION_CALLING") return "NATIVE";
  return null;
};

const extractContentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((item) => (
    item && typeof item === "object" && "text" in item ? String((item as { text?: unknown }).text || "") : ""
  )).join("");
};

/**
 * 合并工具调用的标识字段（`id`、`name`）：同时兼容增量分片（delta）与重复回传整值。
 */
const mergeToolIdentityFragment = (current: string, next: string | undefined | null) => {
  if (!next) return current;
  if (!current) return next;
  if (next === current) return current;
  if (next.startsWith(current)) return next;
  if (current.startsWith(next)) return current;
  return current + next;
};

const isCompleteJsonObject = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
};

/**
 * 合并工具调用的 `arguments` 分片：
 * - 增量流式场景（OpenAI / DeepSeek / Ollama）必须无损拼接单字符或嵌套 `{`、重复数字（如 `"1"` + `"1"`）等分片；
 * - 仅在明显为累计式整串（`next` 以 `current` 开头且严格更长、且 `current` 长度 >= 2 并以 `{` 开头）
 *   或重复发送同一段完整合法 JSON 对象时去重，避免误吞嵌套 JSON 符号。
 */
const mergeToolArgumentsFragment = (current: string, next: string | undefined | null) => {
  if (!next) return current;
  if (!current) return next;
  if (next === current && isCompleteJsonObject(current)) return current;
  if (
    current.length >= 2
    && next.length > current.length
    && next.startsWith(current)
    && next.trimStart().startsWith("{")
  ) {
    return next;
  }
  return current + next;
};

const normalizeToolCallIndex = (value: unknown, fallback: number) => {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : fallback;
};

const applyToolCallFragments = (
  map: Map<number, ToolCallAccumulator>,
  fragments: unknown,
  mode: "delta" | "replace" = "delta",
) => {
  if (!Array.isArray(fragments)) return;
  fragments.forEach((fragment, position) => {
    if (!fragment || typeof fragment !== "object") return;
    const record = fragment as {
      index?: unknown;
      id?: unknown;
      name?: unknown;
      arguments?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };
    const index = normalizeToolCallIndex(record.index, position);
    const current = map.get(index) ?? { id: "", name: "", argumentsJson: "" };
    if (typeof record.id === "string") {
      current.id = mode === "replace" ? record.id : mergeToolIdentityFragment(current.id, record.id);
    }
    const fn = record.function && typeof record.function === "object" ? record.function : undefined;
    const name = fn?.name ?? record.name;
    const args = fn?.arguments ?? record.arguments;
    if (typeof name === "string") {
      current.name = mode === "replace" ? name : mergeToolIdentityFragment(current.name, name);
    }
    if (typeof args === "string") {
      current.argumentsJson = mode === "replace" ? args : mergeToolArgumentsFragment(current.argumentsJson, args);
    } else if (args && typeof args === "object") {
      const serialized = JSON.stringify(args);
      current.argumentsJson = mode === "replace" ? serialized : mergeToolArgumentsFragment(current.argumentsJson, serialized);
    }
    map.set(index, current);
  });
};

const applyMessageToolCalls = (map: Map<number, ToolCallAccumulator>, raw: unknown) => {
  if (!Array.isArray(raw)) return;
  applyToolCallFragments(map, raw.map((item, position) => {
    if (!item || typeof item !== "object") return item;
    const record = item as { index?: unknown };
    return { ...record, index: normalizeToolCallIndex(record.index, position) };
  }), "replace");
};

const finalizeToolCalls = (map: Map<number, ToolCallAccumulator>): ProviderToolCall[] => (
  Array.from(map.entries())
    .sort(([left], [right]) => left - right)
    .map(([, call], position) => ({
      id: call.id.trim() || `call_${position + 1}`,
      name: call.name.trim(),
      argumentsJson: call.argumentsJson.trim() || "{}",
    }))
    .filter((call) => call.name.length > 0)
);

const extractFinishReason = (payload: unknown): string | null => {
  if (!payload || typeof payload !== "object") return null;
  const reason = (payload as { choices?: Array<{ finish_reason?: unknown }> }).choices?.[0]?.finish_reason;
  return typeof reason === "string" && reason.trim() ? reason.trim() : null;
};

const parseProviderCompletionPayload = (payload: unknown): ProviderTurnResult => {
  if (!payload || typeof payload !== "object") return { content: "", toolCalls: [], finishReason: null };
  const message = (payload as {
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
  }).choices?.[0]?.message;
  const toolCallMap = new Map<number, ToolCallAccumulator>();
  applyMessageToolCalls(toolCallMap, message?.tool_calls);
  return {
    content: extractContentText(message?.content).trim(),
    toolCalls: finalizeToolCalls(toolCallMap),
    finishReason: extractFinishReason(payload),
  };
};

const isJsonContentType = (response: Response) => {
  const contentType = response.headers?.get?.("content-type") || "";
  return contentType.includes("application/json") && !contentType.includes("event-stream");
};

/**
 * 消费原生 SSE / 非流式响应：实时透传 `delta.content`，按 `index` 聚合 `delta.tool_calls` 分片。
 * 也兼容部分 OpenAI 兼容服务在 `stream: true` 时仍返回整包 `choices[0].message` 的情况。
 */
export const consumeAssistantProviderToolStream = async (
  response: Response,
  onDelta?: (delta: string) => void,
): Promise<ProviderTurnResult> => {
  if (!response.body) throw new Error("模型未返回可读取的流");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  const toolCallMap = new Map<number, ToolCallAccumulator>();

  const consumePayload = (payload: unknown) => {
    if (!payload || typeof payload !== "object") return;
    const choice = (payload as {
      choices?: Array<{
        delta?: { content?: unknown; tool_calls?: unknown };
        message?: { content?: unknown; tool_calls?: unknown };
        finish_reason?: unknown;
      }>;
    }).choices?.[0];
    if (!choice) return;
    if (choice.delta) {
      const deltaContent = extractContentText(choice.delta.content);
      if (deltaContent) {
        content += deltaContent;
        onDelta?.(deltaContent);
      }
      if (choice.delta.tool_calls) applyToolCallFragments(toolCallMap, choice.delta.tool_calls);
    } else if (choice.message) {
      const messageContent = extractContentText(choice.message.content);
      if (messageContent) {
        content += messageContent;
        onDelta?.(messageContent);
      }
      if (choice.message.tool_calls) applyMessageToolCalls(toolCallMap, choice.message.tool_calls);
    }
    if (typeof choice.finish_reason === "string" && choice.finish_reason.trim()) {
      finishReason = choice.finish_reason.trim();
    }
  };

  const consumeLine = (line: string) => {
    const normalized = line.trim();
    if (!normalized || normalized.startsWith(":")) return false;
    const data = normalized.startsWith("data:") ? normalized.slice(5).trim() : normalized;
    if (data === "[DONE]") return true;
    try {
      consumePayload(JSON.parse(data));
    } catch {
      // Ignore keepalive and provider-specific event records.
    }
    return false;
  };

  let done = false;
  while (!done) {
    const chunk = await reader.read();
    buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (consumeLine(line)) {
        done = true;
        break;
      }
    }
    if (chunk.done) {
      if (buffer) consumeLine(buffer);
      break;
    }
  }
  const toolCalls = finalizeToolCalls(toolCallMap);
  return {
    content: content.trim(),
    toolCalls,
    finishReason: finishReason ?? (toolCalls.length > 0 ? "tool_calls" : null),
  };
};

const normalizeFallbackArguments = (raw: unknown): string => {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || "{}";
  }
  if (raw === undefined || raw === null) return "{}";
  try {
    return JSON.stringify(raw);
  } catch {
    return "{}";
  }
};

const parseFallbackToolCallBlock = (block: string, offset: number): ProviderToolCall[] => {
  const trimmed = block.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!trimmed) return [];
  const candidates: unknown[] = [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) candidates.push(...parsed);
    else candidates.push(parsed);
  } catch {
    // 标签内不是合法 JSON 时返回空数组，由调用方保留原文，避免静默吞掉模型输出。
    return [];
  }
  const toolCalls: ProviderToolCall[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const record = candidate as Record<string, unknown>;
    const rawName = record.name ?? record.tool ?? record.toolName ?? record.tool_name;
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (!name) continue;
    const rawArgs = record.arguments ?? record.args ?? record.parameters ?? record.input;
    const rawId = record.id ?? record.call_id ?? record.callId;
    const id = typeof rawId === "string" && rawId.trim()
      ? rawId.trim()
      : `json_fallback_call_${offset + toolCalls.length + 1}`;
    toolCalls.push({ id, name, argumentsJson: normalizeFallbackArguments(rawArgs) });
  }
  return toolCalls;
};

/**
 * 统一解析层：把提示词约束协议下的 `<tool_call>{"name":"...","arguments":{...}}</tool_call>`
 * 区块归一化为 ProviderToolCall[]，并从正文中剥离标签。
 */
export const parseAssistantProviderFallbackToolCalls = (
  text: string,
): { content: string; toolCalls: ProviderToolCall[] } => {
  if (!text) return { content: "", toolCalls: [] };
  const toolCalls: ProviderToolCall[] = [];
  const tagPattern = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let cleaned = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(text)) !== null) {
    const before = text.slice(cursor, match.index);
    const parsed = parseFallbackToolCallBlock(match[1], toolCalls.length);
    if (parsed.length > 0) {
      cleaned += before;
      toolCalls.push(...parsed);
    } else {
      // 无法解析的标签保留原文，避免静默吞掉模型输出。
      cleaned += before + match[0];
    }
    cursor = match.index + match[0].length;
  }
  cleaned += text.slice(cursor);
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return { content: cleaned, toolCalls };
};

/**
 * 构建 JSON_FALLBACK 提示词约束：把工具清单与参数 Schema 注入 system 消息，要求模型输出 `<tool_call>` 区块。
 */
export const buildAssistantProviderJsonFallbackInstruction = (tools: ProviderToolSchema[]) => {
  if (tools.length === 0) return "";
  const toolLines = tools.map((tool) => (
    `- ${tool.function.name}：${tool.function.description}；参数 Schema：${JSON.stringify(tool.function.parameters)}`
  ));
  return [
    "【工具调用格式约束】当前模型服务不支持原生 tools 参数，请改用文本协议调用工具。",
    "需要调用工具时，必须输出如下格式的区块（标签内必须是严格 JSON）：",
    '<tool_call>{"name":"工具名","arguments":{...}}</tool_call>',
    "规则：一次可以输出多个 <tool_call> 区块；arguments 必须是 JSON 对象且字段严格符合对应参数 Schema，不要在标签内使用 markdown 代码块；不需要调用工具时直接回答用户，不要输出 <tool_call> 标签；不要在标签外重复工具参数。",
    "可用工具：",
    ...toolLines,
  ].join("\n");
};

const withJsonFallbackInstruction = (
  messages: ProviderChatMessage[],
  tools: ProviderToolSchema[],
): ProviderChatMessage[] => {
  const instruction = buildAssistantProviderJsonFallbackInstruction(tools);
  if (!instruction) return messages;
  const cloned = messages.map((message) => ({ ...message }));
  const systemIndex = cloned.findIndex((message) => message.role === "system");
  if (systemIndex >= 0) {
    cloned[systemIndex] = {
      ...cloned[systemIndex],
      content: `${cloned[systemIndex].content || ""}\n\n${instruction}`.trim(),
    };
    return cloned;
  }
  return [{ role: "system", content: instruction }, ...cloned];
};

class AssistantProviderHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`模型调用失败（HTTP ${status}）`);
    this.name = "AssistantProviderHttpError";
    this.status = status;
  }
}

type ProviderTurnRequest = {
  provider: AssistantProviderWithToolProtocol;
  messages: ProviderChatMessage[];
  tools: ProviderToolSchema[];
  temperature: number;
  maxTokens: number;
  signal: AbortSignal;
  onDelta?: (delta: string) => void;
  protocol: AssistantProviderToolProtocol;
};

const buildProviderTurnBody = (request: ProviderTurnRequest) => {
  const body: Record<string, unknown> = {
    model: request.provider.model,
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    messages: request.protocol === "JSON_FALLBACK"
      ? withJsonFallbackInstruction(request.messages, request.tools)
      : request.messages,
    stream: Boolean(request.onDelta),
  };
  if (request.protocol === "NATIVE" && request.tools.length > 0) body.tools = request.tools;
  return body;
};

/**
 * 无流式回调时读取整包响应：兼容 SSE 文本（部分服务忽略 stream:false）与普通 JSON 两种形态。
 * 有 onDelta 时优先走真正的流式读取（SSE）；若服务端返回 application/json 则按整包解析后一次性回传。
 */
const readProviderTurn = async (
  response: Response,
  onDelta?: (delta: string) => void,
): Promise<ProviderTurnResult> => {
  if (onDelta) {
    if (isJsonContentType(response)) {
      const payload = await response.json().catch(() => null);
      const parsed = parseProviderCompletionPayload(payload);
      if (parsed.content) onDelta(parsed.content);
      return parsed;
    }
    return consumeAssistantProviderToolStream(response, onDelta);
  }
  const text = await response.text().catch(() => "");
  const trimmed = text.trim();
  if (!trimmed) return { content: "", toolCalls: [], finishReason: null };
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return parseProviderCompletionPayload(JSON.parse(trimmed));
    } catch {
      // 继续按 SSE 文本尝试解析
    }
  }
  const replay = new Response(trimmed, { headers: { "Content-Type": "text/event-stream" } });
  return consumeAssistantProviderToolStream(replay);
};

const requestProviderTurn = async (request: ProviderTurnRequest): Promise<ProviderTurnResult> => {
  const response = await fetch(`${normalizedBaseUrl(request.provider)}/chat/completions`, {
    method: "POST",
    headers: headers(request.provider),
    signal: request.signal,
    body: JSON.stringify(buildProviderTurnBody(request)),
  });
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore body cancellation failures.
    }
    throw new AssistantProviderHttpError(response.status);
  }
  if (request.protocol === "JSON_FALLBACK") {
    // 文本协议需要整段内容才能剥离并解析 <tool_call> 区块：先完整收集，再把清洗后的正文一次性回传 onDelta。
    const raw = await readProviderTurn(response);
    const parsed = parseAssistantProviderFallbackToolCalls(raw.content);
    if (request.onDelta && parsed.content) request.onDelta(parsed.content);
    return {
      content: parsed.content,
      toolCalls: parsed.toolCalls,
      finishReason: parsed.toolCalls.length > 0 ? "tool_calls" : (raw.finishReason ?? "stop"),
    };
  }
  return readProviderTurn(response, request.onDelta);
};

/**
 * P2.2 统一入口：支持原生 OpenAI tools / tool_calls（流式与非流式），
 * 并在 HTTP 400/422 或 `toolProtocol: "JSON_FALLBACK"` 时自动降级为提示词约束协议。
 */
export const callAssistantProviderWithTools = async (
  params: CallAssistantProviderWithToolsParams,
): Promise<ProviderTurnResult> => {
  const tools = params.tools ?? [];
  const configuredProtocol = normalizeToolProtocol(params.toolProtocol)
    ?? normalizeToolProtocol(params.provider.toolProtocol)
    ?? "NATIVE";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1_000, params.timeoutMs ?? 60_000));
  const abortFromCaller = () => controller.abort();
  if (params.signal?.aborted) controller.abort();
  else params.signal?.addEventListener("abort", abortFromCaller, { once: true });
  try {
    if (configuredProtocol === "JSON_FALLBACK") {
      return await requestProviderTurn({
        provider: params.provider,
        messages: params.messages,
        tools,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        signal: controller.signal,
        onDelta: params.onDelta,
        protocol: "JSON_FALLBACK",
      });
    }
    try {
      return await requestProviderTurn({
        provider: params.provider,
        messages: params.messages,
        tools,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        signal: controller.signal,
        onDelta: params.onDelta,
        protocol: "NATIVE",
      });
    } catch (error) {
      const canFallback = params.allowJsonFallback !== false
        && tools.length > 0
        && error instanceof AssistantProviderHttpError
        && (error.status === 400 || error.status === 422);
      if (!canFallback) throw error;
      params.onFallback?.("JSON_FALLBACK");
      return await requestProviderTurn({
        provider: params.provider,
        messages: params.messages,
        tools,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        signal: controller.signal,
        onDelta: params.onDelta,
        protocol: "JSON_FALLBACK",
      });
    }
  } finally {
    clearTimeout(timeout);
    params.signal?.removeEventListener("abort", abortFromCaller);
  }
};

export const isAssistantProviderAbortError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
};
