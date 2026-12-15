import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAX_AGENT_STEPS,
  MAX_TOOL_CALLS_PER_STEP,
  runAssistantAgentLoop,
  type AssistantAgentActionView,
  type AssistantAgentLoopDeps,
  type AssistantAgentPlanView,
  type AssistantAgentToolDescriptor,
} from "@/lib/assistant-agent-loop";
import type { AssistantChatStreamEvent } from "@/lib/assistant-chat-stream";
import {
  type CallAssistantProviderWithToolsParams,
  type ProviderToolCall,
  type ProviderTurnResult,
} from "@/lib/assistant-provider-client";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

const runtime = {
  enabled: true,
  assistantName: "佳佳",
  temperature: 0.2,
  maxTokens: 1024,
  agentEnabled: true,
  agentEnabledToolIds: ["weekly.item.create", "risk.create", "risk.delete"],
  agentActionExpiryMinutes: 15,
  llmProvider: {
    id: "llm-1",
    providerKind: "LLM",
    providerType: "OPENAI_COMPATIBLE",
    name: "测试模型",
    baseUrl: "http://model.local/v1",
    model: "test-model",
    apiKey: "",
  },
} as unknown as AssistantRuntimeConfig;

const makeUser = (mode: "AUTO_APPROVE" | "REQUEST_APPROVAL" | "FULL_ACCESS" = "AUTO_APPROVE") => ({
  userId: "user-1",
  username: "tester",
  displayName: "测试员",
  assignedRoleNames: ["项目经理"],
  assistantAccessMode: mode,
} as unknown as AuthenticatedUser);

const readTools: AssistantAgentToolDescriptor[] = [
  { name: "read.gantt.tasks", kind: "READ", description: "查询甘特任务", parameters: { type: "object", properties: {} } },
  { name: "read.risks.query", kind: "READ", description: "查询风险", parameters: { type: "object", properties: {} } },
];

const writeTools: AssistantAgentToolDescriptor[] = [
  { name: "weekly.item.create", kind: "WRITE", description: "创建项目事项", parameters: { type: "object", properties: {} }, label: "新增项目事项", riskLevel: "MEDIUM" },
  { name: "risk.create", kind: "WRITE", description: "登记项目风险", parameters: { type: "object", properties: {} }, label: "登记项目风险", riskLevel: "MEDIUM" },
  { name: "risk.delete", kind: "WRITE", description: "删除项目风险", parameters: { type: "object", properties: {} }, label: "删除项目风险", riskLevel: "HIGH" },
];

const makeDeps = () => ({
  callProvider: vi.fn<AssistantAgentLoopDeps["callProvider"]>(),
  listReadTools: vi.fn<AssistantAgentLoopDeps["listReadTools"]>(async () => readTools),
  listWriteTools: vi.fn<AssistantAgentLoopDeps["listWriteTools"]>(async () => writeTools),
  executeReadTool: vi.fn<AssistantAgentLoopDeps["executeReadTool"]>(),
  proposeActionFromArgs: vi.fn<AssistantAgentLoopDeps["proposeActionFromArgs"]>(),
  executeAction: vi.fn<AssistantAgentLoopDeps["executeAction"]>(),
  createPlan: vi.fn<NonNullable<AssistantAgentLoopDeps["createPlan"]>>(),
  loadHistory: vi.fn<NonNullable<AssistantAgentLoopDeps["loadHistory"]>>(async () => []),
});

type Deps = ReturnType<typeof makeDeps>;

const toolCall = (id: string, name: string, args: Record<string, unknown> = {}): ProviderToolCall => ({
  id,
  name,
  argumentsJson: JSON.stringify(args),
});

const textTurn = (content: string, onDelta?: (delta: string) => void): ProviderTurnResult => {
  if (onDelta) onDelta(content);
  return { content, toolCalls: [], finishReason: "stop" };
};

const actionView = (overrides: Partial<AssistantAgentActionView> & { toolId: string }): AssistantAgentActionView => ({
  id: `action-${overrides.toolId}`,
  title: "操作",
  description: "操作说明",
  riskLevel: "MEDIUM",
  status: "PROPOSED",
  expiresAt: "2026-12-15T18:30:00.000Z",
  ...overrides,
});

