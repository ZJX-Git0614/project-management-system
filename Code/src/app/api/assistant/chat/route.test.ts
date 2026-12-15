import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const prisma = {
    assistantChatMessage: {
      create: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    assistantActionRun: {
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    assistantPlanRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    assistantAttachment: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  }
  const agentDeps = {
    callProvider: vi.fn(),
    listReadTools: vi.fn(),
    listWriteTools: vi.fn(),
    executeReadTool: vi.fn(),
    proposeActionFromArgs: vi.fn(),
    executeAction: vi.fn(),
    createPlan: vi.fn(),
    loadHistory: vi.fn(),
  }
  return {
    requireUser: vi.fn(),
    hasProjectAccess: vi.fn(),
    loadAssistantRuntimeConfig: vi.fn(),
    resolveProjectAssistantAction: vi.fn(),
    executeAssistantActionAndAdvancePlan: vi.fn(),
    serializeAssistantAction: vi.fn(),
    buildProjectAssistantContext: vi.fn(),
    buildProjectAssistantSummaryContext: vi.fn(),
    buildDatabaseAssistantAnswer: vi.fn(),
    callProjectAssistantModel: vi.fn(),
    planProjectAssistantQueryWithModel: vi.fn(),
    analyzeAssistantRequestWithModel: vi.fn(),
    queryRagLite: vi.fn(),
    agentDeps,
    prisma,
  }
})

vi.mock("@/lib/server-auth", () => ({ requireUser: mocks.requireUser }))
vi.mock("@/lib/project-access", () => ({ hasProjectAccess: mocks.hasProjectAccess }))
vi.mock("@/lib/assistant-settings", () => ({
  loadAssistantRuntimeConfig: mocks.loadAssistantRuntimeConfig,
  assistantModelSystemPrompt: vi.fn((runtime: { assistantName?: string }) =>
    `你是${runtime.assistantName || "佳佳"}（系统固定约束：身份、事实来源与操作确认规则）`),
  ASSISTANT_TOOL_CATALOG: [{
    id: "schedule.convert.file",
    attachments: { min: 1, max: 1, extensions: [".mpp", ".xml", ".xlsx"] },
  }],
}))
vi.mock("@/lib/assistant-actions", () => ({
  serializeAssistantAction: mocks.serializeAssistantAction,
}))
vi.mock("@/lib/assistant-plans", () => ({
  executeAssistantActionAndAdvancePlan: mocks.executeAssistantActionAndAdvancePlan,
  serializeAssistantPlan: vi.fn(),
}))
vi.mock("@/lib/project-assistant-agent", () => ({
  resolveProjectAssistantAction: mocks.resolveProjectAssistantAction,
}))
vi.mock("@/lib/project-assistant", () => ({
  buildProjectAssistantContext: mocks.buildProjectAssistantContext,
  buildProjectAssistantSummaryContext: mocks.buildProjectAssistantSummaryContext,
  formatProjectAssistantSummaryPrompt: vi.fn((summary: { project?: { name?: string }; counts?: { tasks?: number } } | null, options?: { readToolsEnabled?: boolean }) => (
    summary?.project
      ? `已授权项目轻量摘要（JSON ${JSON.stringify(summary).length} 字符）：${summary.project.name}；readToolsEnabled=${options?.readToolsEnabled === true}`
      : "当前未选择可访问的项目。"
  )),
  buildDatabaseAssistantAnswer: mocks.buildDatabaseAssistantAnswer,
}))
vi.mock("@/lib/project-assistant-model", () => ({
  callProjectAssistantModel: mocks.callProjectAssistantModel,
  planProjectAssistantQueryWithModel: mocks.planProjectAssistantQueryWithModel,
}))
vi.mock("@/lib/assistant-request-planner", () => ({
  analyzeAssistantRequestWithModel: mocks.analyzeAssistantRequestWithModel,
}))
vi.mock("@/lib/raglite-client", () => ({ queryRagLite: mocks.queryRagLite }))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))
vi.mock("@/lib/assistant-agent-engine", () => ({
  createDefaultAssistantAgentLoopDeps: () => mocks.agentDeps,
}))

const context = {
  generatedAt: "2026-07-24T00:00:00.000Z",
  user: { id: "user-1", username: "admin", displayName: "管理员" },
  portfolio: { total: 1, statuses: { 进行中: 1 }, projects: [] },
  project: { id: "project-1", name: "示例项目", code: "P001", statusLabel: "进行中" },
  members: [],
  progress: { total: 1, completed: 0, average: 60, overdue: 0, tasks: [{ code: "Task001" }] },
  weeklyItems: [],
  budget: { contractAmount: 0, total: 0, remaining: 0, profitTargetRate: 0, categories: [] },
  risks: [],
  documents: [],
  todos: [],
  recentOperations: [],
}

const summaryContext = {
  generatedAt: "2026-12-15T08:00:00.000Z",
  project: {
    id: "project-1",
    name: "示例项目",
    code: "P001",
    clientName: "客户A",
    status: "IN_PROGRESS",
    statusLabel: "进行中",
    startDate: "2026-01-01",
    expectedEndDate: "2026-12-31",
    deviceCount: 2,
  },
  counts: {
    members: 2,
    tasks: 1,
    overdueTasks: 0,
    incompleteMatters: 0,
    matters: 0,
    highRisks: 0,
    risks: 0,
    documents: 0,
    openTodos: 0,
    pendingApprovals: 0,
  },
  modules: { budget: false },
}

// 既有离线/单测场景：llmProvider 无 baseUrl -> auto 必须判为 legacy。
const legacyRuntime = {
  enabled: true,
  assistantName: "佳佳",
  welcomeMessage: "",
  personaPreset: "PROFESSIONAL",
  avatarPalette: "ICE",
  avatarStyle: "ROUNDED",
  temperature: 0.2,
  maxTokens: 1400,
  historyLimit: 8,
  historyRetentionDays: 90,
  retrievalEnabled: false,
  agentEnabled: false,
  agentEnabledToolIds: [],
  llmProvider: { id: "provider-1", name: "本地模型", model: "qwen3" },
  embeddingProvider: null,
}

// ReAct 场景：真实模型配置（含 baseUrl + model）且 Agent 已启用。
const reactRuntime = {
  ...legacyRuntime,
  agentEnabled: true,
  agentEnabledToolIds: ["weekly.item.create", "risk.create", "risk.create.batch", "schedule.convert.file"],
  llmProvider: {
    id: "provider-1",
    providerKind: "LLM",
    providerType: "OPENAI_COMPATIBLE",
    name: "本地模型",
    baseUrl: "http://model.local/v1",
    model: "qwen3",
    apiKey: "",
  },
}

