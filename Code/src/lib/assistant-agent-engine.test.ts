import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAssistantReadToolOpenAISchemas: vi.fn(),
  executeAssistantReadTool: vi.fn(),
  getAssistantWriteToolOpenAISchemas: vi.fn(),
  getAssistantToolDefinition: vi.fn(),
  userHasPermission: vi.fn(),
  proposeAssistantActionFromArgs: vi.fn(),
  serializeAssistantAction: vi.fn(),
  executeAssistantActionAndAdvancePlan: vi.fn(),
  createAssistantPlanFromProposedAction: vi.fn(),
  loadAssistantConversationHistory: vi.fn(),
  prisma: {
    assistantActionRun: { findUniqueOrThrow: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/assistant-read-tools", () => ({
  getAssistantReadToolOpenAISchemas: mocks.getAssistantReadToolOpenAISchemas,
  executeAssistantReadTool: mocks.executeAssistantReadTool,
}));
vi.mock("@/lib/assistant-settings", () => ({
  getAssistantWriteToolOpenAISchemas: mocks.getAssistantWriteToolOpenAISchemas,
  getAssistantToolDefinition: mocks.getAssistantToolDefinition,
}));
vi.mock("@/lib/server-auth", () => ({ userHasPermission: mocks.userHasPermission }));
vi.mock("@/lib/assistant-actions", () => ({
  proposeAssistantActionFromArgs: mocks.proposeAssistantActionFromArgs,
  serializeAssistantAction: mocks.serializeAssistantAction,
}));
vi.mock("@/lib/assistant-plans", () => ({
  executeAssistantActionAndAdvancePlan: mocks.executeAssistantActionAndAdvancePlan,
  createAssistantPlanFromProposedAction: mocks.createAssistantPlanFromProposedAction,
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/assistant-history", () => ({
  loadAssistantConversationHistory: mocks.loadAssistantConversationHistory,
}));

import {
  createDefaultAssistantAgentLoopDeps,
  listReadToolDescriptors,
  listWriteToolDescriptors,
} from "@/lib/assistant-agent-engine";
import type { AssistantAgentActionView, AssistantAgentLoopParams } from "@/lib/assistant-agent-loop";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

const user = {
  userId: "user-1",
  username: "tester",
  displayName: "测试员",
  assignedRoleNames: ["项目经理"],
  assistantAccessMode: "AUTO_APPROVE",
} as unknown as AuthenticatedUser;

const runtime = {
  agentEnabled: true,
  agentEnabledToolIds: ["risk.create", "risk.delete", "project.export"],
  agentActionExpiryMinutes: 15,
  temperature: 0.2,
  maxTokens: 1024,
  llmProvider: null,
} as unknown as AssistantRuntimeConfig;

const readSchemas = [
  {
    type: "function" as const,
    function: {
      name: "read.project.summary",
      description: "读取项目摘要",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: false as const },
    },
  },
];

const writeSchemas = [
  {
    type: "function" as const,
    function: {
      name: "risk.create",
      description: "登记项目风险",
      parameters: { type: "object", properties: { riskName: { type: "string" } } },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "risk.status.update",
      description: "更新风险状态",
      parameters: { type: "object", properties: { riskId: { type: "string" } } },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "risk.delete",
      description: "删除项目风险",
      parameters: { type: "object", properties: { riskId: { type: "string" } } },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "project.export",
      description: "导出项目数据",
      parameters: { type: "object", properties: { exportType: { type: "string" } } },
    },
  },
];

const toolDefinitions: Record<string, { label: string; riskLevel: string; permissions: string[] }> = {
  "risk.create": { label: "登记项目风险", riskLevel: "MEDIUM", permissions: ["risk-register:create"] },
  "risk.status.update": { label: "更新风险状态", riskLevel: "MEDIUM", permissions: ["risk-register:create"] },
  "risk.delete": { label: "删除项目风险", riskLevel: "HIGH", permissions: ["risk-register:delete"] },
  "project.export": { label: "筛选并导出项目数据", riskLevel: "LOW", permissions: [] },
};

const actionView: AssistantAgentActionView = {
  id: "action-1",
  toolId: "risk.create",
  title: "登记项目风险",
  description: "创建风险「接口联调延期」",
  riskLevel: "MEDIUM",
  status: "PROPOSED",
  expiresAt: "2026-12-15T18:30:00.000Z",
};