const planView = (overrides: Partial<AssistantAgentPlanView> = {}): AssistantAgentPlanView => ({
  id: "plan-1",
  title: "多步写操作计划",
  goal: "执行多步写操作",
  status: "AWAITING_APPROVAL",
  currentStepIndex: 0,
  expiresAt: "2026-12-15T18:30:00.000Z",
  steps: [
    {
      id: "step-0",
      stepIndex: 0,
      toolId: "weekly.item.create",
      title: "新增项目事项",
      status: "PROPOSED",
      riskLevel: "MEDIUM",
      attemptCount: 0,
      maxAttempts: 1,
    },
    {
      id: "step-1",
      stepIndex: 1,
      toolId: "risk.create",
      title: "登记项目风险",
      status: "PENDING",
      riskLevel: "MEDIUM",
      attemptCount: 0,
      maxAttempts: 1,
    },
  ],
  ...overrides,
});

const run = async (deps: Deps, overrides: Partial<Parameters<typeof runAssistantAgentLoop>[0]> = {}) => {
  const events: AssistantChatStreamEvent[] = [];
  const traces: Array<{ phase: string; status: string; label?: string; toolName?: string; summary?: string }> = [];
  const result = await runAssistantAgentLoop({
    user: makeUser("AUTO_APPROVE"),
    projectId: "project-1",
    runtime,
    message: "把李工负责的延期任务登记成风险",
    systemPrompt: "你是佳佳。",
    history: [],
    emit: (event) => events.push(event),
    onTrace: (event) => traces.push(event),
    deps: deps as unknown as Partial<AssistantAgentLoopDeps>,
    ...overrides,
  });
  return { result, events, traces };
};

const providerCall = (deps: Deps, index: number) => deps.callProvider.mock.calls[index][0] as CallAssistantProviderWithToolsParams;

describe("assistant agent loop constants", () => {
  it("keeps the specification limits", () => {
    expect(MAX_AGENT_STEPS).toBe(6);
    expect(MAX_TOOL_CALLS_PER_STEP).toBe(4);
  });
});