const readTools = [
  { name: "read.gantt.tasks", kind: "READ", description: "查询甘特任务", parameters: { type: "object", properties: {} } },
  { name: "read.risks.query", kind: "READ", description: "查询风险", parameters: { type: "object", properties: {} } },
]

const writeTools = [
  { name: "weekly.item.create", kind: "WRITE", description: "创建项目事项", parameters: { type: "object", properties: {} }, label: "新增项目事项", riskLevel: "MEDIUM" },
  { name: "risk.create", kind: "WRITE", description: "登记项目风险", parameters: { type: "object", properties: {} }, label: "登记单条项目风险", riskLevel: "MEDIUM" },
  { name: "gantt.task.delete", kind: "WRITE", description: "删除甘特任务", parameters: { type: "object", properties: {} }, label: "删除甘特任务", riskLevel: "HIGH" },
]

type FakeProviderToolCall = { id: string; name: string; argumentsJson: string }
type FakeProviderTurn = { content: string; toolCalls: FakeProviderToolCall[]; finishReason: string | null }
type FakeProviderMessage = {
  role: "system" | "user" | "assistant" | "tool"
  content?: string | null
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>
  tool_call_id?: string
  name?: string
}
type FakeProviderCall = {
  messages: FakeProviderMessage[]
  tools?: unknown[]
  onDelta?: (delta: string) => void
}

const textTurn = (content: string, onDelta?: (delta: string) => void): FakeProviderTurn => {
  if (onDelta) onDelta(content)
  return { content, toolCalls: [], finishReason: "stop" }
}

const toolTurn = (calls: Array<{ id: string; name: string; args?: Record<string, unknown> }>): FakeProviderTurn => ({
  content: "",
  toolCalls: calls.map((call) => ({
    id: call.id,
    name: call.name,
    argumentsJson: JSON.stringify(call.args ?? {}),
  })),
  finishReason: "tool_calls",
})

type StreamEvent = {
  type: string
  event?: { id?: string; phase?: string; status?: string; title?: string; summary?: string; toolName?: string; label?: string; step?: number }
  delta?: string
  data?: Record<string, unknown>
  error?: string
}

const parseStreamEvents = async (response: Response): Promise<StreamEvent[]> => (
  (await response.text())
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as StreamEvent)
)

type ReactAgentTraceView = {
  engine?: string
  historySource?: string
  action?: { id: string; toolId: string; status: string }
  toolCalls?: Array<{ name: string; kind: string; ok: boolean; summary?: string; actionId?: string; actionStatus?: string }>
  actions?: Array<{ id: string; toolId: string; status: string }>
  plan?: { id: string; title?: string; status?: string; stepCount: number }
  decisionSummary?: string
  events: Array<{
    id: string
    phase: string
    status: string
    label?: string
    toolName?: string
    summary?: string
    step?: number
  }>
}

type ReactResultData = {
  answer: string
  source: string
  blocks: Array<{
    type: string
    action?: {
      id?: string
      toolId?: string
      title?: string
      status?: string
      riskLevel?: string
      planId?: string
      result?: Record<string, unknown>
    }
  }>
  assistantMessage: {
    id: string
    trace: {
      agent: ReactAgentTraceView
      intent?: string
    }
  }
}

const request = (message: string, attachmentIds: string[] = []) => new Request("http://localhost/api/assistant/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message, projectId: "project-1", history: [], attachmentIds }),
}) as never

const requestWith = (
  body: Record<string, unknown>,
  headers: Record<string, string> = { "Content-Type": "application/json" },
  signal?: AbortSignal,
) => new Request("http://localhost/api/assistant/chat", {
  method: "POST",
  headers,
  body: JSON.stringify({ projectId: "project-1", history: [], attachmentIds: [], ...body }),
  ...(signal ? { signal } : {}),
}) as never

const streamRequest = (message: string) => new Request("http://localhost/api/assistant/chat", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "application/x-ndjson",
  },
  body: JSON.stringify({ message, projectId: "project-1", history: [], attachmentIds: [] }),
}) as never