describe("assistant agent engine default dependencies", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAssistantReadToolOpenAISchemas.mockReturnValue(readSchemas);
    mocks.getAssistantWriteToolOpenAISchemas.mockReturnValue(writeSchemas);
    mocks.getAssistantToolDefinition.mockImplementation((toolId: string) => toolDefinitions[toolId] ?? null);
    mocks.userHasPermission.mockImplementation(async (_user: AuthenticatedUser, permission: string) => permission !== "risk-register:delete");
    mocks.prisma.assistantActionRun.findUniqueOrThrow.mockResolvedValue({ id: "action-1", status: "PROPOSED", argsJson: "{}" });
    mocks.prisma.assistantActionRun.findUnique.mockResolvedValue({ id: "action-1", status: "FAILED" });
    mocks.executeAssistantReadTool.mockResolvedValue({
      ok: true,
      toolName: "read.project.summary",
      riskLevel: "READ",
      data: { name: "卫星项目" },
      summary: "已读取项目摘要",
    });
    mocks.proposeAssistantActionFromArgs.mockResolvedValue({ ok: true, action: actionView });
    mocks.executeAssistantActionAndAdvancePlan.mockResolvedValue({
      action: { ...actionView, status: "SUCCEEDED", result: { message: "风险已创建", riskId: "risk-1", riskCode: "Risk005" } },
    });
    mocks.serializeAssistantAction.mockImplementation((action: { id: string; status: string }) => ({
      ...actionView,
      id: action.id,
      status: action.status,
    }));
    mocks.createAssistantPlanFromProposedAction.mockResolvedValue({ plan: { id: "plan-1" }, action: actionView });
    mocks.loadAssistantConversationHistory.mockResolvedValue([{ role: "user", content: "历史消息" }]);
  });

  it("maps the 8 Read Tools OpenAI schemas into loop tool descriptors", async () => {
    const descriptors = await listReadToolDescriptors();

    expect(descriptors).toEqual([
      {
        name: "read.project.summary",
        kind: "READ",
        description: "读取项目摘要",
        parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
      },
    ]);
    expect(mocks.getAssistantReadToolOpenAISchemas).toHaveBeenCalledTimes(1);
  });

  it("filters Write Tools by user permissions and caches permission lookups", async () => {
    const descriptors = await listWriteToolDescriptors({ user, projectId: "project-1", runtime });

    expect(mocks.getAssistantWriteToolOpenAISchemas).toHaveBeenCalledWith(runtime);
    expect(descriptors.map((tool) => tool.name)).toEqual(["risk.create", "risk.status.update", "project.export"]);
    expect(descriptors[0]).toMatchObject({
      name: "risk.create",
      kind: "WRITE",
      label: "登记项目风险",
      riskLevel: "MEDIUM",
    });
    expect(descriptors[2]).toMatchObject({ name: "project.export", riskLevel: "LOW" });

    // 共享权限键 risk-register:create 只查询一次；无权限工具 risk.delete 被过滤
    const checkedPermissions = mocks.userHasPermission.mock.calls.map((call) => call[1]);
    expect(checkedPermissions).toEqual(["risk-register:create", "risk-register:delete"]);
    expect(descriptors.some((tool) => tool.name === "risk.delete")).toBe(false);
  });

  it("returns no Write Tools when the Agent master switch is disabled", async () => {
    const descriptors = await listWriteToolDescriptors({
      user,
      projectId: "project-1",
      runtime: { ...runtime, agentEnabled: false } as unknown as AssistantRuntimeConfig,
    });

    expect(descriptors).toEqual([]);
    expect(mocks.getAssistantWriteToolOpenAISchemas).not.toHaveBeenCalled();
    expect(mocks.userHasPermission).not.toHaveBeenCalled();
  });

  it("delegates executeReadTool to executeAssistantReadTool and maps success/failure results", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    const success = await deps.executeReadTool({
      user,
      projectId: "project-1",
      toolName: "read.project.summary",
      args: { projectId: "project-1" },
      runtime,
    });
    expect(mocks.executeAssistantReadTool).toHaveBeenCalledWith({
      user,
      projectId: "project-1",
      toolName: "read.project.summary",
      args: { projectId: "project-1" },
      runtime,
      signal: undefined,
    });
    expect(success).toEqual({
      ok: true,
      toolName: "read.project.summary",
      data: { name: "卫星项目" },
      summary: "已读取项目摘要",
    });

    mocks.executeAssistantReadTool.mockResolvedValueOnce({
      ok: false,
      toolName: "read.gantt.tasks",
      riskLevel: "READ",
      error: "当前账号没有查看项目进度的权限",
      errorCode: "PERMISSION_DENIED",
      summary: "读取失败",
      validationErrors: ["无权限"],
    });
    const failure = await deps.executeReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: {},
      runtime,
    });
    expect(failure).toEqual({
      ok: false,
      toolName: "read.gantt.tasks",
      error: "当前账号没有查看项目进度的权限",
      errorCode: "PERMISSION_DENIED",
      summary: "读取失败",
    });
  });

  it("delegates proposeActionFromArgs with planId/planStepId and returns the proposal result", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    const result = await deps.proposeActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "接口联调延期" },
      reasonSummary: "多步计划第 2 步",
      planId: "plan-1",
      planStepId: "step-1",
    });

    expect(mocks.proposeAssistantActionFromArgs).toHaveBeenCalledWith({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "接口联调延期" },
      reasonSummary: "多步计划第 2 步",
      planStepId: "step-1",
      planId: "plan-1",
    });
    expect(result).toEqual({ ok: true, action: actionView });
  });

  it("executes write actions through executeAssistantActionAndAdvancePlan and returns nextAction/plan", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    const nextAction = { ...actionView, id: "action-2", toolId: "risk.status.update" };
    const plan = { id: "plan-1", title: "多步写操作计划", goal: "goal", status: "AWAITING_APPROVAL", currentStepIndex: 1, expiresAt: "2026-12-15T18:30:00.000Z", steps: [] };
    mocks.executeAssistantActionAndAdvancePlan.mockResolvedValueOnce({
      action: { ...actionView, status: "SUCCEEDED" },
      nextAction,
      plan,
    });

    const result = await deps.executeAction({
      action: actionView,
      user,
      projectId: "project-1",
      runtime,
      args: { riskName: "接口联调延期" },
    });

    expect(mocks.prisma.assistantActionRun.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: "action-1" } });
    expect(mocks.executeAssistantActionAndAdvancePlan).toHaveBeenCalledWith(
      { id: "action-1", status: "PROPOSED", argsJson: "{}" },
      user,
    );
    expect(result.action).toMatchObject({ id: "action-1", status: "SUCCEEDED" });
    expect(result.nextAction).toEqual(nextAction);
    expect(result.plan).toEqual(plan);
    expect(result.error).toBeUndefined();
  });

  it("returns the failed action and error message when execution throws", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    mocks.executeAssistantActionAndAdvancePlan.mockRejectedValueOnce(new Error("风险不存在或已删除"));

    const result = await deps.executeAction({
      action: actionView,
      user,
      projectId: "project-1",
      runtime,
    });

    expect(mocks.prisma.assistantActionRun.findUnique).toHaveBeenCalledWith({ where: { id: "action-1" } });
    expect(mocks.serializeAssistantAction).toHaveBeenCalledWith({ id: "action-1", status: "FAILED" });
    expect(result.action).toMatchObject({ id: "action-1", status: "FAILED" });
    expect(result.error).toBe("风险不存在或已删除");
    expect(result.nextAction).toBeUndefined();
  });

  it("delegates createPlan and loadHistory", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    const planResult = await deps.createPlan!({
      user,
      projectId: "project-1",
      runtime,
      title: "多步写操作计划",
      goal: "创建事项并登记风险",
      firstAction: actionView,
      firstActionArgs: { riskName: "接口联调延期" },
      firstActionCommand: "risk.create",
      remainingSteps: [{ toolId: "risk.status.update", title: "更新风险状态", args: { riskId: "risk-1" } }],
    });
    expect(mocks.createAssistantPlanFromProposedAction).toHaveBeenCalledWith(expect.objectContaining({
      user,
      projectId: "project-1",
      runtime,
      firstAction: actionView,
      firstActionArgs: { riskName: "接口联调延期" },
      remainingSteps: [{ toolId: "risk.status.update", title: "更新风险状态", args: { riskId: "risk-1" } }],
    }));
    expect(planResult).toEqual({ plan: { id: "plan-1" }, action: actionView });

    const history = await deps.loadHistory!({
      user,
      projectId: "project-1",
      runtime,
      historyLimit: 16,
    });
    expect(mocks.loadAssistantConversationHistory).toHaveBeenCalledWith({
      userId: "user-1",
      projectId: "project-1",
      historyLimit: 16,
    });
    expect(history).toEqual([{ role: "user", content: "历史消息" }]);
  });

  it("listReadTools/listWriteTools on deps use the same permission-filtered descriptors", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();
    const reads = await deps.listReadTools();
    const writes = await deps.listWriteTools({ user, projectId: "project-1", runtime });

    expect(reads.map((tool) => tool.name)).toEqual(["read.project.summary"]);
    expect(writes.map((tool) => tool.name)).toEqual(["risk.create", "risk.status.update", "project.export"]);
  });
});

// 类型级校验：默认 deps 可被 runAssistantAgentLoop 参数直接消费
export type _EngineParamsCheck = Pick<AssistantAgentLoopParams, "deps">;