describe("assistant agent loop - plain answers and tool dispatch", () => {
  it("answers a plain question in a single provider round with streamed answer_delta", async () => {
    const deps = makeDeps();
    deps.callProvider.mockImplementation(async (params) => {
      params.onDelta?.("项目当前有 ");
      params.onDelta?.("3 条延期任务。");
      return { content: "项目当前有 3 条延期任务。", toolCalls: [], finishReason: "stop" };
    });

    const { result, events, traces } = await run(deps);

    expect(deps.callProvider).toHaveBeenCalledTimes(1);
    expect(deps.executeReadTool).not.toHaveBeenCalled();
    expect(deps.proposeActionFromArgs).not.toHaveBeenCalled();
    expect(result.steps).toBe(1);
    expect(result.answer).toBe("项目当前有 3 条延期任务。");
    expect(result.streamedAnswer).toBe("项目当前有 3 条延期任务。");
    expect(result.source).toBe("MODEL");
    expect(result.blocks).toEqual([]);
    expect(result.toolCalls).toEqual([]);
    expect(result.aborted).toBeUndefined();

    // 流式增量在 provider 回调期间即推送，随后补发 THINK SUCCEEDED trace
    expect(events.map((event) => event.type)).toEqual(["trace", "answer_delta", "answer_delta", "trace"]);
    const deltas = events.filter((event) => event.type === "answer_delta").map((event) => (event as { delta: string }).delta);
    expect(deltas.join("")).toBe("项目当前有 3 条延期任务。");

    const firstTrace = events.find((event) => event.type === "trace") as { type: "trace"; event: Record<string, unknown> };
    expect(firstTrace.event).toMatchObject({ phase: "THINK", status: "RUNNING", label: "分析请求与规划工具" });
    expect(traces.some((event) => event.phase === "THINK" && event.status === "RUNNING" && event.label === "分析请求与规划工具")).toBe(true);

    // 下发给模型的工具定义：Read Tools + 有权限且启用的 Write Tools
    const call = providerCall(deps, 0);
    expect(call.tools?.map((tool) => tool.function.name)).toEqual([
      "read.gantt.tasks",
      "read.risks.query",
      "weekly.item.create",
      "risk.create",
      "risk.delete",
    ]);
    expect(call.tools?.[0]).toEqual({
      type: "function",
      function: { name: "read.gantt.tasks", description: "查询甘特任务", parameters: { type: "object", properties: {} } },
    });
    expect(call.messages[0].role).toBe("system");
    expect(call.messages[0].content).toContain("你是佳佳。");
    expect(call.messages[0].content).toContain("工具使用规则");
    expect(call.messages.at(-1)).toEqual({ role: "user", content: "把李工负责的延期任务登记成风险" });
  });

  it("runs Read -> Write -> final answer across rounds and feeds observations/results back", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockImplementationOnce(async (params) => {
        params.onDelta?.("我先查一下延期任务。");
        return {
          content: "我先查一下延期任务。",
          toolCalls: [toolCall("call-read-1", "read.gantt.tasks", { status: "DELAYED", ownerName: "李工" })],
          finishReason: "tool_calls",
        };
      })
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-write-1", "risk.create", { riskName: "接口联调延期" })],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已登记风险 Risk005「接口联调延期」，负责人李工。", params.onDelta));

    deps.executeReadTool.mockResolvedValue({
      ok: true,
      toolName: "read.gantt.tasks",
      data: { total: 1, hasMore: false, items: [{ id: "task-1", taskCode: "Task7", taskName: "接口联调", ownerName: "李工" }] },
      summary: "已读取 1 条延期任务：Task7 接口联调（李工）",
    });
    const proposed = actionView({
      id: "action-1",
      toolId: "risk.create",
      title: "登记项目风险",
      description: "创建风险「接口联调延期」",
      riskLevel: "MEDIUM",
    });
    deps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposed });
    const executed = actionView({
      id: "action-1",
      toolId: "risk.create",
      title: "登记项目风险",
      description: "创建风险「接口联调延期」",
      riskLevel: "MEDIUM",
      status: "SUCCEEDED",
      result: { message: "风险已创建", riskId: "risk-1", riskCode: "Risk005" },
    });
    deps.executeAction.mockResolvedValue({ action: executed });

    const { result, events, traces } = await run(deps);

    expect(deps.callProvider).toHaveBeenCalledTimes(3);
    expect(result.steps).toBe(3);
    expect(deps.executeReadTool).toHaveBeenCalledWith(expect.objectContaining({
      user: expect.objectContaining({ userId: "user-1" }),
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { status: "DELAYED", ownerName: "李工" },
    }));
    expect(deps.proposeActionFromArgs).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "risk.create",
      args: { riskName: "接口联调延期" },
      projectId: "project-1",
    }));
    expect(deps.executeAction).toHaveBeenCalledWith(expect.objectContaining({
      action: proposed,
      args: { riskName: "接口联调延期" },
    }));

    // 第二轮上下文：assistant(tool_calls) + role:"tool" 观察结果
    const round2 = providerCall(deps, 1).messages;
    const assistantToolMessage = round2.find((message) => message.role === "assistant" && message.tool_calls);
    expect(assistantToolMessage?.tool_calls?.[0]).toMatchObject({
      id: "call-read-1",
      type: "function",
      function: { name: "read.gantt.tasks" },
    });
    const readToolResult = round2.find((message) => message.role === "tool" && message.tool_call_id === "call-read-1");
    expect(readToolResult?.content).toContain("已读取 1 条延期任务：Task7 接口联调（李工）");
    expect(readToolResult?.content).toContain("task-1");

    // 第三轮上下文：执行结果（新 riskCode / riskId）作为 role:"tool" 回喂
    const round3 = providerCall(deps, 2).messages;
    const writeToolResult = round3.find((message) => message.role === "tool" && message.tool_call_id === "call-write-1");
    expect(writeToolResult?.content).toContain("Risk005");
    expect(writeToolResult?.content).toContain("risk-1");
    expect(writeToolResult?.content).toContain("已执行成功");

    // 工具调用轮次的过渡文字被 answer_reset 清空，最终回答只保留最终轮
    const answerEvents = events.filter((event) => event.type === "answer_delta" || event.type === "answer_reset");
    expect(answerEvents).toEqual([
      { type: "answer_delta", delta: "我先查一下延期任务。" },
      { type: "answer_reset" },
      { type: "answer_delta", delta: "已登记风险 Risk005「接口联调延期」，负责人李工。" },
    ]);

    expect(result.answer).toBe("已登记风险 Risk005「接口联调延期」，负责人李工。");
    expect(result.streamedAnswer).toBe(result.answer);
    expect(result.source).toBe("AGENT");
    expect(result.blocks).toEqual([{ type: "action-result", action: executed }]);
    expect(result.action).toEqual(executed);
    expect(result.actions.map((action) => action.id)).toEqual(["action-1"]);
    expect(result.toolCalls).toMatchObject([
      { step: 1, name: "read.gantt.tasks", kind: "READ", ok: true },
      { step: 2, name: "risk.create", kind: "WRITE", ok: true, actionId: "action-1", actionStatus: "SUCCEEDED" },
    ]);
    const observe = traces.find((event) => event.phase === "OBSERVE" && event.toolName === "read.gantt.tasks");
    expect(observe).toMatchObject({
      phase: "OBSERVE",
      toolName: "read.gantt.tasks",
      summary: "已读取 1 条延期任务：Task7 接口联调（李工）",
      status: "SUCCEEDED",
    });
    expect(traces.some((event) => event.phase === "EXECUTE" && event.toolName === "risk.create" && event.status === "SUCCEEDED")).toBe(true);
  });

  it("executes multiple Read Tools in parallel within one step", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [
          toolCall("call-r1", "read.gantt.tasks", { status: "DELAYED" }),
          toolCall("call-r2", "read.risks.query", { level: "高" }),
        ],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已汇总任务与风险。", params.onDelta));

    const resolvers: Array<() => void> = [];
    deps.executeReadTool.mockImplementation((params) => new Promise((resolve) => {
      resolvers.push(() => resolve({ ok: true, toolName: params.toolName, data: { from: params.toolName }, summary: `已读取 ${params.toolName}` }));
      if (resolvers.length === 2) resolvers.forEach((resolveCall) => resolveCall());
    }));

    const { result } = await run(deps);

    expect(deps.executeReadTool).toHaveBeenCalledTimes(2);
    expect(result.steps).toBe(2);
    expect(result.toolCalls.map((record) => record.name)).toEqual(["read.gantt.tasks", "read.risks.query"]);
    expect(result.answer).toBe("已汇总任务与风险。");

    const messages = providerCall(deps, 1).messages;
    const toolMessages = messages.filter((message) => message.role === "tool");
    expect(toolMessages.map((message) => message.tool_call_id)).toEqual(["call-r1", "call-r2"]);
  });

  it("feeds unknown tool calls back as errors instead of crashing", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-x", "matter.create", { title: "越权工具" })],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("当前系统不支持该操作，已改用白名单工具。", params.onDelta));

    const { result } = await run(deps);

    expect(deps.proposeActionFromArgs).not.toHaveBeenCalled();
    expect(deps.executeAction).not.toHaveBeenCalled();
    const messages = providerCall(deps, 1).messages;
    const toolMessage = messages.find((message) => message.role === "tool" && message.tool_call_id === "call-x");
    expect(toolMessage?.content).toContain("不支持的 Agent 工具");
    expect(result.answer).toBe("当前系统不支持该操作，已改用白名单工具。");
    expect(result.toolCalls[0]).toMatchObject({ name: "matter.create", kind: "UNKNOWN", ok: false });
  });
});

