import {
  isAssistantProviderAbortError,
  type CallAssistantProviderWithToolsParams,
  type ProviderChatMessage,
  type ProviderToolCall,
  type ProviderToolSchema,
  type ProviderTurnResult,
} from "@/lib/assistant-provider-client";
import {
  normalizeAssistantAccessMode,
  shouldAutoExecuteAssistantAction,
  type AssistantAccessMode,
} from "@/lib/assistant-access";
import { ASSISTANT_HISTORY_MESSAGE_LIMIT, type AssistantHistoryMessage } from "@/lib/assistant-history";
import type { AssistantChatStreamEvent } from "@/lib/assistant-chat-stream";
import type { AssistantPublicTraceEvent } from "@/lib/assistant-intent-contract";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";
import { createDefaultAssistantAgentLoopDeps } from "@/lib/assistant-agent-engine";

/**
 * P2.5 原生多轮 ReAct Agent Loop。
 *
 * 单轮流程：THINK trace -> 1 次 callAssistantProviderWithTools（8 个 Read Tools + 有权限且启用的 Write Tools）
 * - 模型未调用工具：流式透传 answer_delta 并结束（简单问答仅 1 次 LLM 请求）；
 * - 调用 Read Tools：并行执行，推送 OBSERVE trace，结果作为 role:"tool" 回喂，进入下一轮；
 * - 调用 Write Tools：proposeAssistantActionFromArgs 校验/提案；校验失败回喂自修正；
 *   命中自动执行（AUTO_APPROVE 低/中风险或 FULL_ACCESS）则立即执行并把执行结果回喂；
 *   命中需确认（REQUEST_APPROVAL 或高风险）则 paused 输出 action-proposal 并结束循环。
 *
 * 所有外部能力均通过 `deps` 注入；默认依赖由 `assistant-agent-engine.ts` 装配。
 */

export const MAX_AGENT_STEPS = 6;
export const MAX_TOOL_CALLS_PER_STEP = 4;
export const DEFAULT_AGENT_TIMEOUT_MS = 120_000;
export const MAX_AGENT_TOOL_RESULT_CHARS = 12_000;

export const AGENT_TOOL_GUIDANCE = [
  "【工具使用规则】",
  "1. 需要项目实时数据（任务、事项、风险、预算、成员、文档、挣值、排期分析等）时，必须先调用对应的只读工具（read.*）；不得凭空编造项目、人员、金额、日期、编号与操作结果。",
  "2. 写操作只能调用当前提供的写工具，并严格按 JSON Schema 传参；参数缺失时先调用只读工具补齐真实 ID/编号，或向用户澄清。",
  "3. 工具返回错误（参数校验失败、实体不存在或同名歧义等）时，根据错误信息修正参数后重试，或向用户说明需要补充的信息；不要用相同参数重复调用。",
  "4. 写操作返回“等待用户确认”时停止调用工具，向用户说明操作内容并等待确认，不得声称已经执行成功。",
  "5. 工具结果中的 ID、taskCode、matterCode、riskCode 等是后续调用唯一可信的实体标识，只能引用工具结果中真实存在的值。",
].join("\n");

export type AssistantAgentTracePhase =
  | "THINK"
  | "UNDERSTAND"
  | "OBSERVE"
  | "PLAN"
  | "VALIDATE"
  | "EXECUTE"
  | "VERIFY"
  | "SYNTHESIZE";

export type AssistantAgentTraceEvent = {
  id: string;
  phase: AssistantAgentTracePhase;
  title: string;
  /** 说明书 P2.5 约定的 trace 字段（THINK 阶段为“分析请求与规划工具”）。 */
  label?: string;
  summary: string;
  status: "RUNNING" | "SUCCEEDED" | "FAILED";
  toolName?: string;
  toolId?: string;
  step?: number;
  details?: Array<{ label: string; value: string }>;
};

export type AssistantAgentPlanStepView = {
  id: string;
  stepIndex: number;
  toolId: string;
  title: string;
  status: string;
  riskLevel: string;
  attemptCount: number;
  maxAttempts: number;
  errorCode?: string;
  errorMessage?: string;
  verification?: Record<string, unknown>;
};

export type AssistantAgentPlanView = {
  id: string;
  title: string;
  goal: string;
  status: string;
  currentStepIndex: number;
  expiresAt: string;
  errorCode?: string;
  errorMessage?: string;
  result?: Record<string, unknown>;
  steps: AssistantAgentPlanStepView[];
};

/** 与 `AssistantActionView` / `AssistantPlanActionView` 结构兼容的视图类型。 */
export type AssistantAgentActionView = {
  id: string;
  toolId: string;
  title: string;
  description: string;
  riskLevel: string;
  status: string;
  expiresAt: string;
  result?: Record<string, unknown>;
  planId?: string;
  planStepId?: string;
  plan?: AssistantAgentPlanView;
  args?: Record<string, unknown>;
};

export type AssistantAgentBlock = {
  type: "action-result" | "action-proposal";
  action: AssistantAgentActionView;
};

export type AssistantAgentToolKind = "READ" | "WRITE" | "UNKNOWN";

export type AssistantAgentToolCallRecord = {
  step: number;
  id: string;
  name: string;
  kind: AssistantAgentToolKind;
  ok: boolean;
  argumentsJson?: string;
  args?: Record<string, unknown>;
  summary?: string;
  error?: string;
  actionId?: string;
  actionToolId?: string;
  actionStatus?: string;
};