describe("POST /api/assistant/chat", () => {
  afterEach(() => {
    delete process.env.ASSISTANT_AGENT_ENGINE_MODE
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireUser.mockResolvedValue({
      userId: "user-1",
      username: "admin",
      displayName: "管理员",
      assignedRoleNames: ["管理员"],
      assistantAccessMode: "REQUEST_APPROVAL",
    })
    mocks.hasProjectAccess.mockResolvedValue(true)
    mocks.loadAssistantRuntimeConfig.mockResolvedValue(legacyRuntime)
    mocks.resolveProjectAssistantAction.mockResolvedValue({
      action: null,
      trace: { requested: false, outcome: "NO_ACTION", steps: [] },
    })
    mocks.planProjectAssistantQueryWithModel.mockResolvedValue(null)
    mocks.analyzeAssistantRequestWithModel.mockImplementation(async ({ baseContract }) => baseContract)
    mocks.buildProjectAssistantContext.mockResolvedValue(context)
    mocks.buildProjectAssistantSummaryContext.mockResolvedValue(summaryContext)
    mocks.callProjectAssistantModel.mockResolvedValue(null)
    mocks.queryRagLite.mockResolvedValue(null)
    mocks.prisma.assistantAttachment.findMany.mockResolvedValue([])
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([])
    mocks.prisma.assistantChatMessage.deleteMany.mockResolvedValue({ count: 0 })
    mocks.prisma.assistantActionRun.findMany.mockResolvedValue([])
    mocks.prisma.assistantActionRun.deleteMany.mockResolvedValue({ count: 0 })
    mocks.prisma.assistantPlanRun.findMany.mockResolvedValue([])
    mocks.prisma.assistantPlanRun.deleteMany.mockResolvedValue({ count: 0 })
    mocks.prisma.assistantActionRun.findFirst.mockResolvedValue(null)
    mocks.prisma.assistantActionRun.updateMany.mockResolvedValue({ count: 0 })
    mocks.prisma.assistantChatMessage.create.mockImplementation(async ({ data }) => ({
      id: `message-${data.role}`,
      role: data.role,
      content: data.content,
      source: data.source || "",
      trace: data.trace || "{}",
      blocks: data.blocks || "[]",
      createdAt: new Date("2026-07-24T00:00:00.000Z"),
    }))
    mocks.prisma.$transaction.mockImplementation(async (callback) => callback(mocks.prisma))
    // ReAct 默认依赖替身（仅在 auto + 模型可用 / react 模式下被循环调用）。
    mocks.agentDeps.callProvider.mockReset()
    mocks.agentDeps.listReadTools.mockReset().mockResolvedValue(readTools)
    mocks.agentDeps.listWriteTools.mockReset().mockResolvedValue(writeTools)
    mocks.agentDeps.executeReadTool.mockReset()
    mocks.agentDeps.proposeActionFromArgs.mockReset()
    mocks.agentDeps.executeAction.mockReset()
    mocks.agentDeps.createPlan.mockReset().mockResolvedValue(null)
    mocks.agentDeps.loadHistory.mockReset().mockResolvedValue([])
    mocks.agentDeps.callProvider.mockResolvedValue(textTurn("默认回答"))
  })

  it("returns the assistant identity instead of project status when the model misbehaves", async () => {
    const { POST } = await import("./route")
    const response = await POST(request("你是谁？"))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data.answer).toContain("我是佳佳")
    expect(payload.data.answer).not.toContain("示例项目")
    expect(payload.data.answer).not.toContain("进行中")
    expect(payload.data.source).toBe("SYSTEM")
    expect(payload.data.assistantMessage.trace.intent).toBe("助手身份")
    expect(mocks.planProjectAssistantQueryWithModel).not.toHaveBeenCalled()
    expect(mocks.queryRagLite).not.toHaveBeenCalled()
    expect(mocks.callProjectAssistantModel).toHaveBeenCalledWith(expect.objectContaining({
      intent: expect.objectContaining({ identityOnly: true, domains: ["IDENTITY"] }),
    }))
  })

  it("streams real processing events, answer content, and the persisted result", async () => {
    mocks.callProjectAssistantModel.mockResolvedValue("已根据当前项目数据完成分析。")
    const { POST } = await import("./route")

    const response = await POST(streamRequest("分析当前项目进度"))
    const events = (await response.text())
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { type: string; event?: { phase?: string; status?: string }; delta?: string })

    expect(response.headers.get("content-type")).toContain("application/x-ndjson")
    expect(response.headers.get("content-encoding")).toBe("identity")
    expect(events.some((event) => event.type === "trace" && event.event?.phase === "UNDERSTAND" && event.event.status === "RUNNING")).toBe(true)
    expect(events.some((event) => event.type === "trace" && event.event?.phase === "OBSERVE" && event.event.status === "SUCCEEDED")).toBe(true)
    expect(events.some((event) => event.type === "answer_delta" && event.delta?.includes("完成分析"))).toBe(true)
    expect(events.at(-1)?.type).toBe("result")
  })

  it("uses the domain agent resolution without asking the answer model to perform actions", async () => {
    mocks.resolveProjectAssistantAction.mockResolvedValue({
      action: {
        id: "action-1",
        toolId: "weekly.status.update",
        title: "更新项目事项",
        description: "Matter007 更新为进行中",
        riskLevel: "MEDIUM",
        status: "PROPOSED",
        expiresAt: "2026-07-28T00:00:00.000Z",
      },
      trace: {
        requested: true,
        outcome: "ACTION_READY",
        toolId: "weekly.status.update",
        steps: [{ stage: "PLAN_VALIDATION", outcome: "MATCHED", toolId: "weekly.status.update" }],
      },
    })

    const { POST } = await import("./route")
    const response = await POST(request("把第七个事项推进到百分之三十五并设为处理中"))

    expect(response.status).toBe(200)
    expect(mocks.resolveProjectAssistantAction).toHaveBeenCalledWith(expect.objectContaining({
      message: "把第七个事项推进到百分之三十五并设为处理中",
    }))
    expect(mocks.callProjectAssistantModel).not.toHaveBeenCalled()
  })

  it("passes the current attachment IDs to deterministic agent actions", async () => {
    const extraction = {
      content: "任务清单",
      structuredJson: JSON.stringify({ format: "md", sections: [], metadata: {}, truncated: false }),
      diagnosticsJson: "[]",
    }
    mocks.prisma.assistantAttachment.findMany.mockResolvedValue([
      { id: "attachment-1", originalName: "计划一.md", extraction },
      { id: "attachment-2", originalName: "计划二.xlsx", extraction },
    ])
    mocks.resolveProjectAssistantAction.mockResolvedValue({
      action: {
        id: "action-merge",
        toolId: "schedule.merge.files",
        title: "合并进度计划文件",
        description: "合并两个文件",
        riskLevel: "LOW",
        status: "PROPOSED",
        expiresAt: "2026-07-28T00:00:00.000Z",
      },
      trace: { requested: true, outcome: "ACTION_READY", toolId: "schedule.merge.files", steps: [] },
    })

    const { POST } = await import("./route")
    const response = await POST(request("合并这两个进度计划并生成可导入 Excel", ["attachment-1", "attachment-2"]))

    expect(response.status).toBe(200)
    expect(mocks.resolveProjectAssistantAction).toHaveBeenCalledWith(expect.objectContaining({
      attachmentIds: ["attachment-1", "attachment-2"],
    }))
    expect(mocks.callProjectAssistantModel).not.toHaveBeenCalled()
  })

  it("uses the local manual for system operation questions", async () => {
    const { POST } = await import("./route")
    const response = await POST(request("怎么把 Task2 变成上一条任务的子任务？"))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data.answer).toContain("层级下移")
    expect(payload.data.source).toBe("SYSTEM")
    expect(mocks.callProjectAssistantModel).toHaveBeenCalledWith(expect.objectContaining({
      manualContext: expect.stringContaining("上一条同级任务"),
    }))
  })

  it("answers the exact MPP conversion capability question from server capabilities", async () => {
    mocks.loadAssistantRuntimeConfig.mockResolvedValue({
      ...(await mocks.loadAssistantRuntimeConfig()),
      agentEnabled: true,
      agentEnabledToolIds: ["schedule.convert.file"],
    })

    const { POST } = await import("./route")
    const response = await POST(request("我给你一个mpp文件，你能帮我按照系统的甘特任务格式输出文件吗"))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data.source).toBe("SYSTEM")
    expect(payload.data.answer).toContain("请上传一个 MPP")
    expect(payload.data.answer).not.toContain("不支持解析 mpp")
    expect(mocks.resolveProjectAssistantAction).toHaveBeenCalledWith(expect.objectContaining({
      allowModelPlanning: false,
    }))
    expect(payload.data.assistantMessage.trace.evidence).toContainEqual(expect.objectContaining({
      source: "佳佳服务端能力目录",
    }))
    expect(mocks.callProjectAssistantModel).not.toHaveBeenCalled()
  })

  it("auto executes medium-risk actions in auto-approve mode", async () => {
    mocks.requireUser.mockResolvedValue({
      userId: "user-1",
      username: "admin",
      displayName: "管理员",
      assignedRoleNames: ["管理员"],
      assistantAccessMode: "AUTO_APPROVE",
    })
    const proposal = {
      id: "action-1",
      toolId: "weekly.status.update",
      title: "更新项目事项",
      description: "Matter007 更新为进行中",
      riskLevel: "MEDIUM",
      status: "PROPOSED",
      expiresAt: "2026-07-29T00:00:00.000Z",
    }
    const rawAction = { id: "action-1", userId: "user-1", status: "PROPOSED" }
    const result = {
      ...proposal,
      status: "SUCCEEDED",
      result: { message: "事项状态已更新" },
    }
    mocks.resolveProjectAssistantAction.mockResolvedValue({
      action: proposal,
      trace: { requested: true, outcome: "ACTION_READY", toolId: proposal.toolId, steps: [] },
    })
    mocks.prisma.assistantActionRun.findFirst.mockResolvedValue(rawAction)
    mocks.executeAssistantActionAndAdvancePlan.mockResolvedValue({ action: result })

    const { POST } = await import("./route")
    const response = await POST(request("将 Matter007 更新为进行中，当前进度 35%"))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.executeAssistantActionAndAdvancePlan).toHaveBeenCalledWith(rawAction, expect.objectContaining({ userId: "user-1" }))
    expect(payload.data.answer).toContain("已执行")
    expect(payload.data.assistantMessage.blocks[0]).toMatchObject({
      type: "action-result",
      action: { status: "SUCCEEDED" },
    })
  })

  it("rejects non-members with 403 before reading project context or planning actions", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false)
    const { POST } = await import("./route")

    const response = await POST(request("分析当前项目进度"))
    const payload = await response.json()

    expect(response.status).toBe(403)
    expect(payload.error).toBe("权限不足")
    expect(mocks.hasProjectAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "project-1",
    )
    expect(mocks.buildProjectAssistantContext).not.toHaveBeenCalled()
    expect(mocks.resolveProjectAssistantAction).not.toHaveBeenCalled()
    expect(mocks.callProjectAssistantModel).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantChatMessage.create).not.toHaveBeenCalled()
  })

  it("rejects non-members with 403 on GET history before any database query", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false)
    const { GET } = await import("./route")

    const response = await GET(
      new Request("http://localhost/api/assistant/chat?projectId=project-1") as never,
    )

    expect(response.status).toBe(403)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it("serves GET history suggestions from the lightweight summary without deleteMany or heavy context/CPM", async () => {
    const { GET } = await import("./route")

    const response = await GET(
      new Request("http://localhost/api/assistant/chat?projectId=project-1") as never,
    )
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.buildProjectAssistantSummaryContext).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "project-1",
    )
    expect(mocks.buildProjectAssistantContext).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantChatMessage.deleteMany).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantActionRun.deleteMany).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantPlanRun.deleteMany).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantChatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: "user-1", projectId: "project-1" },
    }))
    expect(payload.data.messages).toEqual([])
    expect(payload.data.suggestions).toHaveLength(4)
    expect(payload.data.suggestions[0]).toMatch(/任务|计划|关键路径/)
  })

  it("does not run cleanup or build a summary when GET is called without a project", async () => {
    const { GET } = await import("./route")

    const response = await GET(
      new Request("http://localhost/api/assistant/chat") as never,
    )
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.hasProjectAccess).not.toHaveBeenCalled()
    expect(mocks.buildProjectAssistantSummaryContext).not.toHaveBeenCalled()
    expect(mocks.buildProjectAssistantContext).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.assistantChatMessage.deleteMany).not.toHaveBeenCalled()
    expect(payload.data.suggestions).toHaveLength(4)
    expect(payload.data.suggestions.join("\n")).toMatch(/项目|待办/)
  })

  it("finishes a filtered export only after the file and requested report are both verified", async () => {
    mocks.requireUser.mockResolvedValue({
      userId: "user-1",
      username: "admin",
      displayName: "管理员",
      assignedRoleNames: ["管理员"],
      assistantAccessMode: "AUTO_APPROVE",
    })
    const proposal = {
      id: "action-export",
      toolId: "project.export",
      title: "导出任务进度",
      description: "仅导出前端任务并生成进度报告",
      riskLevel: "LOW",
      status: "PROPOSED",
      expiresAt: "2026-08-03T00:00:00.000Z",
    }
    const completed = {
      ...proposal,
      status: "SUCCEEDED",
      result: {
        message: "导出文件和进度报告已生成",
        downloadUrl: "/api/assistant/actions/action-export/download",
        matchedRowCount: 12,
        progressReport: {
          total: 12,
          completed: 4,
          inProgress: 6,
          notStarted: 2,
          overdue: 1,
          averageProgress: 55.5,
          categoryBreakdown: [{ category: "前端开发", total: 12, averageProgress: 55.5 }],
          summary: "共 12 项，已完成 4 项、进行中 6 项、未开始 2 项，平均进度 55.5%，逾期未完成 1 项。",
        },
        includesProgressReport: true,
        workbookSheets: ["项目进度", "进度总结"],
      },
    }
    mocks.resolveProjectAssistantAction.mockResolvedValue({
      action: proposal,
      trace: {
        requested: true,
        outcome: "ACTION_READY",
        toolId: "project.export",
        objective: "导出前端任务并生成进度报告",
        constraints: ["任务类别包含“前端”", "附带进度总结报告"],
        observation: {
          exportType: "gantt",
          totalRows: 460,
          matchedRows: 12,
          appliedFilters: ["任务类别包含“前端”", "附带进度总结报告"],
        },
        toolArgs: {
          exportType: "gantt",
          taskCategoryKeywords: ["前端"],
          includeProgressReport: true,
        },
        steps: [],
      },
    })
    mocks.prisma.assistantActionRun.findFirst.mockResolvedValue({ id: proposal.id, userId: "user-1", status: "PROPOSED" })
    mocks.executeAssistantActionAndAdvancePlan.mockResolvedValue({ action: completed })

    const { POST } = await import("./route")
    const response = await POST(request("帮我导出所有的前端任务，并且对当前前端任务进度总结出一份报告"))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data.answer).toContain("已完成你的全部 2 项要求")
    expect(payload.data.answer).toContain("任务进度总结")
    expect(payload.data.answer).toContain("共 12 条记录")
    expect(payload.data.assistantMessage.trace.agent.goalVerification).toMatchObject({
      allRequiredPassed: true,
      completedObjectives: 2,
      requiredObjectives: 2,
    })
    expect(payload.data.assistantMessage.trace.agent.events.map((event: { phase: string }) => event.phase)).toEqual([
      "UNDERSTAND",
      "OBSERVE",
      "PLAN",
      "VALIDATE",
      "EXECUTE",
      "VERIFY",
      "SYNTHESIZE",
    ])
  })

  describe("ReAct agent engine wiring (P2.5/P2.6)", () => {
    it("auto mode with a configured model answers a simple question in exactly one provider call with streaming trace", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const captured: FakeProviderCall[] = []
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        captured.push(call)
        return textTurn("当前项目整体进度 60%，状态正常。", call.onDelta)
      })

      const { POST } = await import("./route")
      const response = await POST(streamRequest("分析当前项目进度"))
      const events = await parseStreamEvents(response)
      const last = events.at(-1)
      const result = last?.data as unknown as ReactResultData

      expect(response.headers.get("content-type")).toContain("application/x-ndjson")
      expect(events.some((event) => event.type === "trace"
        && event.event?.phase === "UNDERSTAND" && event.event.status === "RUNNING")).toBe(true)
      expect(events.some((event) => event.type === "trace"
        && event.event?.phase === "THINK" && event.event.status === "RUNNING"
        && event.event.label === "分析请求与规划工具")).toBe(true)
      expect(events.some((event) => event.type === "trace"
        && event.event?.phase === "THINK" && event.event.status === "SUCCEEDED")).toBe(true)
      expect(events.some((event) => event.type === "trace"
        && event.event?.phase === "VERIFY" && event.event.status === "SUCCEEDED")).toBe(true)
      expect(events.some((event) => event.type === "answer_delta" && event.delta?.includes("60%"))).toBe(true)
      expect(last?.type).toBe("result")
      expect(result.answer).toBe("当前项目整体进度 60%，状态正常。")
      expect(result.source).toBe("MODEL")

      // 简单问答仅 1 次 provider 调用，不得触达旧引擎的串行模型调用/全量上下文
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(1)
      expect(mocks.agentDeps.loadHistory).not.toHaveBeenCalled()
      expect(mocks.resolveProjectAssistantAction).not.toHaveBeenCalled()
      expect(mocks.planProjectAssistantQueryWithModel).not.toHaveBeenCalled()
      expect(mocks.callProjectAssistantModel).not.toHaveBeenCalled()
      expect(mocks.analyzeAssistantRequestWithModel).not.toHaveBeenCalled()
      expect(mocks.buildProjectAssistantContext).not.toHaveBeenCalled()
      expect(mocks.buildProjectAssistantSummaryContext).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1" }),
        "project-1",
      )
      expect(mocks.prisma.assistantActionRun.update).not.toHaveBeenCalled()

      // systemPrompt = 固定约束 + 轻量项目摘要（<2KB 摘要提示）+ AGENT_TOOL_GUIDANCE
      const systemMessage = captured[0]?.messages.find((message) => message.role === "system")
      expect(systemMessage?.content).toContain("系统固定约束")
      expect(systemMessage?.content).toContain("示例项目")
      expect(systemMessage?.content).toContain("readToolsEnabled=true")
      expect(systemMessage?.content).toContain("【工具使用规则】")
      expect(captured[0]?.messages.at(-1)).toMatchObject({ role: "user", content: "分析当前项目进度" })
      // 2 个 Read Tools + 3 个有权限且启用的 Write Tools 一并下发给模型
      expect(captured[0]?.tools?.length).toBe(5)

      // 入库 trace 含 loop 的 THINK 事件与字段（label/step），供前端渲染
      const agentTrace = result.assistantMessage.trace.agent
      expect(agentTrace.engine).toBe("react")
      expect(agentTrace.historySource).toBe("none")
      expect(agentTrace.events.map((event) => event.phase)).toEqual(["UNDERSTAND", "THINK", "VERIFY", "SYNTHESIZE"])
      expect(agentTrace.events.find((event) => event.phase === "THINK")).toMatchObject({
        label: "分析请求与规划工具",
        step: 1,
      })
    })

    it("runs a Read -> Write composite request: observes real tasks then auto-executes the write under AUTO_APPROVE and returns action-result", async () => {
      mocks.requireUser.mockResolvedValue({
        userId: "user-1",
        username: "admin",
        displayName: "管理员",
        assignedRoleNames: ["管理员"],
        assistantAccessMode: "AUTO_APPROVE",
      })
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const providerMessages: FakeProviderMessage[][] = []
      let callIndex = 0
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        providerMessages.push(call.messages)
        callIndex += 1
        if (callIndex === 1) {
          return toolTurn([{ id: "call-read-1", name: "read.gantt.tasks", args: { ownerName: "李工", status: "DELAYED" } }])
        }
        if (callIndex === 2) {
          return toolTurn([{
            id: "call-write-1",
            name: "risk.create",
            args: { riskName: "供应商交付延期", level: "高", owner: "李工", mitigationPlan: "每日跟踪交付" },
          }])
        }
        return textTurn("已为李工负责的延期任务 Task2.1 登记风险 Risk003「供应商交付延期」，并已自动执行。", call.onDelta)
      })
      mocks.agentDeps.executeReadTool.mockResolvedValue({
        ok: true,
        toolName: "read.gantt.tasks",
        summary: "查到 1 条李工负责的延期任务：Task2.1",
        data: { total: 1, hasMore: false, items: [{ taskCode: "Task2.1", taskName: "接口联调", ownerName: "李工", progress: 40 }] },
      })
      const proposal = {
        id: "action-risk-1",
        toolId: "risk.create",
        title: "登记单条项目风险",
        description: "供应商交付延期",
        riskLevel: "MEDIUM",
        status: "PROPOSED",
        expiresAt: "2026-12-15T18:30:00.000Z",
      }
      mocks.agentDeps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposal })
      mocks.agentDeps.executeAction.mockResolvedValue({
        action: {
          ...proposal,
          status: "SUCCEEDED",
          result: { message: "已登记风险 Risk003「供应商交付延期」", riskId: "risk-3", riskCode: "Risk003" },
        },
      })

      const { POST } = await import("./route")
      const response = await POST(request("查出李工负责的延期任务，并登记一条风险：供应商交付延期"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(payload.data.answer).toContain("Risk003")
      expect(payload.data.source).toBe("AGENT")
      expect(payload.data.blocks[0]).toMatchObject({
        type: "action-result",
        action: { id: "action-risk-1", status: "SUCCEEDED", toolId: "risk.create" },
      })
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(3)
      expect(mocks.buildProjectAssistantContext).not.toHaveBeenCalled()
      expect(mocks.agentDeps.executeReadTool).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "project-1",
        toolName: "read.gantt.tasks",
        args: { ownerName: "李工", status: "DELAYED" },
      }))
      expect(mocks.agentDeps.proposeActionFromArgs).toHaveBeenCalledWith(expect.objectContaining({
        projectId: "project-1",
        toolId: "risk.create",
        args: {
          riskName: "供应商交付延期",
          level: "高",
          owner: "李工",
          mitigationPlan: "每日跟踪交付",
        },
      }))
      expect(mocks.agentDeps.executeAction).toHaveBeenCalledTimes(1)

      // 第 2 轮上下文已带 Read Tool 的真实 Task2.1 observation；第 3 轮已带自动执行结果 Risk003
      const secondRoundTool = providerMessages[1].find((message) => message.role === "tool")
      expect(secondRoundTool?.content).toContain("Task2.1")
      const thirdRoundTool = providerMessages[2].filter((message) => message.role === "tool").at(-1)
      expect(thirdRoundTool?.content).toContain("Risk003")
      expect(thirdRoundTool?.content).toContain("riskCode")

      // loop 的 THINK/OBSERVE/VALIDATE/EXECUTE 事件全部进入入库 trace
      const events = payload.data.assistantMessage.trace.agent.events
      expect(events.map((event) => event.phase)).toEqual([
        "UNDERSTAND",
        "THINK",
        "OBSERVE",
        "THINK",
        "VALIDATE",
        "EXECUTE",
        "THINK",
        "VERIFY",
        "SYNTHESIZE",
      ])
      expect(events.find((event) => event.phase === "OBSERVE")).toMatchObject({
        toolName: "read.gantt.tasks",
        status: "SUCCEEDED",
      })
      expect(events.find((event) => event.phase === "VALIDATE")).toMatchObject({
        toolName: "risk.create",
        status: "SUCCEEDED",
      })
      expect(events.find((event) => event.phase === "EXECUTE")).toMatchObject({
        toolName: "risk.create",
        status: "SUCCEEDED",
      })
      expect(payload.data.assistantMessage.trace.agent.toolCalls).toEqual([
        expect.objectContaining({ name: "read.gantt.tasks", kind: "READ", ok: true }),
        expect.objectContaining({ name: "risk.create", kind: "WRITE", ok: true, actionId: "action-risk-1", actionStatus: "SUCCEEDED" }),
      ])

      // 动作落库消息关联 messageId（供历史摘要与确认路由回写）
      expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
        where: { id: "action-risk-1" },
        data: { messageId: "message-assistant" },
      })
    })

    it("pauses under REQUEST_APPROVAL after Read -> Write and returns an action-proposal block without executing", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      let callIndex = 0
      mocks.agentDeps.callProvider.mockImplementation(async () => {
        callIndex += 1
        if (callIndex === 1) {
          return toolTurn([{ id: "call-read-2", name: "read.gantt.tasks", args: { ownerName: "李工", status: "DELAYED" } }])
        }
        return toolTurn([{
          id: "call-write-2",
          name: "risk.create",
          args: { riskName: "供应商交付延期", level: "高", owner: "李工" },
        }])
      })
      mocks.agentDeps.executeReadTool.mockResolvedValue({
        ok: true,
        toolName: "read.gantt.tasks",
        summary: "查到 1 条李工负责的延期任务：Task2.1",
        data: { total: 1, hasMore: false, items: [{ taskCode: "Task2.1", taskName: "接口联调", ownerName: "李工", progress: 40 }] },
      })
      const proposal = {
        id: "action-risk-2",
        toolId: "risk.create",
        title: "登记单条项目风险",
        description: "供应商交付延期",
        riskLevel: "MEDIUM",
        status: "PROPOSED",
        expiresAt: "2026-12-15T18:30:00.000Z",
      }
      mocks.agentDeps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposal })

      const { POST } = await import("./route")
      const response = await POST(request("查出李工负责的延期任务，并登记一条风险：供应商交付延期"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(payload.data.source).toBe("AGENT")
      expect(payload.data.blocks[0]).toMatchObject({
        type: "action-proposal",
        action: { id: "action-risk-2", status: "PROPOSED", toolId: "risk.create" },
      })
      expect(payload.data.answer).toContain("已生成操作建议")
      expect(payload.data.answer).toContain("请核对操作内容后确认执行")
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(2)
      expect(mocks.agentDeps.executeAction).not.toHaveBeenCalled()
      expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
        where: { id: "action-risk-2" },
        data: { messageId: "message-assistant" },
      })
      const phases = payload.data.assistantMessage.trace.agent.events.map((event) => event.phase)
      expect(phases).toEqual(["UNDERSTAND", "THINK", "OBSERVE", "THINK", "VALIDATE", "EXECUTE", "VERIFY", "SYNTHESIZE"])
      expect(payload.data.assistantMessage.trace.agent.action).toMatchObject({
        id: "action-risk-2",
        toolId: "risk.create",
        status: "PROPOSED",
      })
    })

    it("auto-executes a MEDIUM-risk write under AUTO_APPROVE and returns action-result with the execution summary", async () => {
      mocks.requireUser.mockResolvedValue({
        userId: "user-1",
        username: "admin",
        displayName: "管理员",
        assignedRoleNames: ["管理员"],
        assistantAccessMode: "AUTO_APPROVE",
      })
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const providerMessages: FakeProviderMessage[][] = []
      let callIndex = 0
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        providerMessages.push(call.messages)
        callIndex += 1
        if (callIndex === 1) {
          return toolTurn([{
            id: "call-write-3",
            name: "weekly.item.create",
            args: { title: "接口联调延期", owner: "李工", dueDate: "2026-12-20" },
          }])
        }
        return textTurn("已自动创建项目事项 Matter018「接口联调延期」。", call.onDelta)
      })
      const proposal = {
        id: "action-matter-1",
        toolId: "weekly.item.create",
        title: "新增项目事项",
        description: "接口联调延期",
        riskLevel: "MEDIUM",
        status: "PROPOSED",
        expiresAt: "2026-12-15T18:30:00.000Z",
      }
      mocks.agentDeps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposal })
      mocks.agentDeps.executeAction.mockResolvedValue({
        action: {
          ...proposal,
          status: "SUCCEEDED",
          result: { message: "已创建项目事项 Matter018「接口联调延期」", matterCode: "Matter018", weeklyItemId: "item-18" },
        },
      })

      const { POST } = await import("./route")
      const response = await POST(request("给李工新建一条项目事项：接口联调延期，12 月 20 日截止"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(payload.data.answer).toContain("Matter018")
      expect(payload.data.source).toBe("AGENT")
      expect(payload.data.blocks[0]).toMatchObject({
        type: "action-result",
        action: { id: "action-matter-1", status: "SUCCEEDED", toolId: "weekly.item.create" },
      })
      expect(mocks.agentDeps.executeAction).toHaveBeenCalledTimes(1)
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(2)
      const actionResultTool = providerMessages[1].filter((message) => message.role === "tool").at(-1)
      expect(actionResultTool?.content).toContain("Matter018")
      expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
        where: { id: "action-matter-1" },
        data: { messageId: "message-assistant" },
      })
      expect(payload.data.assistantMessage.trace.agent.action).toMatchObject({
        id: "action-matter-1",
        status: "SUCCEEDED",
        toolId: "weekly.item.create",
      })
    })

    it("loads server-side DB history (including action summaries) as the single source of truth and ignores body.history", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([
        {
          id: "msg-u1",
          role: "user",
          content: "给李工负责的延期任务登记一条风险：供应商交付延期",
          blocks: "[]",
          createdAt: new Date("2026-12-15T07:00:00.000Z"),
        },
        {
          id: "msg-a1",
          role: "assistant",
          content: "已登记风险。",
          blocks: JSON.stringify([{
            type: "action-result",
            action: { id: "action-old", toolId: "risk.create", status: "SUCCEEDED", riskLevel: "MEDIUM" },
          }]),
          createdAt: new Date("2026-12-15T07:00:05.000Z"),
        },
        {
          id: "msg-u2",
          role: "user",
          content: "刚才那条风险负责人改成张三",
          blocks: "[]",
          createdAt: new Date("2026-12-15T07:01:00.000Z"),
        },
        {
          id: "msg-a2",
          role: "assistant",
          content: "好的，我确认一下。",
          blocks: "[]",
          createdAt: new Date("2026-12-15T07:01:05.000Z"),
        },
      ])
      mocks.prisma.assistantActionRun.findMany.mockResolvedValue([{
        id: "action-old",
        messageId: "msg-a1",
        toolId: "risk.create",
        riskLevel: "MEDIUM",
        status: "SUCCEEDED",
        previewJson: JSON.stringify({ title: "登记项目风险", description: "登记风险「供应商交付延期」" }),
        resultJson: JSON.stringify({ message: "风险已创建", riskId: "risk-5", riskCode: "Risk005", riskName: "供应商交付延期" }),
        errorMessage: "",
      }])
      const captured: FakeProviderCall[] = []
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        captured.push(call)
        return textTurn("已将 Risk005「供应商交付延期」的负责人改为张三。", call.onDelta)
      })

      const { POST } = await import("./route")
      const response = await POST(requestWith({
        message: "把刚才那条风险负责人改成张三",
        history: [
          { role: "user", content: "前端伪造历史-FAKE" },
          { role: "assistant", content: "前端伪造回答-FAKE" },
        ],
      }))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(payload.data.answer).toContain("Risk005")
      expect(mocks.prisma.assistantChatMessage.findMany).toHaveBeenCalledWith({
        where: { userId: "user-1", projectId: "project-1" },
        orderBy: { createdAt: "desc" },
        take: 16,
      })
      expect(mocks.agentDeps.loadHistory).not.toHaveBeenCalled()
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(1)
      const messages = captured[0]?.messages ?? []
      const assistantHistory = messages.find((message) => message.role === "assistant"
        && message.content?.includes("[已执行工具 risk.create -> 成功，生成 Risk005「供应商交付延期」]"))
      expect(assistantHistory?.content).toContain("已登记风险。")
      expect(messages.some((message) => message.content?.includes("前端伪造历史-FAKE"))).toBe(false)
      expect(messages.some((message) => message.content?.includes("前端伪造回答-FAKE"))).toBe(false)
      expect(messages.some((message) => message.role === "user" && message.content === "给李工负责的延期任务登记一条风险：供应商交付延期")).toBe(true)
      expect(messages.at(-1)).toMatchObject({ role: "user", content: "把刚才那条风险负责人改成张三" })
      expect(payload.data.assistantMessage.trace.agent.historySource).toBe("database")
    })

    it("falls back to body.history only when the database has no stored history", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const captured: FakeProviderCall[] = []
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        captured.push(call)
        return textTurn("上一轮查到 Task2.1 由李工负责。", call.onDelta)
      })

      const { POST } = await import("./route")
      const response = await POST(requestWith({
        message: "那它的进度是多少？",
        history: [
          { role: "user", content: "上一轮：查一下李工负责的延期任务" },
          { role: "assistant", content: "上一轮回答：Task2.1 由李工负责" },
        ],
      }))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      const contents = (captured[0]?.messages ?? []).map((message) => message.content || "")
      expect(contents).toContain("上一轮：查一下李工负责的延期任务")
      expect(contents).toContain("上一轮回答：Task2.1 由李工负责")
      expect(contents.some((content) => content.startsWith("[历史对话摘要]"))).toBe(false)
      expect(payload.data.assistantMessage.trace.agent.historySource).toBe("request")
    })

    it("compacts over-long DB history before invoking the ReAct loop (recent 6 kept + [历史对话摘要])", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      mocks.prisma.assistantChatMessage.findMany.mockResolvedValue(
        Array.from({ length: 8 }, (_, index) => ({
          id: `msg-${index}`,
          role: index % 2 === 0 ? "user" : "assistant",
          content: `历史消息${index}：${"很长内容".repeat(1000)}`,
          blocks: "[]",
          createdAt: new Date(Date.UTC(2026, 11, 15, 10, 0, index)),
        })),
      )
      const captured: FakeProviderCall[] = []
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        captured.push(call)
        return textTurn("已完成总结。", call.onDelta)
      })

      const { POST } = await import("./route")
      const response = await POST(requestWith({ message: "继续总结项目进度" }))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      const messages = captured[0]?.messages ?? []
      const summaryMessage = messages.find((message) => message.content?.startsWith("[历史对话摘要]"))
      expect(summaryMessage).toBeTruthy()
      expect(summaryMessage?.content).toContain("早期对话：共 2 条")
      expect(messages.filter((message) => message.content?.startsWith("历史消息")).length).toBe(6)
      expect(messages.at(-1)).toMatchObject({ role: "user", content: "继续总结项目进度" })
      expect(payload.data.assistantMessage.trace.agent.historySource).toBe("database")
    })

    it("creates a multi-step plan for consecutive confirmation-gated writes and links the first action to the assistant message", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      mocks.agentDeps.callProvider.mockImplementation(async () => toolTurn([
        { id: "call-w1", name: "weekly.item.create", args: { title: "接口联调延期", owner: "李工", dueDate: "2026-12-20" } },
        { id: "call-w2", name: "risk.create", args: { riskName: "供应商交付延期", level: "高", owner: "李工" } },
      ]))
      const proposal = {
        id: "action-plan-first",
        toolId: "weekly.item.create",
        title: "新增项目事项",
        description: "接口联调延期",
        riskLevel: "MEDIUM",
        status: "PROPOSED",
        expiresAt: "2026-12-15T18:30:00.000Z",
      }
      mocks.agentDeps.proposeActionFromArgs.mockResolvedValue({ ok: true, action: proposal })
      const plan = {
        id: "plan-1",
        title: "多步写操作计划",
        goal: "先创建事项再登记风险",
        status: "AWAITING_APPROVAL",
        currentStepIndex: 0,
        expiresAt: "2026-12-15T18:30:00.000Z",
        steps: [
          { id: "step-0", stepIndex: 0, toolId: "weekly.item.create", title: "新增项目事项", status: "PROPOSED", riskLevel: "MEDIUM", attemptCount: 0, maxAttempts: 1 },
          { id: "step-1", stepIndex: 1, toolId: "risk.create", title: "登记单条项目风险", status: "PENDING", riskLevel: "MEDIUM", attemptCount: 0, maxAttempts: 1 },
        ],
      }
      mocks.agentDeps.createPlan.mockResolvedValue({
        plan,
        action: { ...proposal, planId: "plan-1", planStepId: "step-0", plan },
      })

      const { POST } = await import("./route")
      const response = await POST(request("先建一条事项「接口联调延期」，再登记风险「供应商交付延期」"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(1)
      expect(mocks.agentDeps.executeAction).not.toHaveBeenCalled()
      expect(mocks.agentDeps.createPlan).toHaveBeenCalledWith(expect.objectContaining({
        title: "多步写操作计划",
        firstActionCommand: "weekly.item.create",
        remainingSteps: [expect.objectContaining({
          toolId: "risk.create",
          args: { riskName: "供应商交付延期", level: "高", owner: "李工" },
          dependsOn: [0],
        })],
      }))
      expect(payload.data.blocks[0]).toMatchObject({
        type: "action-proposal",
        action: { id: "action-plan-first", status: "PROPOSED", planId: "plan-1", planStepId: "step-0" },
      })
      expect(payload.data.assistantMessage.trace.agent.plan).toMatchObject({
        id: "plan-1",
        title: "多步写操作计划",
        status: "AWAITING_APPROVAL",
        stepCount: 2,
      })
      expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
        where: { id: "action-plan-first" },
        data: { messageId: "message-assistant" },
      })
    })

    it("honors ASSISTANT_AGENT_ENGINE_MODE=legacy even when a model is configured", async () => {
      process.env.ASSISTANT_AGENT_ENGINE_MODE = "legacy"
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      mocks.callProjectAssistantModel.mockResolvedValue("旧引擎回答：项目进度正常。")

      const { POST } = await import("./route")
      const response = await POST(request("分析当前项目进度"))
      const payload = await response.json()

      expect(response.status).toBe(200)
      expect(payload.data.answer).toBe("旧引擎回答：项目进度正常。")
      expect(mocks.resolveProjectAssistantAction).toHaveBeenCalledWith(expect.objectContaining({
        message: "分析当前项目进度",
      }))
      expect(mocks.callProjectAssistantModel).toHaveBeenCalled()
      expect(mocks.buildProjectAssistantContext).toHaveBeenCalled()
      expect(mocks.agentDeps.callProvider).not.toHaveBeenCalled()
      expect(mocks.agentDeps.listReadTools).not.toHaveBeenCalled()
    })

    it("degrades explicit react mode to legacy when the model is not configured", async () => {
      process.env.ASSISTANT_AGENT_ENGINE_MODE = "react"
      mocks.callProjectAssistantModel.mockResolvedValue("离线兼容回答")

      const { POST } = await import("./route")
      const response = await POST(request("分析当前项目进度"))
      const payload = await response.json()

      expect(response.status).toBe(200)
      expect(payload.data.answer).toBe("离线兼容回答")
      expect(mocks.resolveProjectAssistantAction).toHaveBeenCalled()
      expect(mocks.callProjectAssistantModel).toHaveBeenCalled()
      expect(mocks.agentDeps.callProvider).not.toHaveBeenCalled()
      expect(mocks.agentDeps.listReadTools).not.toHaveBeenCalled()
    })

    it("answers capability questions deterministically in react mode without calling the model", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)

      const { POST } = await import("./route")
      const response = await POST(request("我给你一个mpp文件，你能帮我按照系统的甘特任务格式输出文件吗"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(payload.data.answer).toContain("请上传一个 MPP")
      expect(payload.data.source).toBe("SYSTEM")
      expect(payload.data.blocks).toEqual([])
      expect(mocks.agentDeps.callProvider).not.toHaveBeenCalled()
      expect(mocks.buildProjectAssistantSummaryContext).not.toHaveBeenCalled()
      expect(payload.data.assistantMessage.trace.agent.engine).toBe("react")
      expect(payload.data.assistantMessage.trace.agent.events.map((event) => event.phase)).toEqual([
        "UNDERSTAND",
        "VERIFY",
        "SYNTHESIZE",
      ])
    })

    it("does not inject project summary or project data for identity questions in react mode", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const captured: FakeProviderCall[] = []
      mocks.agentDeps.callProvider.mockImplementation(async (call: FakeProviderCall) => {
        captured.push(call)
        return textTurn("我是佳佳，Ceastar 项目管理系统的智能助手。", call.onDelta)
      })

      const { POST } = await import("./route")
      const response = await POST(request("你是谁？"))
      const payload = await response.json() as { data: ReactResultData }

      expect(response.status).toBe(200)
      expect(mocks.buildProjectAssistantSummaryContext).not.toHaveBeenCalled()
      const systemMessage = captured[0]?.messages.find((message) => message.role === "system")
      expect(systemMessage?.content).not.toContain("示例项目")
      expect(systemMessage?.content).toContain("不要调用任何工具")
      expect(payload.data.answer).toContain("我是佳佳")
      expect(payload.data.assistantMessage.trace.agent.historySource).toBe("none")
      expect(payload.data.assistantMessage.trace.agent.events.map((event) => event.phase)).toEqual([
        "UNDERSTAND",
        "THINK",
        "VERIFY",
        "SYNTHESIZE",
      ])
    })

    it("surfaces an error event when the client aborts during the ReAct loop (no persistence)", async () => {
      mocks.loadAssistantRuntimeConfig.mockResolvedValue(reactRuntime)
      const controller = new AbortController()
      mocks.agentDeps.callProvider.mockImplementation(async () => {
        controller.abort()
        throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
      })

      const { POST } = await import("./route")
      const response = await POST(requestWith(
        { message: "分析当前项目进度" },
        { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        controller.signal,
      ))
      const events = await parseStreamEvents(response)

      expect(events.at(-1)).toMatchObject({ type: "error", error: "本次回答已终止" })
      expect(mocks.agentDeps.callProvider).toHaveBeenCalledTimes(1)
      expect(mocks.prisma.assistantChatMessage.create).not.toHaveBeenCalled()
      expect(mocks.prisma.assistantActionRun.update).not.toHaveBeenCalled()
    })
  })
})