describe("assistant agent loop with real provider client (JSON_FALLBACK)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const encoder = new TextEncoder();
  const sseResponse = (chunks: string[]) => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });

  it("downgrades on HTTP 400, remembers JSON_FALLBACK for later rounds and executes parsed read calls", async () => {
    const deps = makeDeps();
    deps.executeReadTool.mockResolvedValue({
      ok: true,
      toolName: "read.gantt.tasks",
      data: { total: 1, items: [{ taskCode: "Task7" }] },
      summary: "已读取 1 条延期任务：Task7",
    });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        tools?: unknown[];
        messages: Array<{ role: string; content?: string }>;
      };
      if (body.tools) return new Response("tools are not supported", { status: 400 });
      const toolMessages = body.messages.filter((message) => message.role === "tool");
      if (toolMessages.length === 0) {
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"<tool_call>{\\"name\\":\\"read.gantt.tasks\\",\\"arguments\\":{\\"keyword\\":\\"延期\\"}}</tool_call>"}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"查询到 1 条延期任务 Task7。"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const loopDeps = {
      listReadTools: deps.listReadTools,
      listWriteTools: deps.listWriteTools,
      executeReadTool: deps.executeReadTool,
      proposeActionFromArgs: deps.proposeActionFromArgs,
      executeAction: deps.executeAction,
      createPlan: deps.createPlan,
      loadHistory: deps.loadHistory,
    };
    const { result } = await run(deps, { deps: loopDeps as unknown as Partial<AssistantAgentLoopDeps> });

    // 第 1 次原生 tools -> 400；第 2 次 JSON_FALLBACK 返回 <tool_call>；第 3 次（已记住降级）直接 JSON_FALLBACK 得最终回答
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const bodies = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).map((call) => JSON.parse(String(call[1].body)) as {
      tools?: unknown[];
      messages: Array<{ role: string; content?: string }>;
      stream?: boolean;
    });
    expect(bodies[0].tools).toHaveLength(5);
    expect(bodies[1].tools).toBeUndefined();
    expect(bodies[1].messages[0].content).toContain("工具调用格式约束");
    expect(bodies[2].tools).toBeUndefined();
    expect(bodies[2].messages[0].content).toContain("工具调用格式约束");
    expect(bodies[2].messages.some((message) => message.role === "tool" && message.content?.includes("Task7"))).toBe(true);

    expect(deps.executeReadTool).toHaveBeenCalledTimes(1);
    expect(deps.executeReadTool.mock.calls[0][0]).toMatchObject({
      toolName: "read.gantt.tasks",
      args: { keyword: "延期" },
    });
    expect(result.steps).toBe(2);
    expect(result.fallbackUsed).toBe(true);
    expect(result.answer).toBe("查询到 1 条延期任务 Task7。");
    expect(result.streamedAnswer).toBe("查询到 1 条延期任务 Task7。");
    expect(result.toolCalls).toMatchObject([{ name: "read.gantt.tasks", kind: "READ", ok: true }]);
    expect(result.trace.some((event) => event.phase === "OBSERVE" && event.toolName === "read.gantt.tasks")).toBe(true);
  });
});