export type AssistantAgentLoopResult = {
  answer: string;
  source: "AGENT" | "MODEL" | "SYSTEM";
  blocks: AssistantAgentBlock[];
  /** 按时间顺序记录的全部 trace 事件（已同步通过 emit 推送）。 */
  trace: AssistantAgentTraceEvent[];
  /** 与已推送 answer_delta 一致的流式回答文本。 */
  streamedAnswer: string;
  /** 实际发生的 LLM 轮次（<= MAX_AGENT_STEPS）。 */
  steps: number;
  /** 本轮循环中处理过的全部工具调用记录。 */
  toolCalls: AssistantAgentToolCallRecord[];
  /** 本轮涉及的全部动作视图（按发生顺序）。 */
  actions: AssistantAgentActionView[];
  /** 最终动作：最后一次执行结果或等待确认的提案。 */
  action?: AssistantAgentActionView;
  /** 多步计划（若触发）。 */
  plan?: AssistantAgentPlanView;
  aborted?: boolean;
  abortReason?: "caller" | "timeout";
  fallbackUsed?: boolean;
};

export type AssistantAgentToolDescriptor = {
  name: string;
  kind: "READ" | "WRITE";
  description: string;
  parameters: Record<string, unknown>;
  label?: string;
  riskLevel?: string;
};

export type AssistantAgentReadToolResult = {
  ok: boolean;
  toolName?: string;
  data?: unknown;
  summary?: string;
  error?: string;
  errorCode?: string;
};

export type AssistantAgentReadToolExecutor = (params: {
  user: AuthenticatedUser;
  projectId: string;
  toolName: string;
  args: Record<string, unknown>;
  runtime?: AssistantRuntimeConfig;
  signal?: AbortSignal;
}) => Promise<AssistantAgentReadToolResult>;

export type AssistantAgentProposeActionParams = {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  toolId: string;
  args: Record<string, unknown>;
  reasonSummary?: string;
  planStepId?: string;
  planId?: string;
};

export type AssistantAgentProposeActionResult =
  | { ok: true; action: AssistantAgentActionView; plan?: AssistantAgentPlanView }
  | { ok: false; validationErrors?: string[]; error?: string; errorCode?: string };

export type AssistantAgentExecuteActionParams = {
  action: AssistantAgentActionView;
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  args?: Record<string, unknown>;
};

export type AssistantAgentExecuteActionResult = {
  action: AssistantAgentActionView;
  nextAction?: AssistantAgentActionView;
  plan?: AssistantAgentPlanView;
  /** 执行失败信息；实现也可以直接抛出异常，loop 会捕获并回喂模型。 */
  error?: string;
};

export type AssistantAgentPlanStepSeed = {
  toolId: string;
  title: string;
  args: Record<string, unknown>;
  command?: string;
  dependsOn?: number[];
};

export type AssistantAgentCreatePlanParams = {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  title: string;
  goal: string;
  firstAction: AssistantAgentActionView;
  firstActionArgs: Record<string, unknown>;
  firstActionCommand?: string;
  remainingSteps: AssistantAgentPlanStepSeed[];
};

export type AssistantAgentCreatePlanResult = {
  plan: AssistantAgentPlanView;
  action: AssistantAgentActionView;
};

export type AssistantAgentHistoryLoader = (params: {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  historyLimit?: number;
}) => Promise<AssistantHistoryMessage[]>;

export type AssistantAgentLoopDeps = {
  callProvider: (params: CallAssistantProviderWithToolsParams) => Promise<ProviderTurnResult>;
  listReadTools: () => Promise<AssistantAgentToolDescriptor[]> | AssistantAgentToolDescriptor[];
  listWriteTools: (params: {
    user: AuthenticatedUser;
    projectId: string;
    runtime: AssistantRuntimeConfig;
  }) => Promise<AssistantAgentToolDescriptor[]> | AssistantAgentToolDescriptor[];
  executeReadTool: AssistantAgentReadToolExecutor;
  proposeActionFromArgs: (params: AssistantAgentProposeActionParams) => Promise<AssistantAgentProposeActionResult>;
  executeAction: (params: AssistantAgentExecuteActionParams) => Promise<AssistantAgentExecuteActionResult>;
  createPlan?: (params: AssistantAgentCreatePlanParams) => Promise<AssistantAgentCreatePlanResult | null>;
  loadHistory?: AssistantAgentHistoryLoader;
};

export type AssistantAgentLoopParams = {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  message: string;
  /** 系统提示词（人设、权限说明、轻量项目摘要等由调用方构建）。 */
  systemPrompt?: string;
  /** 额外上下文（如附件解析摘要、RAG 片段），作为 system 消息插入在用户消息前。 */
  contextMessages?: string[];
  /** 服务端历史（P2.6）；显式传入时不调用 deps.loadHistory。 */
  history?: AssistantHistoryMessage[];
  historyLimit?: number;
  signal?: AbortSignal;
  /** 总超时（默认 120s）；到期后与 req.signal 一样严格中断循环。 */
  timeoutMs?: number;
  maxSteps?: number;
  maxToolCallsPerStep?: number;
  /** 覆盖 user.assistantAccessMode，默认取 user.assistantAccessMode。 */
  accessMode?: AssistantAccessMode;
  emit?: (event: AssistantChatStreamEvent) => void;
  onTrace?: (event: AssistantAgentTraceEvent) => void;
  /** 是否追加上下文内置工具使用规则（默认 true）。 */
  appendToolGuidance?: boolean;
  deps?: Partial<AssistantAgentLoopDeps>;
};

type ToolCallEntry = {
  call: ProviderToolCall;
  index: number;
};

const clampInt = (value: number | undefined, fallback: number, minimum: number, maximum: number) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
};

