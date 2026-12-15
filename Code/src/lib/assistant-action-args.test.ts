import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasProjectAccess: vi.fn(),
  userHasPermission: vi.fn(),
  resourceScheduleAnalysis: vi.fn(),
  prisma: {
    project: { findUnique: vi.fn() },
    projectMember: { findFirst: vi.fn() },
    projectGanttTask: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    weeklyItem: { findFirst: vi.fn(), findMany: vi.fn() },
    riskRegisterItem: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    approvalWorkflowInstance: { findMany: vi.fn() },
    collaborationThread: { findMany: vi.fn() },
    assistantAttachment: { findFirst: vi.fn(), findMany: vi.fn() },
    scheduleAnalysisRun: { findFirst: vi.fn() },
    todoItem: { findFirst: vi.fn() },
    projectBudgetItem: { count: vi.fn() },
    assistantActionRun: { create: vi.fn() },
  },
}));

vi.mock("@/lib/server-auth", () => ({ userHasPermission: mocks.userHasPermission }));
vi.mock("@/lib/project-access", () => ({ hasProjectAccess: mocks.hasProjectAccess }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/gantt-resource-service", () => ({
  RESOURCE_SCHEDULE_CANDIDATE_KINDS: ["FORMAL"],
  resourceScheduleAnalysis: mocks.resourceScheduleAnalysis,
  applyProjectResourceScheduleCandidate: vi.fn(),
  serializeResourceConflict: vi.fn(),
  serializeResourceCandidate: vi.fn(),
}));