describe("assistant agent loop - write validation, auto execution and confirmation", () => {
  it("feeds write validation errors back and lets the model self-correct args", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-w1", "risk.create", {})],
        finishReason: "tool_calls",
      })
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-w2", "risk.create", { riskName: "接口联调延期" })],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已登记风险「接口联调延期」。", params.onDelta));

    deps.proposeActionFromArgs
      .mockResolvedValueOnce({
        ok: false,
        validationErrors: ["工具参数缺少必填字段：riskName"],
        errorCode: "INVALID_ARGS",
      })
      .mockImplementationOnce(async ({ toolId, args }) => ({
        ok: true,
        action: actionView({ id: "action-2", toolId, title: "登记项目风险", description: "创建风险「接口联调延期」", args }),
      }));
    deps.executeAction.mockImplementation(async ({ action }) => ({
      action: { ...action, status: "SUCCEEDED", result: { message: "风险已创建", riskId: "risk-2", riskCode: "Risk006" } },
    }));

    const { result, traces } = await run(deps);

    expect(deps.callProvider).toHaveBeenCalledTimes(3);
    expect(deps.proposeActionFromArgs).toHaveBeenCalledTimes(2);
    expect(deps.proposeActionFromArgs.mock.calls[0][0]).toMatchObject({ toolId: "risk.create", args: {} });
    expect(deps.proposeActionFromArgs.mock.calls[1][0]).toMatchObject({ toolId: "risk.create", args: { riskName: "接口联调延期" } });
    expect(deps.executeAction).toHaveBeenCalledTimes(1);

    // 第二次调用模型时，错误已作为 role:"tool" 回喂
    const round2 = providerCall(deps, 1).messages;
    const errorToolMessage = round2.find((message) => message.role === "tool" && message.tool_call_id === "call-w1");
    expect(errorToolMessage?.content).toContain("工具参数缺少必填字段：riskName");
    expect(errorToolMessage?.content).toContain("修正参数后重试");
    expect(traces.some((event) => event.phase === "VALIDATE" && event.status === "FAILED" && event.toolName === "risk.create")).toBe(true);

    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].type).toBe("action-result");
    expect(result.answer).toBe("已登记风险「接口联调延期」。");
    expect(result.toolCalls).toMatchObject([
      { name: "risk.create", ok: false, error: "工具参数缺少必填字段：riskName" },
      { name: "risk.create", ok: true, actionStatus: "SUCCEEDED" },
    ]);
  });

  it("auto-executes MEDIUM actions under AUTO_APPROVE and feeds execution result (ids/codes) back", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-m1", "weekly.item.create", { title: "接口联调延期", owner: "李工" })],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已创建事项 Matter018「接口联调延期」。", params.onDelta));

    const proposed = actionView({
      id: "action-matter",
      toolId: "weekly.item.create",
      title: "新增项目事项",
      description: "创建事项「接口联调延期」，负责人 李工",
      riskLevel: "MEDIUM",
    });
    deps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposed });
    const executed = actionView({
      id: "action-matter",
      toolId: "weekly.item.create",
      title: "新增项目事项",
      description: "创建事项「接口联调延期」，负责人 李工",
      riskLevel: "MEDIUM",
      status: "SUCCEEDED",
      result: { message: "已创建 Matter018 接口联调延期", weeklyItemId: "weekly-1" },
    });
    deps.executeAction.mockResolvedValue({ action: executed });

    const { result } = await run(deps, { user: makeUser("AUTO_APPROVE") });

    expect(deps.executeAction).toHaveBeenCalledTimes(1);
    expect(deps.executeAction.mock.calls[0][0].action).toEqual(proposed);
    const round2 = providerCall(deps, 1).messages;
    const toolMessage = round2.find((message) => message.role === "tool" && message.tool_call_id === "call-m1");
    expect(toolMessage?.content).toContain("Matter018");
    expect(toolMessage?.content).toContain("weekly-1");
    // 执行结果仅含 message + weeklyItemId 时，回喂前补全从 message 解析出的 matterCode
    expect(toolMessage?.content).toContain('"matterCode":"Matter018"');
    expect(result.blocks).toEqual([{ type: "action-result", action: executed }]);
    expect(result.action).toEqual(executed);
    expect(result.source).toBe("AGENT");
    expect(result.answer).toBe("已创建事项 Matter018「接口联调延期」。");
  });

  it("auto-executes HIGH risk actions only under FULL_ACCESS", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [toolCall("call-del", "risk.delete", { riskId: "risk-1" })],
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已删除风险。", params.onDelta));
    deps.proposeActionFromArgs.mockResolvedValue({
      ok: true,
      action: actionView({ id: "action-del", toolId: "risk.delete", title: "删除项目风险", description: "删除风险「接口联调延期」", riskLevel: "HIGH" }),
    });
    const executed = actionView({
      id: "action-del",
      toolId: "risk.delete",
      title: "删除项目风险",
      description: "删除风险「接口联调延期」",
      riskLevel: "HIGH",
      status: "SUCCEEDED",
      result: { message: "风险已删除并重新编号", riskId: "risk-1" },
    });
    deps.executeAction.mockResolvedValue({ action: executed });

    const { result } = await run(deps, { user: makeUser("FULL_ACCESS") });

    expect(deps.executeAction).toHaveBeenCalledTimes(1);
    expect(result.blocks).toEqual([{ type: "action-result", action: executed }]);
    expect(result.answer).toBe("已删除风险。");
  });

  it("pauses with an action-proposal block under REQUEST_APPROVAL", async () => {
    const deps = makeDeps();
    deps.callProvider.mockResolvedValueOnce({
      content: "",
      toolCalls: [toolCall("call-p1", "risk.create", { riskName: "接口联调延期" })],
      finishReason: "tool_calls",
    });
    const proposed = actionView({
      id: "action-proposal-1",
      toolId: "risk.create",
      title: "登记项目风险",
      description: "创建风险「接口联调延期」，其余字段保持系统默认",
      riskLevel: "MEDIUM",
    });
    deps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposed });

    const { result, events } = await run(deps, { user: makeUser("REQUEST_APPROVAL") });

    expect(deps.callProvider).toHaveBeenCalledTimes(1);
    expect(deps.executeAction).not.toHaveBeenCalled();
    expect(result.steps).toBe(1);
    expect(result.blocks).toEqual([{ type: "action-proposal", action: proposed }]);
    expect(result.action).toEqual(proposed);
    expect(result.actions).toEqual([proposed]);
    expect(result.source).toBe("AGENT");
    expect(result.answer).toContain("登记项目风险");
    expect(result.answer).toContain("创建风险「接口联调延期」");
    expect(result.answer).toContain("请核对操作内容后确认执行");
    expect(result.answer).toContain("在确认前不会修改任何项目数据");
    // 暂停时整段解释作为 answer_delta 推送给前端
    const deltas = events.filter((event) => event.type === "answer_delta").map((event) => (event as { delta: string }).delta);
    expect(deltas.join("")).toBe(result.answer);
    // 未调用 executeAction，也不存在 action-result 块
    expect(result.blocks.some((block) => block.type === "action-result")).toBe(false);
  });

  it("pauses with a proposal for HIGH risk actions under AUTO_APPROVE", async () => {
    const deps = makeDeps();
    deps.callProvider.mockResolvedValueOnce({
      content: "",
      toolCalls: [toolCall("call-high", "risk.delete", { riskId: "risk-1" })],
      finishReason: "tool_calls",
    });
    const proposed = actionView({
      id: "action-high",
      toolId: "risk.delete",
      title: "删除项目风险",
      description: "删除风险「接口联调延期」",
      riskLevel: "HIGH",
    });
    deps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposed });

    const { result } = await run(deps, { user: makeUser("AUTO_APPROVE") });

    expect(deps.executeAction).not.toHaveBeenCalled();
    expect(result.blocks).toEqual([{ type: "action-proposal", action: proposed }]);
    expect(result.action).toEqual(proposed);
  });

  it("creates a multi-step plan when remaining dependent write calls follow a confirmation-gated action", async () => {
    const deps = makeDeps();
    deps.callProvider.mockResolvedValueOnce({
      content: "",
      toolCalls: [
        toolCall("call-step0", "weekly.item.create", { title: "接口联调延期", owner: "李工" }),
        toolCall("call-step1", "risk.create", { riskName: "接口联调延期" }),
      ],
      finishReason: "tool_calls",
    });
    const firstAction = actionView({
      id: "action-step0",
      toolId: "weekly.item.create",
      title: "新增项目事项",
      description: "创建事项「接口联调延期」，负责人 李工",
      riskLevel: "MEDIUM",
    });
    deps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: firstAction });
    const plan = planView();
    const planAction: AssistantAgentActionView = { ...firstAction, planId: "plan-1", planStepId: "step-0", plan };
    deps.createPlan.mockResolvedValue({ plan, action: planAction });

    const { result } = await run(deps, { user: makeUser("REQUEST_APPROVAL") });

    expect(deps.createPlan).toHaveBeenCalledTimes(1);
    expect(deps.createPlan.mock.calls[0][0]).toMatchObject({
      projectId: "project-1",
      firstAction,
      firstActionArgs: { title: "接口联调延期", owner: "李工" },
      remainingSteps: [
        {
          toolId: "risk.create",
          title: "登记项目风险",
          args: { riskName: "接口联调延期" },
          dependsOn: [0],
        },
      ],
    });
    expect(result.plan).toEqual(plan);
    expect(result.action).toEqual(planAction);
    expect(result.blocks).toEqual([{ type: "action-proposal", action: planAction }]);
    expect(result.answer).toContain("2 步计划");
    expect(result.answer).toContain("确认当前步骤后会按顺序推进后续步骤");
    expect(result.steps).toBe(1);
    expect(deps.executeAction).not.toHaveBeenCalled();
  });
});