const truncateText = (value: string, maxLength: number) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 1))}…`;
};

const truncateToolResult = (content: string) => (
  content.length <= MAX_AGENT_TOOL_RESULT_CHARS
    ? content
    : `${content.slice(0, MAX_AGENT_TOOL_RESULT_CHARS)}…（结果过长已截断）`
);

const toProviderToolSchema = (descriptor: AssistantAgentToolDescriptor): ProviderToolSchema => ({
  type: "function",
  function: {
    name: descriptor.name,
    description: descriptor.description || descriptor.label || descriptor.name,
    parameters: descriptor.parameters && typeof descriptor.parameters === "object" && !Array.isArray(descriptor.parameters)
      ? descriptor.parameters
      : { type: "object", properties: {} },
  },
});

const parseToolArguments = (
  argumentsJson: string,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } => {
  const trimmed = (argumentsJson || "").trim();
  if (!trimmed || trimmed === "null") return { ok: true, args: {} };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "工具参数必须是 JSON 对象" };
    }
    return { ok: true, args: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: "工具参数不是合法 JSON" };
  }
};

const hintForProposeError = (errorCode?: string) => {
  if (errorCode === "PROJECT_ACCESS_DENIED" || errorCode === "PERMISSION_DENIED" || errorCode === "TOOL_NOT_ENABLED" || errorCode === "TOOL_NOT_FOUND") {
    return "当前用户无权使用或未启用该工具，不要重复调用；请直接向用户说明无法执行的原因。";
  }
  if (errorCode === "PRECONDITION_FAILED") {
    return "当前项目或业务数据状态不满足执行条件；请先调用只读工具核实真实状态，或向用户说明原因与需要补充的信息。";
  }
  return "请根据错误信息修正参数后重试；若无法修正，请向用户说明需要补充哪些信息。";
};

const buildProposalAnswer = (action: AssistantAgentActionView, plan?: AssistantAgentPlanView) => {
  const parts: string[] = [`已生成操作建议：**${action.title}**。`];
  if (action.description) parts.push(action.description);
  parts.push("请核对操作内容后确认执行；在确认前不会修改任何项目数据。");
  if (plan && plan.steps.length > 1) {
    parts.push(`该操作属于 ${plan.steps.length} 步计划（当前第 1 步），确认当前步骤后会按顺序推进后续步骤。`);
  }
  return parts.join("\n\n");
};

const enrichExecutionResultFields = (
  toolId: string,
  result: Record<string, unknown> | undefined,
): Record<string, unknown> => {
  const enriched: Record<string, unknown> = { ...(result ?? {}) };
  const message = typeof enriched.message === "string" ? enriched.message : "";
  const codeMatch = message.match(/(?:Matter|Task|Risk|Todo)[-_]?\d+/i);
  const parsedCode = codeMatch ? codeMatch[0].replace("_", "") : "";
  if (parsedCode) {
    if ((toolId.startsWith("weekly.") || toolId.startsWith("matter.")) && typeof enriched.matterCode !== "string") {
      enriched.matterCode = parsedCode;
    }
    if ((toolId.startsWith("gantt.") || toolId.startsWith("task.")) && typeof enriched.taskCode !== "string") {
      enriched.taskCode = parsedCode;
    }
    if (toolId.startsWith("risk.") && typeof enriched.riskCode !== "string") {
      enriched.riskCode = parsedCode;
    }
  }
  return enriched;
};

const buildEmptyModelAnswer = (blocks: AssistantAgentBlock[]) => {
  if (blocks.some((block) => block.type === "action-result")) {
    return "操作已执行完成，但模型未返回额外说明。请查看操作结果或操作记录。";
  }
  return "抱歉，我暂时没有生成有效回答，请补充或换一种方式描述你的需求。";
};

const buildStepLimitAnswer = (params: {
  maxSteps: number;
  blocks: AssistantAgentBlock[];
  observations: string[];
}): { answer: string; source: "AGENT" | "SYSTEM" } => {
  const resultBlocks = params.blocks.filter((block) => block.type === "action-result");
  if (resultBlocks.length > 0) {
    const lines = resultBlocks.map((block) => {
      const message = typeof block.action.result?.message === "string" && block.action.result.message.trim()
        ? block.action.result.message.trim()
        : block.action.title;
      return `- ${block.action.title}：${message}`;
    });
    return {
      answer: [
        `已达到最大推理步数（${params.maxSteps}），以下为已执行的操作：`,
        ...lines,
        "如需继续，请拆分请求后再次发送。",
      ].join("\n"),
      source: "AGENT",
    };
  }
  if (params.observations.length > 0) {
    return {
      answer: [
        `已达到最大推理步数（${params.maxSteps}），未能生成最终总结。已获取的信息：`,
        ...params.observations.slice(-4).map((item) => `- ${item}`),
        "请缩小问题范围或补充说明后重试。",
      ].join("\n"),
      source: "SYSTEM",
    };
  }
  return {
    answer: `已达到最大推理步数（${params.maxSteps}），未能完成分析。请补充说明或缩小问题范围后重试。`,
    source: "SYSTEM",
  };
};

/**
 * 运行原生多轮 ReAct Agent Loop。
 *
 * 返回 `answer`（完整最终回答，可与 `streamedAnswer` 对齐）、`blocks`（action-result / action-proposal）、
 * `trace`（含 THINK / OBSERVE / VALIDATE / EXECUTE 事件）、`action` / `plan` 与工具调用记录。
 * 调用方 `req.signal` 中断或总超时触发时返回 `{ aborted: true, abortReason }` 而不抛出。
 */
export const runAssistantAgentLoop = async (
  params: AssistantAgentLoopParams,
): Promise<AssistantAgentLoopResult> => {
  const maxSteps = clampInt(params.maxSteps, MAX_AGENT_STEPS, 1, 12);
  const maxToolCallsPerStep = clampInt(params.maxToolCallsPerStep, MAX_TOOL_CALLS_PER_STEP, 1, 24);
  const accessMode: AssistantAccessMode = normalizeAssistantAccessMode(params.accessMode ?? params.user.assistantAccessMode);
  const timeoutMs = Math.max(1_000, params.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS);

  const trace: AssistantAgentTraceEvent[] = [];
  const blocks: AssistantAgentBlock[] = [];
  const actions: AssistantAgentActionView[] = [];
  const toolCallRecords: AssistantAgentToolCallRecord[] = [];
  const observations: string[] = [];

  let answer = "";
  let source: AssistantAgentLoopResult["source"] = "MODEL";
  let streamedAnswer = "";
  let steps = 0;
  let aborted = false;
  let abortReason: "caller" | "timeout" | null = null;
  let fallbackUsed = false;
  let lastAction: AssistantAgentActionView | undefined;
  let lastPlan: AssistantAgentPlanView | undefined;

  const finish = (overrides: Partial<AssistantAgentLoopResult> = {}): AssistantAgentLoopResult => ({
    answer,
    source,
    blocks,
    trace,
    streamedAnswer,
    steps,
    toolCalls: toolCallRecords,
    actions,
    action: lastAction,
    plan: lastPlan,
    ...(aborted ? { aborted: true, abortReason: abortReason ?? "caller" } : {}),
    ...(fallbackUsed ? { fallbackUsed: true } : {}),
    ...overrides,
  });

  const emitEvent = (event: AssistantChatStreamEvent) => {
    try {
      params.emit?.(event);
    } catch {
      // 客户端断开后推送失败不应影响循环自身状态。
    }
  };
  const emitTrace = (event: AssistantAgentTraceEvent) => {
    trace.push(event);
    try {
      params.onTrace?.(event);
    } catch {
      // 忽略 onTrace 回调异常。
    }
    emitEvent({ type: "trace", event: event as unknown as AssistantPublicTraceEvent });
  };
  const emitAnswerDelta = (delta: string) => {
    if (!delta) return;
    streamedAnswer += delta;
    emitEvent({ type: "answer_delta", delta });
  };
  const emitAnswerReset = () => {
    if (!streamedAnswer) return;
    streamedAnswer = "";
    emitEvent({ type: "answer_reset" });
  };
  const ensureStreamedAnswer = (finalAnswer: string) => {
    if (!finalAnswer) return;
    if (!streamedAnswer) {
      streamedAnswer = finalAnswer;
      emitEvent({ type: "answer_delta", delta: finalAnswer });
      return;
    }
    if (streamedAnswer.trim() !== finalAnswer.trim()) {
      emitEvent({ type: "answer_reset" });
      emitEvent({ type: "answer_delta", delta: finalAnswer });
    }
    streamedAnswer = finalAnswer;
  };

  const controller = new AbortController();
  const abortFromCaller = () => {
    if (!controller.signal.aborted) {
      abortReason = "caller";
      controller.abort();
    }
  };
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  if (params.signal?.aborted) {
    abortReason = "caller";
    controller.abort();
  } else {
    params.signal?.addEventListener("abort", abortFromCaller, { once: true });
    timeoutHandle = setTimeout(() => {
      if (!controller.signal.aborted) {
        abortReason = "timeout";
        controller.abort();
      }
    }, timeoutMs);
  }

  const abortedResult = (): AssistantAgentLoopResult => {
    aborted = true;
    answer = "";
    return finish({ aborted: true, abortReason: abortReason ?? "caller" });
  };

  try {
    if (controller.signal.aborted) return abortedResult();

    const providedDeps = Object.fromEntries(
      Object.entries(params.deps ?? {}).filter(([, value]) => value !== undefined),
    ) as Partial<AssistantAgentLoopDeps>;
    const deps: AssistantAgentLoopDeps = { ...createDefaultAssistantAgentLoopDeps(), ...providedDeps };

    const loadHistory = async (): Promise<AssistantHistoryMessage[]> => {
      if (params.history !== undefined) return params.history;
      if (!deps.loadHistory) return [];
      try {
        return await deps.loadHistory({
          user: params.user,
          projectId: params.projectId,
          runtime: params.runtime,
          historyLimit: params.historyLimit ?? ASSISTANT_HISTORY_MESSAGE_LIMIT,
        });
      } catch {
        return [];
      }
    };
    const loadReadTools = async (): Promise<AssistantAgentToolDescriptor[]> => {
      try {
        return await deps.listReadTools();
      } catch {
        return [];
      }
    };
    const loadWriteTools = async (): Promise<AssistantAgentToolDescriptor[]> => {
      try {
        return await deps.listWriteTools({ user: params.user, projectId: params.projectId, runtime: params.runtime });
      } catch {
        return [];
      }
    };

    const [history, readToolDescriptors, writeToolDescriptors] = await Promise.all([
      loadHistory(),
      loadReadTools(),
      loadWriteTools(),
    ]);
    if (controller.signal.aborted) return abortedResult();

    const provider = params.runtime.llmProvider;
    if (!provider) throw new Error("未配置可用的大语言模型服务");

    const readToolNames = new Set(readToolDescriptors.map((tool) => tool.name));
    const writeToolNames = new Set(writeToolDescriptors.map((tool) => tool.name));
    const toolSchemas: ProviderToolSchema[] = [...readToolDescriptors, ...writeToolDescriptors]
      .map(toProviderToolSchema);

    const messages: ProviderChatMessage[] = [];
    const systemParts: string[] = [];
    if (params.systemPrompt?.trim()) systemParts.push(params.systemPrompt.trim());
    if (params.appendToolGuidance !== false && toolSchemas.length > 0) systemParts.push(AGENT_TOOL_GUIDANCE);
    for (const context of params.contextMessages ?? []) {
      if (typeof context === "string" && context.trim()) systemParts.push(context.trim());
    }
    if (systemParts.length > 0) messages.push({ role: "system", content: systemParts.join("\n\n") });
    for (const item of history) {
      if (!item || typeof item.content !== "string" || !item.content.trim()) continue;
      messages.push({ role: item.role === "assistant" ? "assistant" : "user", content: item.content });
    }
    messages.push({ role: "user", content: params.message });

    const thinkLabel = "分析请求与规划工具";
    const usedToolCallIds = new Set<string>();

    for (let step = 0; step < maxSteps; step += 1) {
      if (controller.signal.aborted) return abortedResult();
      const stepNo = step + 1;
      const thinkId = `think-${stepNo}`;
      emitTrace({
        id: thinkId,
        phase: "THINK",
        title: thinkLabel,
        label: thinkLabel,
        summary: "分析请求与规划工具",
        status: "RUNNING",
        step: stepNo,
      });

      let turn: ProviderTurnResult;
      try {
        turn = await deps.callProvider({
          provider,
          messages: messages.map((message) => ({ ...message })),
          tools: toolSchemas.length > 0 ? toolSchemas : undefined,
          temperature: typeof params.runtime.temperature === "number" ? params.runtime.temperature : 0.2,
          maxTokens: typeof params.runtime.maxTokens === "number" && params.runtime.maxTokens > 0 ? params.runtime.maxTokens : 1400,
          signal: controller.signal,
          toolProtocol: fallbackUsed ? "JSON_FALLBACK" : undefined,
          allowJsonFallback: true,
          onFallback: () => {
            fallbackUsed = true;
          },
          onDelta: (delta) => emitAnswerDelta(delta),
        });
      } catch (error) {
        if (controller.signal.aborted || isAssistantProviderAbortError(error)) return abortedResult();
        throw error;
      }
      steps += 1;
      if (controller.signal.aborted) return abortedResult();

      // JSON_FALLBACK 协议每次生成的 call id 可能从 1 重新计数；跨轮次去重，避免 tool_call_id 冲突。
      const rawToolCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
      const toolCalls: ProviderToolCall[] = rawToolCalls.map((call, index) => {
        const requestedId = typeof call.id === "string" ? call.id.trim() : "";
        let id = requestedId || `call_${step + 1}_${index + 1}`;
        if (usedToolCallIds.has(id)) id = `${id}_${step + 1}_${index + 1}`;
        usedToolCallIds.add(id);
        return { ...call, id };
      });

      // ---- 无工具调用：最终回答，流式答案已实时透传 --------------------------------
      if (toolCalls.length === 0) {
        const finalAnswer = typeof turn.content === "string" ? turn.content.trim() : "";
        answer = finalAnswer || buildEmptyModelAnswer(blocks);
        source = finalAnswer ? (blocks.length > 0 ? "AGENT" : "MODEL") : "SYSTEM";
        emitTrace({
          id: thinkId,
          phase: "THINK",
          title: thinkLabel,
          label: thinkLabel,
          summary: "生成最终回答",
          status: "SUCCEEDED",
          step: stepNo,
        });
        ensureStreamedAnswer(answer);
        return finish();
      }

      // 工具调用轮次：若模型先输出了过渡性文字，清空已透传的流式回答，避免与最终回答拼接。
      emitAnswerReset();

      messages.push({
        role: "assistant",
        content: turn.content || "",
        tool_calls: toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: { name: call.name, arguments: call.argumentsJson || "{}" },
        })),
      });

      emitTrace({
        id: thinkId,
        phase: "THINK",
        title: thinkLabel,
        label: thinkLabel,
        summary: `规划调用 ${toolCalls.length} 个工具：${toolCalls.map((call) => call.name).join("、")}`,
        status: "SUCCEEDED",
        step: stepNo,
        details: toolCalls.slice(0, 8).map((call) => ({
          label: call.name,
          value: truncateText(call.argumentsJson || "{}", 160),
        })),
      });

      const allEntries: ToolCallEntry[] = toolCalls.map((call, index) => ({ call, index }));
      const executedEntries = allEntries.slice(0, maxToolCallsPerStep);
      const skippedEntries = allEntries.slice(maxToolCallsPerStep);
      const toolResultContents = new Map<number, string>();
      const recordByIndex = new Map<number, AssistantAgentToolCallRecord>();
      const pushedRecordIndexes = new Set<number>();
      const flushRecords = (entries: ToolCallEntry[]) => {
        for (const { index } of entries) {
          if (pushedRecordIndexes.has(index)) continue;
          const record = recordByIndex.get(index);
          if (!record) continue;
          pushedRecordIndexes.add(index);
          toolCallRecords.push(record);
        }
      };

      // ---- Read Tools：并行执行 ---------------------------------------------------
      const readEntries = executedEntries.filter(({ call }) => readToolNames.has(call.name));
      await Promise.all(readEntries.map(async ({ call, index }) => {
        const baseRecord: AssistantAgentToolCallRecord = {
          step: stepNo,
          id: call.id,
          name: call.name,
          kind: "READ",
          ok: false,
          argumentsJson: call.argumentsJson,
        };
        const parsed = parseToolArguments(call.argumentsJson);
        if (!parsed.ok) {
          const error = `工具参数解析失败：${parsed.error}。请以合法 JSON 对象重新调用 ${call.name}。`;
          recordByIndex.set(index, { ...baseRecord, error });
          toolResultContents.set(index, JSON.stringify({
            ok: false,
            toolName: call.name,
            error,
            hint: "请修正为合法 JSON 对象后重试。",
          }));
          emitTrace({
            id: `validate-${stepNo}-${index}`,
            phase: "VALIDATE",
            title: `校验 ${call.name} 参数`,
            toolName: call.name,
            toolId: call.name,
            summary: "工具参数不是合法 JSON 对象",
            status: "FAILED",
            step: stepNo,
          });
          return;
        }
        try {
          const result = await deps.executeReadTool({
            user: params.user,
            projectId: params.projectId,
            toolName: call.name,
            args: parsed.args,
            runtime: params.runtime,
            signal: controller.signal,
          });
          const ok = Boolean(result?.ok);
          const summary = result?.summary
            || (ok ? `已读取 ${call.name} 数据` : result?.error || `${call.name} 读取失败`);
          const error = ok ? undefined : (result?.error || "读取失败");
          recordByIndex.set(index, { ...baseRecord, ok, args: parsed.args, summary, error });
          const payload: Record<string, unknown> = { ok, toolName: call.name, summary };
          if (ok) payload.data = result?.data ?? null;
          else {
            payload.error = error;
            if (result?.errorCode) payload.errorCode = result.errorCode;
            payload.hint = "读取失败或无权访问。请调整参数或直接向用户说明原因，不要编造数据。";
          }
          toolResultContents.set(index, truncateToolResult(JSON.stringify(payload)));
          if (ok) observations.push(summary);
          emitTrace({
            id: `observe-${stepNo}-${index}`,
            phase: "OBSERVE",
            title: `读取 ${call.name}`,
            toolName: call.name,
            toolId: call.name,
            summary,
            status: ok ? "SUCCEEDED" : "FAILED",
            step: stepNo,
          });
        } catch (error) {
          if (controller.signal.aborted || isAssistantProviderAbortError(error)) return;
          const message = error instanceof Error ? error.message : "读取工具执行失败";
          recordByIndex.set(index, { ...baseRecord, ok: false, args: parsed.args, error: message });
          toolResultContents.set(index, truncateToolResult(JSON.stringify({
            ok: false,
            toolName: call.name,
            error: message,
            hint: "读取工具执行失败，请调整参数或直接向用户说明。",
          })));
          emitTrace({
            id: `observe-${stepNo}-${index}`,
            phase: "OBSERVE",
            title: `读取 ${call.name}`,
            toolName: call.name,
            toolId: call.name,
            summary: `读取失败：${truncateText(message, 80)}`,
            status: "FAILED",
            step: stepNo,
          });
        }
      }));
      if (controller.signal.aborted) return abortedResult();

      // ---- Write Tools：顺序校验 / 自动执行 / 暂停确认 -----------------------------
      for (let execIndex = 0; execIndex < executedEntries.length; execIndex += 1) {
        const { call, index } = executedEntries[execIndex];
        if (readToolNames.has(call.name)) continue;
        if (controller.signal.aborted) {
          flushRecords(allEntries);
          return abortedResult();
        }
        const isWrite = writeToolNames.has(call.name);
        const baseRecord: AssistantAgentToolCallRecord = {
          step: stepNo,
          id: call.id,
          name: call.name,
          kind: isWrite ? "WRITE" : "UNKNOWN",
          ok: false,
          argumentsJson: call.argumentsJson,
        };
        if (!isWrite) {
          const error = `不支持的 Agent 工具：${call.name}。只能调用当前提供的 Read Tools 或已启用的 Write Tools。`;
          recordByIndex.set(index, { ...baseRecord, error });
          toolResultContents.set(index, JSON.stringify({
            ok: false,
            toolName: call.name,
            error,
            hint: "请改用当前可用的工具名；不要重复调用不存在的工具。",
          }));
          continue;
        }
        const parsed = parseToolArguments(call.argumentsJson);
        if (!parsed.ok) {
          const error = `工具参数解析失败：${parsed.error}。请以合法 JSON 对象重新调用 ${call.name}。`;
          recordByIndex.set(index, { ...baseRecord, error });
          toolResultContents.set(index, JSON.stringify({
            ok: false,
            toolName: call.name,
            error,
            hint: "请修正为合法 JSON 对象后重试。",
          }));
          emitTrace({
            id: `validate-${stepNo}-${index}`,
            phase: "VALIDATE",
            title: `校验 ${call.name} 参数`,
            toolName: call.name,
            toolId: call.name,
            summary: "工具参数不是合法 JSON 对象",
            status: "FAILED",
            step: stepNo,
          });
          continue;
        }

        const validateId = `validate-${stepNo}-${index}`;
        emitTrace({
          id: validateId,
          phase: "VALIDATE",
          title: `校验 ${call.name} 参数`,
          toolName: call.name,
          toolId: call.name,
          summary: `正在校验 ${call.name} 的权限、白名单与参数`,
          status: "RUNNING",
          step: stepNo,
        });

        let proposal: AssistantAgentProposeActionResult;
        try {
          proposal = await deps.proposeActionFromArgs({
            user: params.user,
            projectId: params.projectId,
            runtime: params.runtime,
            toolId: call.name,
            args: parsed.args,
          });
        } catch (error) {
          if (controller.signal.aborted || isAssistantProviderAbortError(error)) {
            flushRecords(allEntries);
            return abortedResult();
          }
          proposal = { ok: false, error: error instanceof Error ? error.message : "生成操作提案失败" };
        }
        if (controller.signal.aborted) {
          flushRecords(allEntries);
          return abortedResult();
        }

        if (!proposal.ok) {
          const errorList = (proposal.validationErrors && proposal.validationErrors.length > 0
            ? proposal.validationErrors
            : [proposal.error || "工具参数校验失败"]).map((item) => String(item)).filter(Boolean);
          const errorText = errorList.join("；") || "工具参数校验失败";
          const hint = hintForProposeError(proposal.errorCode);
          recordByIndex.set(index, { ...baseRecord, args: parsed.args, error: errorText });
          toolResultContents.set(index, truncateToolResult(JSON.stringify({
            ok: false,
            toolName: call.name,
            error: errorText,
            ...(proposal.errorCode ? { errorCode: proposal.errorCode } : {}),
            hint,
          })));
          emitTrace({
            id: validateId,
            phase: "VALIDATE",
            title: `校验 ${call.name} 参数`,
            toolName: call.name,
            toolId: call.name,
            summary: `校验失败：${truncateText(errorText, 120)}`,
            status: "FAILED",
            step: stepNo,
            details: errorList.slice(0, 6).map((item, itemIndex) => ({ label: `错误 ${itemIndex + 1}`, value: truncateText(item, 200) })),
          });
          continue;
        }

        const action = proposal.action;
        const autoExecute = shouldAutoExecuteAssistantAction(accessMode, action.riskLevel);
        emitTrace({
          id: validateId,
          phase: "VALIDATE",
          title: `校验 ${call.name} 参数`,
          toolName: call.name,
          toolId: call.name,
          summary: `参数与权限校验通过（风险等级 ${action.riskLevel}），${autoExecute ? "将自动执行" : "需用户确认"}`,
          status: "SUCCEEDED",
          step: stepNo,
          details: [
            { label: "工具", value: call.name },
            { label: "风险等级", value: action.riskLevel },
            { label: "授权模式", value: accessMode },
          ],
        });
        const executeId = `execute-${stepNo}-${index}`;

        if (autoExecute) {
          emitTrace({
            id: executeId,
            phase: "EXECUTE",
            title: `执行 ${call.name}`,
            toolName: call.name,
            toolId: call.name,
            summary: `正在自动执行：${action.title}`,
            status: "RUNNING",
            step: stepNo,
          });
          let execution: AssistantAgentExecuteActionResult | null = null;
          let thrownMessage = "";
          try {
            execution = await deps.executeAction({
              action,
              user: params.user,
              projectId: params.projectId,
              runtime: params.runtime,
              args: parsed.args,
            });
          } catch (error) {
            if (controller.signal.aborted || isAssistantProviderAbortError(error)) {
              flushRecords(allEntries);
              return abortedResult();
            }
            thrownMessage = error instanceof Error ? error.message : "写操作执行失败";
          }
          if (controller.signal.aborted) {
            flushRecords(allEntries);
            return abortedResult();
          }

          const executedAction = execution?.action;
          const failureMessage = execution?.error
            || thrownMessage
            || (executedAction && executedAction.status !== "SUCCEEDED"
              ? (typeof executedAction.result?.message === "string" && executedAction.result.message.trim()
                ? executedAction.result.message.trim()
                : `工具状态：${executedAction.status}`)
              : "");

          if (executedAction && !failureMessage) {
            const resultMessage = typeof executedAction.result?.message === "string" && executedAction.result.message.trim()
              ? executedAction.result.message.trim()
              : executedAction.title;
            lastAction = executedAction;
            actions.push(executedAction);
            if (execution?.plan) lastPlan = execution.plan;
            blocks.push({ type: "action-result", action: executedAction });
            observations.push(resultMessage);
            recordByIndex.set(index, {
              ...baseRecord,
              ok: true,
              args: parsed.args,
              summary: resultMessage,
              actionId: executedAction.id,
              actionToolId: executedAction.toolId,
              actionStatus: executedAction.status,
            });
            emitTrace({
              id: executeId,
              phase: "EXECUTE",
              title: `执行 ${call.name}`,
              toolName: call.name,
              toolId: call.name,
              summary: resultMessage,
              status: "SUCCEEDED",
              step: stepNo,
            });

            // 多步计划推进：下一步需要人工确认时暂停，输出确认卡。
            if (execution?.nextAction) {
              const nextAction = execution.nextAction;
              lastAction = nextAction;
              actions.push(nextAction);
              if (execution.plan) lastPlan = execution.plan;
              blocks.push({ type: "action-proposal", action: nextAction });
              flushRecords(allEntries);
              emitTrace({
                id: `${executeId}-next`,
                phase: "EXECUTE",
                title: `等待确认 ${nextAction.toolId}`,
                toolName: nextAction.toolId,
                toolId: nextAction.toolId,
                summary: `后续步骤已生成操作预览，等待用户确认：${nextAction.title}`,
                status: "RUNNING",
                step: stepNo,
              });
              answer = `${resultMessage}\n\n${buildProposalAnswer(nextAction, execution.plan ?? lastPlan)}`;
              source = "AGENT";
              ensureStreamedAnswer(answer);
              return finish();
            }

            const enrichedResult = enrichExecutionResultFields(executedAction.toolId, executedAction.result);
            toolResultContents.set(index, truncateToolResult(JSON.stringify({
              ok: true,
              toolName: call.name,
              actionId: executedAction.id,
              actionStatus: executedAction.status,
              message: resultMessage,
              ...(Object.keys(enrichedResult).length > 0 ? { result: enrichedResult } : {}),
              hint: "写操作已执行成功。若还有其他步骤，请基于以上真实 ID/编号继续调用工具，或直接向用户总结结果。",
            })));
            continue;
          }

          // 执行失败：回喂错误让模型自我修正，或向用户说明。
          if (executedAction) {
            lastAction = executedAction;
            actions.push(executedAction);
            if (execution?.plan) lastPlan = execution.plan;
            blocks.push({ type: "action-result", action: executedAction });
          }
          const errorMessage = failureMessage || "写操作执行失败";
          recordByIndex.set(index, {
            ...baseRecord,
            ok: false,
            args: parsed.args,
            error: errorMessage,
            ...(executedAction ? {
              actionId: executedAction.id,
              actionToolId: executedAction.toolId,
              actionStatus: executedAction.status,
            } : {}),
          });
          emitTrace({
            id: executeId,
            phase: "EXECUTE",
            title: `执行 ${call.name}`,
            toolName: call.name,
            toolId: call.name,
            summary: `执行失败：${truncateText(errorMessage, 120)}`,
            status: "FAILED",
            step: stepNo,
          });
          toolResultContents.set(index, truncateToolResult(JSON.stringify({
            ok: false,
            toolName: call.name,
            ...(executedAction ? { actionId: executedAction.id, actionStatus: executedAction.status } : {}),
            error: errorMessage,
            hint: "执行失败。请核对参数或业务状态后决定是否重试；若无法解决，请向用户说明失败原因。",
          })));
          continue;
        }

        // ---- 需用户确认：创建多步计划（若同一轮还有后续写调用），暂停循环 ----------------
        const remainingWriteSteps: AssistantAgentPlanStepSeed[] = executedEntries
          .slice(execIndex + 1)
          .filter(({ call: nextCall }) => writeToolNames.has(nextCall.name))
          .flatMap(({ call: nextCall }) => {
            const nextParsed = parseToolArguments(nextCall.argumentsJson);
            if (!nextParsed.ok) return [];
            const descriptor = writeToolDescriptors.find((tool) => tool.name === nextCall.name);
            return [{
              toolId: nextCall.name,
              title: descriptor?.label || nextCall.name,
              args: nextParsed.args,
              command: "",
              dependsOn: [0],
            }];
          });
        let plan: AssistantAgentPlanView | undefined;
        let proposalAction = action;
        if (remainingWriteSteps.length > 0 && deps.createPlan) {
          try {
            const created = await deps.createPlan({
              user: params.user,
              projectId: params.projectId,
              runtime: params.runtime,
              title: "多步写操作计划",
              goal: params.message,
              firstAction: action,
              firstActionArgs: parsed.args,
              firstActionCommand: call.name,
              remainingSteps: remainingWriteSteps,
            });
            if (created) {
              plan = created.plan;
              proposalAction = created.action;
            }
          } catch {
            plan = undefined;
            proposalAction = action;
          }
        }
        if (controller.signal.aborted) {
          flushRecords(allEntries);
          return abortedResult();
        }
        lastAction = proposalAction;
        lastPlan = plan ?? lastPlan;
        actions.push(proposalAction);
        blocks.push({ type: "action-proposal", action: proposalAction });
        recordByIndex.set(index, {
          ...baseRecord,
          ok: true,
          args: parsed.args,
          summary: "等待用户确认",
          actionId: proposalAction.id,
          actionToolId: proposalAction.toolId,
          actionStatus: proposalAction.status,
        });
        flushRecords(allEntries);
        emitTrace({
          id: executeId,
          phase: "EXECUTE",
          title: `等待确认 ${call.name}`,
          toolName: call.name,
          toolId: call.name,
          summary: `操作预览已生成，等待用户确认：${proposalAction.title}`,
          status: "RUNNING",
          step: stepNo,
          details: [
            { label: "动作", value: proposalAction.title },
            { label: "风险等级", value: proposalAction.riskLevel },
          ],
        });
        answer = buildProposalAnswer(proposalAction, plan);
        source = "AGENT";
        ensureStreamedAnswer(answer);
        return finish();
      }

      // ---- 超过单步工具调用上限的调用：明确拒绝并回喂，保持 tool_calls 与 tool 消息配对 --------
      for (const { call, index } of skippedEntries) {
        const error = `超过单步最多 ${maxToolCallsPerStep} 个工具调用上限，本次未执行 ${call.name}；请减少每轮工具调用数量后重试。`;
        recordByIndex.set(index, {
          step: stepNo,
          id: call.id,
          name: call.name,
          kind: readToolNames.has(call.name) ? "READ" : writeToolNames.has(call.name) ? "WRITE" : "UNKNOWN",
          ok: false,
          argumentsJson: call.argumentsJson,
          error,
        });
        toolResultContents.set(index, JSON.stringify({
          ok: false,
          toolName: call.name,
          error,
          hint: "请在下一轮减少工具调用数量后重试。",
        }));
      }
      flushRecords(allEntries);

      // 按 assistant.tool_calls 原始顺序回填 role:"tool" 消息（每个 tool_call_id 必须有对应结果）。
      for (const { call, index } of allEntries) {
        const content = toolResultContents.get(index)
          ?? JSON.stringify({ ok: false, toolName: call.name, error: "工具未执行" });
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.name,
          content,
        });
      }
    }

    // ---- 达到最大推理步数：基于已执行动作/观察结果整理确定性回答 ---------------------
    const limitAnswer = buildStepLimitAnswer({ maxSteps, blocks, observations });
    answer = limitAnswer.answer;
    source = limitAnswer.source;
    emitTrace({
      id: "agent-step-limit",
      phase: "THINK",
      title: "达到最大推理步数",
      label: "达到最大推理步数",
      summary: `已达到最大推理步数（${maxSteps}），整理已有结果`,
      status: "FAILED",
      step: steps,
    });
    ensureStreamedAnswer(answer);
    return finish();
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    params.signal?.removeEventListener("abort", abortFromCaller);
  }
};