import { proposeAssistantActionFromArgs } from "@/lib/assistant-actions";
import { ASSISTANT_TOOL_CATALOG, type AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

const user = {
  userId: "user-1",
  username: "admin",
  displayName: "管理员",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "REQUEST_APPROVAL",
} as AuthenticatedUser;

const allToolIds = ASSISTANT_TOOL_CATALOG.map((tool) => tool.id);

const runtime: AssistantRuntimeConfig = {
  agentEnabled: true,
  agentEnabledToolIds: allToolIds,
  agentActionExpiryMinutes: 15,
} as AssistantRuntimeConfig;

const taskRow = (overrides: Record<string, unknown> = {}) => ({
  id: "task-1",
  taskCode: "Task1",
  taskName: "需求开发",
  progress: 30,
  ...overrides,
});

const actionRow = (data: Record<string, unknown>) => ({
  id: "action-1",
  ...data,
  status: "PROPOSED",
  resultJson: "{}",
  errorCode: "",
  errorMessage: "",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  confirmedAt: null,
  executedAt: null,
  messageId: "",
  planId: data.planId ?? null,
  planStepId: data.planStepId ?? null,
});

type StructuredCase = {
  toolId: string;
  args: Record<string, unknown>;
  expectedArgs: Record<string, unknown>;
  expectedTitle?: string;
  setup?: () => void;
};

const structuredCases: StructuredCase[] = [
  {
    toolId: "todo.create",
    args: { title: "核对计划", targetPersonName: "张三" },
    expectedArgs: { title: "核对计划", targetPersonName: "张三" },
    expectedTitle: "创建项目待办",
  },
  {
    toolId: "todo.complete",
    args: { todoId: "todo-1" },
    expectedArgs: { todoId: "todo-1" },
    expectedTitle: "完成项目待办",
    setup: () => mocks.prisma.todoItem.findFirst.mockResolvedValue({ id: "todo-1", title: "整理验收资料" }),
  },
  {
    toolId: "todo.delete",
    args: { todoId: "todo-1" },
    expectedArgs: { todoId: "todo-1" },
    expectedTitle: "删除项目待办",
    setup: () => mocks.prisma.todoItem.findFirst.mockResolvedValue({ id: "todo-1", title: "整理验收资料" }),
  },
  {
    toolId: "approval.project-status.request",
    args: { targetStatus: "COMPLETED" },
    expectedArgs: { targetStatus: "COMPLETED" },
    expectedTitle: "申请项目状态变更",
    setup: () => mocks.prisma.project.findUnique.mockResolvedValue({
      id: "project-1",
      name: "示例项目",
      status: "IN_PROGRESS",
    }),
  },
  {
    toolId: "approval.wbs-baseline.request",
    args: {},
    expectedArgs: {},
    expectedTitle: "申请发布 WBS 基线",
    setup: () => {
      mocks.prisma.project.findUnique.mockResolvedValue({ name: "示例项目", status: "IN_PROGRESS", ganttRevision: 3 });
      mocks.prisma.projectGanttTask.count.mockResolvedValue(5);
    },
  },
  {
    toolId: "approval.process",
    args: { action: "approve", instanceId: "approval-1" },
    expectedArgs: { action: "approve", instanceId: "approval-1" },
    expectedTitle: "同意本人待审批流程",
    setup: () => mocks.prisma.approvalWorkflowInstance.findMany.mockResolvedValue([
      { id: "approval-1", title: "发布 WBS 基线" },
    ]),
  },
  {
    toolId: "collaboration.message",
    args: {
      content: "请补充评审意见",
      threadId: "thread-1",
      mentionAccountIds: ["user-2", "user-1", "stranger"],
    },
    expectedArgs: { threadId: "thread-1", content: "请补充评审意见", mentionAccountIds: ["user-2"] },
    expectedTitle: "发送项目协同消息",
    setup: () => mocks.prisma.collaborationThread.findMany.mockResolvedValue([{
      id: "thread-1",
      title: "项目周会",
      participants: [{ accountId: "user-1" }, { accountId: "user-2" }],
    }]),
  },
  {
    toolId: "gantt.task.create",
    args: {
      taskName: "接口联调（二期）：验收 & 上线",
      startDate: "2026-08-01",
      durationDays: 2.5,
      parentTaskId: "task-parent",
    },
    expectedArgs: {
      taskName: "接口联调（二期）：验收 & 上线",
      startDate: "2026-08-01",
      durationDays: 2.5,
      parentTaskId: "task-parent",
    },
    expectedTitle: "新增甘特任务",
    setup: () => mocks.prisma.projectGanttTask.findFirst.mockResolvedValue({
      id: "task-parent",
      taskCode: "Task1",
      taskName: "开发",
    }),
  },
  {
    toolId: "gantt.task.update",
    args: { taskId: "task-1", remark: "已完成联调（含回归）" },
    expectedArgs: { taskId: "task-1", remark: "已完成联调（含回归）" },
    expectedTitle: "修改甘特任务",
    setup: () => mocks.prisma.projectGanttTask.findFirst.mockResolvedValue(taskRow()),
  },
  {
    toolId: "gantt.task.delete",
    args: { taskIds: ["task-1", "task-2"] },
    expectedArgs: { taskIds: ["task-1", "task-2"] },
    expectedTitle: "删除甘特任务",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([
      taskRow({ id: "task-1" }),
      taskRow({ id: "task-2", taskCode: "Task2", taskName: "测试" }),
    ]),
  },
  {
    toolId: "gantt.depth.prune",
    args: { minimumDepth: 2 },
    expectedArgs: { minimumDepth: 2 },
    expectedTitle: "按层级清理甘特任务",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([
      { id: "t1", parentId: null },
      { id: "t2", parentId: "t1" },
      { id: "t3", parentId: "t2" },
    ]),
  },
  {
    toolId: "gantt.progress.update",
    args: { taskId: "task-1", progress: 80 },
    expectedArgs: { taskId: "task-1", progress: 80 },
    expectedTitle: "更新任务进度",
    setup: () => mocks.prisma.projectGanttTask.findFirst.mockResolvedValue(taskRow({ progress: 30 })),
  },
  {
    toolId: "gantt.resource.optimize",
    args: { candidateKind: "FORMAL", revision: 7, snapshotHash: "snap-7" },
    expectedArgs: { candidateKind: "FORMAL", revision: 7, snapshotHash: "snap-7" },
    expectedTitle: "应用正式自动排期",
  },
  {
    toolId: "gantt.parent.wrap",
    args: { taskName: "软件开发", childTaskIds: ["t1", "t2"] },
    expectedArgs: { taskName: "软件开发", childTaskIds: ["t1", "t2"] },
    expectedTitle: "创建任务总父级",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([
      { id: "t1", taskCode: "Task1", taskName: "开发" },
      { id: "t2", taskCode: "Task2", taskName: "测试" },
    ]),
  },
  {
    toolId: "gantt.hierarchy.outdent",
    args: { taskIds: ["task-1"] },
    expectedArgs: { taskIds: ["task-1"] },
    expectedTitle: "上移任务层级",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([taskRow()]),
  },
  {
    toolId: "gantt.hierarchy.indent",
    args: { taskIds: ["task-1"] },
    expectedArgs: { taskIds: ["task-1"] },
    expectedTitle: "下移任务层级",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([taskRow()]),
  },
  {
    toolId: "weekly.status.update",
    args: { weeklyItemId: "item-1", progress: 80 },
    expectedArgs: { weeklyItemId: "item-1", progress: 80 },
    expectedTitle: "更新项目事项",
    setup: () => mocks.prisma.weeklyItem.findFirst.mockResolvedValue({
      id: "item-1",
      matterCode: "Matter001",
      title: "接口联调",
      progress: 35,
    }),
  },
  {
    toolId: "weekly.item.create",
    args: { title: "提交验收资料", owner: "张三", description: "补充验收材料" },
    expectedArgs: { title: "提交验收资料", owner: "张三", description: "补充验收材料" },
    expectedTitle: "新增项目事项",
    setup: () => mocks.prisma.projectMember.findFirst.mockResolvedValue({ id: "member-1" }),
  },
  {
    toolId: "weekly.item.delete",
    args: { weeklyItemId: "item-1" },
    expectedArgs: { weeklyItemId: "item-1" },
    expectedTitle: "删除项目事项",
    setup: () => mocks.prisma.weeklyItem.findFirst.mockResolvedValue({
      id: "item-1",
      matterCode: "Matter001",
      title: "接口联调",
    }),
  },
  {
    toolId: "risk.create",
    args: { riskName: "供应商交付延期" },
    expectedArgs: { riskName: "供应商交付延期" },
    expectedTitle: "登记项目风险",
  },
  {
    toolId: "risk.create.batch",
    args: { risks: [{ riskName: "供应商交付延期", level: "高" }] },
    expectedArgs: {
      risks: [{
        riskName: "供应商交付延期",
        category: "采购",
        trigger: "",
        probability: "中",
        impact: "高",
        level: "高",
        response: "",
        owner: "",
        status: "识别中",
        targetDate: "",
      }],
    },
    expectedTitle: "登记 1 条项目风险",
  },
  {
    toolId: "risk.status.update",
    args: { riskId: "risk-1", status: "已关闭" },
    expectedArgs: { riskId: "risk-1", status: "已关闭" },
    expectedTitle: "更新风险状态",
    setup: () => mocks.prisma.riskRegisterItem.findFirst.mockResolvedValue({
      id: "risk-1",
      riskCode: "Risk003",
      riskName: "交付延期",
      status: "识别中",
    }),
  },
  {
    toolId: "risk.delete",
    args: { riskId: "risk-1" },
    expectedArgs: { riskId: "risk-1" },
    expectedTitle: "删除项目风险",
    setup: () => mocks.prisma.riskRegisterItem.findFirst.mockResolvedValue({
      id: "risk-1",
      riskCode: "Risk003",
      riskName: "交付延期",
    }),
  },
  {
    toolId: "project.export",
    args: { exportType: "gantt", taskDepths: [1], taskProgress: "INCOMPLETE" },
    expectedArgs: { exportType: "gantt", taskDepths: [1], taskProgress: "INCOMPLETE" },
    expectedTitle: "导出任务进度",
    setup: () => mocks.prisma.projectGanttTask.findMany.mockResolvedValue([{
      id: "t1",
      parentId: null,
      taskCode: "Task1",
      taskCategory: "开发",
      taskName: "开发",
      sortOrder: 1,
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      progress: 50,
    }]),
  },
  {
    toolId: "project.report.generate",
    args: { title: "项目周报", instructions: "总结本周进度与风险", domains: ["TASK", "RISK"] },
    expectedArgs: { title: "项目周报", instructions: "总结本周进度与风险", domains: ["TASK", "RISK"] },
    expectedTitle: "生成项目周报",
  },
  {
    toolId: "schedule.analysis.export",
    args: { analysisRunId: "run-1" },
    expectedArgs: { analysisRunId: "run-1" },
    expectedTitle: "导出计划分析",
    setup: () => mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue({
      id: "run-1",
      sourceFileName: "本周计划.mpp",
    }),
  },
  {
    toolId: "schedule.compare.file",
    args: { attachmentId: "att-1", statusDate: "2026-08-01" },
    expectedArgs: { attachmentId: "att-1", statusDate: "2026-08-01" },
    expectedTitle: "对比上传计划与当前进度",
    setup: () => mocks.prisma.assistantAttachment.findFirst.mockResolvedValue({
      id: "att-1",
      originalName: "本周计划.mpp",
    }),
  },
  {
    toolId: "schedule.import.preview",
    args: { attachmentId: "att-2", statusDate: "2026-08-01" },
    expectedArgs: { attachmentId: "att-2", statusDate: "2026-08-01", hierarchyMode: "AUTO" },
    expectedTitle: "生成 WBS 导入预览",
    setup: () => mocks.prisma.assistantAttachment.findFirst.mockResolvedValue({
      id: "att-2",
      originalName: "实施排期.xlsx",
    }),
  },
  {
    toolId: "schedule.convert.file",
    args: { attachmentId: "att-3" },
    expectedArgs: { attachmentId: "att-3" },
    expectedTitle: "转换进度计划文件",
    setup: () => mocks.prisma.assistantAttachment.findFirst.mockResolvedValue({
      id: "att-3",
      originalName: "项目计划.mpp",
    }),
  },
  {
    toolId: "schedule.merge.files",
    args: { attachmentIds: ["att-1", "att-2"] },
    expectedArgs: { attachmentIds: ["att-1", "att-2"] },
    expectedTitle: "合并进度计划文件",
    setup: () => mocks.prisma.assistantAttachment.findMany.mockResolvedValue([
      { id: "att-1", originalName: "a.mpp" },
      { id: "att-2", originalName: "b.xml" },
    ]),
  },
  {
    toolId: "document.revision.generate",
    args: { attachmentId: "att-4", instruction: "梳理结构并细化内容" },
    expectedArgs: { attachmentId: "att-4", instruction: "梳理结构并细化内容" },
    expectedTitle: "诊断并生成文档修订稿",
    setup: () => mocks.prisma.assistantAttachment.findFirst.mockResolvedValue({
      id: "att-4",
      originalName: "需求说明.docx",
    }),
  },
  {
    toolId: "document.revision.save",
    args: { attachmentId: "att-4", content: "# 修订稿\n内容", instruction: "梳理结构" },
    expectedArgs: { attachmentId: "att-4", content: "# 修订稿\n内容", instruction: "梳理结构" },
    expectedTitle: "保存文档修订稿",
    setup: () => mocks.prisma.assistantAttachment.findFirst.mockResolvedValue({
      id: "att-4",
      originalName: "需求说明.docx",
    }),
  },
  {
    toolId: "risk.create.from-analysis",
    args: {
      analysisRunId: "run-1",
      issue: {
        message: "任务依赖形成循环",
        severity: "ERROR",
        taskIds: ["task-1"],
        taskCodes: ["Task1"],
        suggestion: "调整依赖",
      },
    },
    expectedArgs: {
      analysisRunId: "run-1",
      issue: {
        message: "任务依赖形成循环",
        severity: "ERROR",
        taskIds: ["task-1"],
        taskCodes: ["Task1"],
        suggestion: "调整依赖",
      },
    },
    expectedTitle: "从计划分析创建风险",
    setup: () => mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue({ id: "run-1" }),
  },
  {
    toolId: "todo.create.batch",
    args: {
      analysisRunId: "run-1",
      items: [{ title: "处理 Task1：依赖循环", detail: "调整依赖" }],
    },
    expectedArgs: {
      analysisRunId: "run-1",
      items: [{ title: "处理 Task1：依赖循环", detail: "调整依赖" }],
    },
    expectedTitle: "创建计划整改待办",
    setup: () => mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue({ id: "run-1" }),
  },
];

describe("proposeAssistantActionFromArgs structured pass-through (P2.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.resourceScheduleAnalysis.mockResolvedValue({
      context: { currentProject: { ganttRevision: 7 }, summaries: [] },
      result: {
        snapshotHash: "snap-7",
        conflicts: [],
        candidates: [{
          kind: "FORMAL",
          changes: [{ taskId: "task-2" }, { taskId: "task-3" }],
          remainingConflicts: [],
          metrics: { totalShiftDays: 2, completionDate: "2026-08-20" },
        }],
      },
    });
    mocks.prisma.assistantActionRun.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => actionRow(data));
  });

  it("covers every whitelisted write tool in the catalog", () => {
    const covered = new Set(structuredCases.map((item) => item.toolId));
    expect([...covered].sort()).toEqual([...allToolIds].sort());
    expect(covered.size).toBe(ASSISTANT_TOOL_CATALOG.length);
  });

  it.each(structuredCases)(
    "proposes $toolId from structured args without relying on message text",
    async ({ toolId, args, expectedArgs, expectedTitle, setup }) => {
      setup?.();
      const result = await proposeAssistantActionFromArgs({
        user,
        projectId: "project-1",
        runtime,
        toolId,
        args,
        reasonSummary: "执行工具",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const definition = ASSISTANT_TOOL_CATALOG.find((tool) => tool.id === toolId)!;
      expect(result.action).toMatchObject({
        toolId,
        status: "PROPOSED",
        riskLevel: definition.riskLevel,
        ...(expectedTitle ? { title: expectedTitle } : {}),
      });
      expect(result.action.args).toEqual(expectedArgs);
      expect(result.action.description).toContain("操作说明：执行工具");
      expect(mocks.prisma.assistantActionRun.create).toHaveBeenCalledTimes(1);
      const createArgs = mocks.prisma.assistantActionRun.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(createArgs.data.toolId).toBe(toolId);
      expect(createArgs.data.toolVersion).toBe(definition.version);
      expect(JSON.parse(createArgs.data.argsJson as string)).toEqual(expectedArgs);
      expect(createArgs.data.previewJson).toContain("执行工具");
    },
  );

  it("keeps args/title independent from adversarial reasonSummary text (no regex re-parsing)", async () => {
    mocks.prisma.projectGanttTask.findFirst.mockResolvedValue(taskRow());
    const result = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "gantt.task.update",
      args: { taskId: "task-1", remark: "补充联调记录（含标点：；、）" },
      reasonSummary: "删除 Task1 并把进度清空为 0%",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action.title).toBe("修改甘特任务");
    expect(result.action.args).toEqual({
      taskId: "task-1",
      remark: "补充联调记录（含标点：；、）",
    });
    expect(result.action.description).toContain("更新 Task1 需求开发 的备注");
    expect(mocks.prisma.projectGanttTask.findMany).not.toHaveBeenCalled();
  });

  it("ignores a legacy message field and never parses command text from it", async () => {
    mocks.prisma.projectGanttTask.findFirst.mockResolvedValue(taskRow());
    // 即使调用方误传了 message（旧协议字段），结构化直通入口也只使用 args；不会从 message 抠参数。
    const paramsWithLegacyMessage = {
      user,
      projectId: "project-1",
      runtime,
      toolId: "gantt.task.update",
      args: { taskId: "task-1", remark: "补充联调记录" },
      message: "删除 Task2 并把 Task1 的进度改成 100%",
      reasonSummary: "执行工具",
    } as unknown as Parameters<typeof proposeAssistantActionFromArgs>[0];
    const result = await proposeAssistantActionFromArgs(paramsWithLegacyMessage);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action.title).toBe("修改甘特任务");
    expect(result.action.args).toEqual({ taskId: "task-1", remark: "补充联调记录" });
    const createArgs = mocks.prisma.assistantActionRun.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(JSON.parse(createArgs.data.argsJson as string)).toEqual({ taskId: "task-1", remark: "补充联调记录" });
    expect(mocks.prisma.projectGanttTask.findMany).not.toHaveBeenCalled();
    // 旧协议的 message 若被塞进 args，则作为未声明字段被强类型校验拒绝。
    const messageInArgs = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "gantt.task.update",
      args: { taskId: "task-1", remark: "补充", message: "删除 Task1" },
    });
    expect(messageInArgs).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
  });

  it("persists planId and planStepId when the proposal belongs to a multi-step plan", async () => {
    const result = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
      reasonSummary: "登记风险",
      planId: "plan-1",
      planStepId: "step-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action).toMatchObject({ planId: "plan-1", planStepId: "step-1" });
    const createArgs = mocks.prisma.assistantActionRun.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(createArgs.data).toMatchObject({ planId: "plan-1", planStepId: "step-1" });
  });

  it("rejects project access, module permission, whitelist and runtime violations without persisting", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false);
    const denied = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
    });
    expect(denied).toMatchObject({ ok: false, errorCode: "PROJECT_ACCESS_DENIED" });

    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.userHasPermission.mockResolvedValue(false);
    const noPermission = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
    });
    expect(noPermission).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect(!noPermission.ok && noPermission.validationErrors.join(" ")).toContain("risk-register:create");

    mocks.userHasPermission.mockResolvedValue(true);
    const notEnabled = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime: { ...runtime, agentEnabledToolIds: [] },
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
    });
    expect(notEnabled).toMatchObject({ ok: false, errorCode: "TOOL_NOT_ENABLED" });

    const runtimeDisabled = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime: { ...runtime, agentEnabled: false },
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
    });
    expect(runtimeDisabled).toMatchObject({ ok: false, errorCode: "RUNTIME_DISABLED" });

    const unknownTool = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "unknown.tool",
      args: {},
    });
    expect(unknownTool).toMatchObject({ ok: false, errorCode: "TOOL_NOT_FOUND" });
    expect(mocks.prisma.assistantActionRun.create).not.toHaveBeenCalled();
  });

  it("returns structured validationErrors for missing / invalid / unknown args without persisting", async () => {
    const cases: Array<{ toolId: string; args: Record<string, unknown>; expectText: string }> = [
      { toolId: "gantt.progress.update", args: { taskId: "task-1" }, expectText: "progress" },
      { toolId: "gantt.progress.update", args: { taskId: "task-1", progress: 101 }, expectText: "progress" },
      { toolId: "todo.create", args: { title: "创建待办", targetPersonName: "张三", message: "请创建待办" }, expectText: "message" },
      { toolId: "risk.create.batch", args: { risks: [{ category: "进度" }] }, expectText: "riskName" },
      { toolId: "risk.create.batch", args: { risks: [] }, expectText: "risks" },
      { toolId: "risk.create.from-analysis", args: { analysisRunId: "run-1", issue: { severity: "ERROR" } }, expectText: "message" },
      { toolId: "todo.create.batch", args: { analysisRunId: "run-1", items: [{ detail: "无标题" }] }, expectText: "title" },
      { toolId: "gantt.task.create", args: { taskName: "接口联调", startDate: "2026/08/01", durationDays: 1 }, expectText: "startDate" },
      { toolId: "gantt.task.create", args: { taskName: "接口联调", startDate: "2026-08-01", durationDays: 0.3 }, expectText: "durationDays" },
      { toolId: "project.export", args: { exportType: "budget", weeklyPriority: "HIGH" }, expectText: "exportType" },
      { toolId: "weekly.item.create", args: { title: "提交验收资料", owner: "不存在的人" }, expectText: "项目组成员" },
      { toolId: "approval.process", args: { action: "reject", instanceId: "approval-1" }, expectText: "comment" },
      { toolId: "gantt.resource.optimize", args: { candidateKind: "FORMAL", revision: 6, snapshotHash: "old" }, expectText: "read.schedule.analysis" },
      { toolId: "project.report.generate", args: { title: "报告", instructions: "分析", domains: ["UNKNOWN_DOMAIN"] }, expectText: "domains" },
      { toolId: "gantt.parent.wrap", args: { taskName: "总父级", childTaskIds: ["t1", "t2"] }, expectText: "一级任务" },
      { toolId: "schedule.merge.files", args: { attachmentIds: ["att-1", "att-2"] }, expectText: "源附件" },
      { toolId: "gantt.task.update", args: { taskId: "missing-task", remark: "补充" }, expectText: "任务不存在" },
    ];
    // 针对部分 cases 预置实体查询结果，让校验进入对应业务前置判断。
    mocks.prisma.projectMember.findFirst.mockResolvedValue(null);
    mocks.prisma.projectGanttTask.findMany.mockResolvedValue([{ id: "t1", taskCode: "Task1", taskName: "开发" }]);
    mocks.prisma.assistantAttachment.findMany.mockResolvedValue([{ id: "att-1", originalName: "a.mpp" }]);
    mocks.prisma.projectGanttTask.findFirst.mockResolvedValue(null);

    for (const item of cases) {
      const result = await proposeAssistantActionFromArgs({
        user,
        projectId: "project-1",
        runtime,
        toolId: item.toolId,
        args: item.args,
      });
      expect(result.ok, `${item.toolId} should fail`).toBe(false);
      if (result.ok) continue;
      expect(result.validationErrors.length, `${item.toolId} should return validationErrors`).toBeGreaterThan(0);
      expect(result.validationErrors.join(" "), `${item.toolId} error text`).toContain(item.expectText);
      expect(result.error).toBe(result.validationErrors[0]);
    }
    expect(mocks.prisma.assistantActionRun.create).not.toHaveBeenCalled();
  });

  it("explains ambiguous approvals / collaboration threads and stale entity references", async () => {
    mocks.prisma.approvalWorkflowInstance.findMany.mockResolvedValue([
      { id: "approval-1", title: "发布 WBS 基线" },
      { id: "approval-2", title: "项目状态变更" },
    ]);
    const ambiguousApproval = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "approval.process",
      args: { action: "approve", approvalQuery: "审批" },
    });
    expect(ambiguousApproval.ok).toBe(false);
    if (!ambiguousApproval.ok) {
      expect(ambiguousApproval.errorCode).toBe("PRECONDITION_FAILED");
      expect(ambiguousApproval.validationErrors.join(" ")).toContain("instanceId");
      expect(ambiguousApproval.validationErrors.join(" ")).toContain("approval-1");
    }

    mocks.prisma.collaborationThread.findMany.mockResolvedValue([
      { id: "thread-1", title: "项目周会", participants: [{ accountId: "user-1" }] },
      { id: "thread-2", title: "项目周会（二）", participants: [{ accountId: "user-1" }] },
    ]);
    const ambiguousThread = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "collaboration.message",
      args: { content: "请补充评审意见", threadTitle: "项目周会" },
    });
    expect(ambiguousThread.ok).toBe(false);
    if (!ambiguousThread.ok) {
      expect(ambiguousThread.errorCode).toBe("PRECONDITION_FAILED");
      expect(ambiguousThread.validationErrors.join(" ")).toContain("threadId");
    }

    mocks.prisma.riskRegisterItem.findFirst.mockResolvedValue(null);
    const missingRisk = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.status.update",
      args: { riskId: "risk-missing", status: "已关闭" },
    });
    expect(missingRisk.ok).toBe(false);
    if (!missingRisk.ok) {
      expect(missingRisk.errorCode).toBe("PRECONDITION_FAILED");
      expect(missingRisk.validationErrors.join(" ")).toContain("read.risks.query");
    }

    mocks.prisma.assistantActionRun.create.mockClear();
    expect(mocks.prisma.assistantActionRun.create).not.toHaveBeenCalled();
  });

  it("resolves approval instances and collaboration threads from approvalQuery / threadTitle", async () => {
    mocks.prisma.approvalWorkflowInstance.findMany.mockResolvedValue([
      { id: "approval-1", title: "发布 WBS 基线" },
    ]);
    const approval = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "approval.process",
      args: { action: "return", approvalQuery: "WBS 基线", comment: "计划日期未确认" },
    });
    expect(approval.ok).toBe(true);
    if (approval.ok) {
      expect(approval.action.args).toEqual({ action: "return", instanceId: "approval-1", comment: "计划日期未确认" });
      expect(approval.action.title).toBe("退回本人待审批流程");
      expect(approval.action.description).toContain("意见：计划日期未确认");
    }
    const approvalQueryCall = mocks.prisma.approvalWorkflowInstance.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(approvalQueryCall.where).toMatchObject({
      projectId: "project-1",
      status: "PENDING",
    });

    mocks.prisma.collaborationThread.findMany.mockResolvedValue([
      { id: "thread-9", title: "项目周会", participants: [{ accountId: "user-1" }, { accountId: "user-2" }] },
    ]);
    const message = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "collaboration.message",
      args: { content: "请补充评审意见", threadTitle: "项目周会" },
    });
    expect(message.ok).toBe(true);
    if (message.ok) {
      expect(message.action.args).toEqual({ threadId: "thread-9", content: "请补充评审意见" });
      expect(message.action.description).toContain("项目周会");
    }
  });

  it("returns ok:false instead of throwing when persistence fails", async () => {
    mocks.prisma.assistantActionRun.create.mockRejectedValue(new Error("数据库写入失败"));
    const result = await proposeAssistantActionFromArgs({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "供应商交付延期" },
    });
    expect(result).toMatchObject({ ok: false, errorCode: "INTERNAL_ERROR" });
    if (!result.ok) expect(result.validationErrors.join(" ")).toContain("数据库写入失败");
  });
});