describe("assistant agent loop - limits and aborts", () => {
  it("stops at MAX_AGENT_STEPS and returns a deterministic summary", async () => {
    const deps = makeDeps();
    let round = 0;
    deps.callProvider.mockImplementation(async () => {
      round += 1;
      return {
        content: "",
        toolCalls: [toolCall(`call-${round}`, "read.gantt.tasks", { keyword: `第${round}轮` })],
        finishReason: "tool_calls",
      };
    });
    deps.executeReadTool.mockImplementation(async (params) => ({
      ok: true,
      toolName: params.toolName,
      data: { keyword: params.args.keyword },
      summary: `读取完成：${params.args.keyword}`,
    }));

    const { result, traces } = await run(deps);

    expect(result.steps).toBe(MAX_AGENT_STEPS);
    expect(result.steps).toBe(6);
    expect(deps.callProvider).toHaveBeenCalledTimes(6);
    expect(deps.executeReadTool).toHaveBeenCalledTimes(6);
    expect(result.toolCalls).toHaveLength(6);
    expect(result.answer).toContain("最大推理步数");
    expect(result.answer).toContain("第6轮");
    expect(result.source).toBe("SYSTEM");
    expect(result.aborted).toBeUndefined();
    expect(traces.at(-1)).toMatchObject({ phase: "THINK", status: "FAILED", label: "达到最大推理步数" });
  });

  it("executes at most MAX_TOOL_CALLS_PER_STEP tools per step and rejects the rest", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: Array.from({ length: 6 }, (_, index) => toolCall(`call-${index}`, "read.gantt.tasks", { keyword: `k${index}` })),
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("已读取前 4 个查询结果。", params.onDelta));
    deps.executeReadTool.mockImplementation(async (params) => ({
      ok: true,
      toolName: params.toolName,
      data: {},
      summary: `已读取 ${params.args.keyword}`,
    }));

    const { result } = await run(deps);

    expect(MAX_TOOL_CALLS_PER_STEP).toBe(4);
    expect(deps.executeReadTool).toHaveBeenCalledTimes(4);
    expect(deps.executeReadTool.mock.calls.map(([params]) => params.args.keyword)).toEqual(["k0", "k1", "k2", "k3"]);
    expect(result.steps).toBe(2);
    expect(result.answer).toBe("已读取前 4 个查询结果。");

    const records = result.toolCalls;
    expect(records).toHaveLength(6);
    expect(records.slice(0, 4).every((record) => record.ok)).toBe(true);
    expect(records.slice(4).every((record) => record.ok === false && (record.error || "").includes("上限"))).toBe(true);

    // 被拒绝的 tool_calls 也必须有对应 tool 消息，保证下一轮请求的 tool_call_id 配对完整
    const round2Messages = providerCall(deps, 1).messages;
    const toolMessages = round2Messages.filter((message) => message.role === "tool");
    expect(toolMessages.map((message) => message.tool_call_id)).toEqual(["call-0", "call-1", "call-2", "call-3", "call-4", "call-5"]);
    expect(toolMessages[4].content).toContain("上限");
    expect(toolMessages[5].content).toContain("上限");
  });

  it("supports custom maxToolCallsPerStep override", async () => {
    const deps = makeDeps();
    deps.callProvider
      .mockResolvedValueOnce({
        content: "",
        toolCalls: Array.from({ length: 4 }, (_, index) => toolCall(`call-${index}`, "read.gantt.tasks", {})),
        finishReason: "tool_calls",
      })
      .mockImplementationOnce(async (params) => textTurn("完成。", params.onDelta));
    deps.executeReadTool.mockResolvedValue({ ok: true, summary: "ok" });

    const { result } = await run(deps, { maxToolCallsPerStep: 2 });

    expect(deps.executeReadTool).toHaveBeenCalledTimes(2);
    expect(result.toolCalls).toHaveLength(4);
    expect(result.toolCalls.filter((record) => record.ok)).toHaveLength(2);
  });

  it("returns an aborted result immediately when the caller signal is already aborted", async () => {
    const deps = makeDeps();
    const controller = new AbortController();
    controller.abort();

    const { result } = await run(deps, { signal: controller.signal });

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("caller");
    expect(result.steps).toBe(0);
    expect(deps.callProvider).not.toHaveBeenCalled();
    expect(result.answer).toBe("");
  });

  it("interrupts during a provider call and returns an identifiable aborted result", async () => {
    const deps = makeDeps();
    const controller = new AbortController();
    deps.callProvider.mockImplementation((params) => new Promise<ProviderTurnResult>((_resolve, reject) => {
      params.signal?.addEventListener("abort", () => {
        reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
      });
      setTimeout(() => controller.abort(), 10);
    }));

    const { result } = await run(deps, { signal: controller.signal });

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("caller");
    expect(result.steps).toBe(0);
    expect(result.answer).toBe("");
  });

  it("interrupts between steps when abort happens during Read Tool execution", async () => {
    const deps = makeDeps();
    const controller = new AbortController();
    deps.callProvider.mockResolvedValueOnce({
      content: "",
      toolCalls: [toolCall("call-r1", "read.gantt.tasks", {})],
      finishReason: "tool_calls",
    });
    deps.executeReadTool.mockImplementation(async () => {
      controller.abort();
      throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    });

    const { result } = await run(deps, { signal: controller.signal });

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("caller");
    expect(result.steps).toBe(1);
    expect(deps.callProvider).toHaveBeenCalledTimes(1);
  });

  it("aborts on total timeout with abortReason=timeout", async () => {
    const deps = makeDeps();
    deps.callProvider.mockImplementation((params) => new Promise<ProviderTurnResult>((_resolve, reject) => {
      params.signal?.addEventListener("abort", () => {
        reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
      });
    }));

    const { result } = await run(deps, { timeoutMs: 1_000 });

    expect(result.aborted).toBe(true);
    expect(result.abortReason).toBe("timeout");
    expect(deps.callProvider).toHaveBeenCalledTimes(1);
  }, 5_000);
});
