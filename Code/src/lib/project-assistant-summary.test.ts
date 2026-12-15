import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasProjectAccess: vi.fn(),
  projectFindUnique: vi.fn(),
  projectFindMany: vi.fn(),
  ganttTaskCount: vi.fn(),
  weeklyItemCount: vi.fn(),
  riskCount: vi.fn(),
  todoCount: vi.fn(),
  approvalCount: vi.fn(),
}));

vi.mock("@/lib/project-access", () => ({
  hasProjectAccess: mocks.hasProjectAccess,
  accessibleProjectWhere: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique, findMany: mocks.projectFindMany },
    projectGanttTask: { count: mocks.ganttTaskCount },
    weeklyItem: { count: mocks.weeklyItemCount },
    riskRegisterItem: { count: mocks.riskCount },
    todoItem: { count: mocks.todoCount },
    approvalWorkflowInstance: { count: mocks.approvalCount },
  },
}));

import {
  buildProjectAssistantSummaryContext,
  buildProjectAssistantSummaryFromContext,
  formatProjectAssistantSummaryPrompt,
  PROJECT_ASSISTANT_SUMMARY_MAX_BYTES,
  projectAssistantSummaryByteSize,
  type ProjectAssistantContext,
} from "@/lib/project-assistant";

const user = {
  userId: "user-1",
  displayName: "张三",
  assignedRoleNames: ["项目成员"],
};

const now = new Date("2026-12-15T08:00:00.000Z");
const statusDate = "2026-12-15";

const projectRow = {
  id: "project-1",
  name: "示例项目",
  code: "P001",
  clientName: "客户A",
  status: "IN_PROGRESS",
  startDate: "2026-01-01",
  expectedEndDate: "2026-12-31",
  deviceCount: 2,
  budgetSetting: { contractAmount: 1_000_000 },
  _count: {
    projectMembers: 5,
    ganttTasks: 17,
    weeklyItems: 6,
    riskRegisterItems: 4,
    documentFiles: 3,
    budgetCategories: 2,
  },
};

const fullContext = {
  generatedAt: "2026-12-15T08:00:00.000Z",
  user: { id: "user-1", username: "zhangsan", displayName: "张三" },
  portfolio: { total: 1, statuses: { 进行中: 1 }, projects: [] },
  project: {
    id: "project-1",
    name: "示例项目",
    code: "P001",
    clientName: "客户A",
    amountWan: 100,
    deviceCount: 2,
    startDate: "2026-01-01",
    expectedEndDate: "2026-12-31",
    status: "IN_PROGRESS",
    statusLabel: "进行中",
  },
  members: [{ roleName: "项目经理", personName: "张三" }, { roleName: "成员", personName: "李四" }],
  progress: {
    total: 20,
    completed: 5,
    average: 55,
    overdue: 3,
    tasks: [
      { id: "task-1", code: "Task001", name: "设计", progress: 40, plannedEnd: "2026-12-01" },
      { id: "task-2", code: "Task002", name: "联调", progress: 100, plannedEnd: "2026-12-02" },
    ],
  },
  weeklyItems: [
    { id: "item-1", code: "Matter001", title: "联调", owner: "李四", status: "进行中", progress: 40 },
    { id: "item-2", code: "Matter002", title: "验收", owner: "张三", status: "已完成", progress: 100 },
  ],
  budget: {
    contractAmount: 1_000_000,
    profitTargetRate: 15,
    total: 400_000,
    remaining: 600_000,
    categories: [{ id: "cat-1", name: "研发", kind: "MANPOWER", subtotal: 400_000, items: [] }],
  },
  risks: [
    { id: "risk-1", code: "Risk001", name: "延期", level: "高", status: "处理中", owner: "李四" },
    { id: "risk-2", code: "Risk002", name: "成本", level: "中", status: "识别中", owner: "张三" },
  ],
  documents: [{ id: "doc-1", name: "计划.xlsx" }],
  todos: [{ id: "todo-1", title: "补充材料" }, { id: "todo-2", title: "核对进度" }],
  approvals: [
    { id: "approval-1", title: "发布 WBS 基线", status: "PENDING", pendingForMe: true, requesterName: "张三" },
    { id: "approval-2", title: "状态变更", status: "APPROVED", pendingForMe: false, requesterName: "李四" },
  ],
  collaboration: [],
  recentOperations: [],
  schedule: null,
  resourceOptimization: null,
  scheduleComparisons: [],
} as unknown as ProjectAssistantContext;

describe("buildProjectAssistantSummaryContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue(projectRow);
    mocks.ganttTaskCount.mockResolvedValue(2);
    mocks.weeklyItemCount.mockResolvedValue(3);
    mocks.riskCount.mockResolvedValue(1);
    mocks.todoCount.mockResolvedValue(4);
    mocks.approvalCount.mockResolvedValue(1);
  });

  it("returns null for a project the user cannot access without touching project data", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false);
    const { buildProjectAssistantSummaryContext: build } = await import("./project-assistant");

    const summary = await build(user, "project-other", { now });

    expect(summary).toBeNull();
    expect(mocks.hasProjectAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", displayName: "张三", assignedRoleNames: ["项目成员"] }),
      "project-other",
    );
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.ganttTaskCount).not.toHaveBeenCalled();
    expect(mocks.weeklyItemCount).not.toHaveBeenCalled();
    expect(mocks.riskCount).not.toHaveBeenCalled();
    expect(mocks.todoCount).not.toHaveBeenCalled();
    expect(mocks.approvalCount).not.toHaveBeenCalled();
  });

  it("returns null without database queries when no project is selected", async () => {
    const summary = await buildProjectAssistantSummaryContext(user, "   ", { now });

    expect(summary).toBeNull();
    expect(mocks.hasProjectAccess).not.toHaveBeenCalled();
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });

  it("returns null when the project no longer exists after access passes", async () => {
    mocks.projectFindUnique.mockResolvedValue(null);
    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });

    expect(summary).toBeNull();
    expect(mocks.ganttTaskCount).not.toHaveBeenCalled();
  });

  it("uses only project.findUnique + lightweight count aggregations and keeps JSON under 2KB", async () => {
    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });

    expect(summary).not.toBeNull();
    // 1 次成员访问校验 + 1 次 project.findUnique（含 _count 关系聚合）+ 5 次过滤 count 聚合 = 7 次查询；
    // 管理员角色会在 hasProjectAccess 内短路成员校验，实际再少 1 次。
    const databaseCalls = mocks.hasProjectAccess.mock.calls.length
      + mocks.projectFindUnique.mock.calls.length
      + mocks.ganttTaskCount.mock.calls.length
      + mocks.weeklyItemCount.mock.calls.length
      + mocks.riskCount.mock.calls.length
      + mocks.todoCount.mock.calls.length
      + mocks.approvalCount.mock.calls.length;
    expect(databaseCalls).toBe(7);
    expect(mocks.projectFindMany).not.toHaveBeenCalled();
    expect(mocks.hasProjectAccess.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.projectFindUnique.mock.invocationCallOrder[0],
    );

    expect(mocks.projectFindUnique).toHaveBeenCalledWith({
      where: { id: "project-1" },
      select: expect.objectContaining({
        id: true,
        name: true,
        code: true,
        clientName: true,
        status: true,
        startDate: true,
        expectedEndDate: true,
        deviceCount: true,
        budgetSetting: { select: { contractAmount: true } },
        _count: {
          select: {
            projectMembers: true,
            ganttTasks: true,
            weeklyItems: true,
            riskRegisterItems: true,
            documentFiles: true,
            budgetCategories: true,
          },
        },
      }),
    });
    const select = mocks.projectFindUnique.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("ganttTasks");
    expect(select).not.toHaveProperty("weeklyItems");
    expect(select).not.toHaveProperty("riskRegisterItems");
    expect(select).not.toHaveProperty("budgetCategories");

    expect(mocks.ganttTaskCount).toHaveBeenCalledWith({
      where: { projectId: "project-1", progress: { lt: 100 }, finishDate: { not: "", lt: statusDate } },
    });
    expect(mocks.weeklyItemCount).toHaveBeenCalledWith({
      where: { projectId: "project-1", progress: { lt: 100 } },
    });
    expect(mocks.riskCount).toHaveBeenCalledWith({
      where: { projectId: "project-1", level: "高" },
    });
    expect(mocks.todoCount).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        status: "OPEN",
        OR: [
          { targetAccountId: "user-1" },
          {
            targetAccountId: null,
            OR: [{ targetPersonName: "" }, { targetPersonName: "张三" }, { targetPersonName: null }],
          },
        ],
      },
    });
    expect(mocks.approvalCount).toHaveBeenCalledWith({
      where: {
        projectId: "project-1",
        status: "PENDING",
        OR: [
          { requesterAccountId: "user-1" },
          {
            nodes: {
              some: {
                status: "PENDING",
                assignments: { some: { accountId: "user-1", status: "PENDING" } },
              },
            },
          },
        ],
      },
    });

    expect(summary).toMatchObject({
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
        members: 5,
        tasks: 17,
        overdueTasks: 2,
        incompleteMatters: 3,
        matters: 6,
        highRisks: 1,
        risks: 4,
        documents: 3,
        openTodos: 4,
        pendingApprovals: 1,
      },
      modules: { budget: true },
    });
    expect(projectAssistantSummaryByteSize(summary!)).toBeLessThanOrEqual(PROJECT_ASSISTANT_SUMMARY_MAX_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(summary)).length).toBeLessThanOrEqual(2048);
  });

  it("marks budget as unavailable when the project has no budget setting or categories", async () => {
    mocks.projectFindUnique.mockResolvedValue({
      ...projectRow,
      budgetSetting: null,
      _count: { ...projectRow._count, budgetCategories: 0 },
    });

    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });

    expect(summary?.modules.budget).toBe(false);
  });

  it("truncates extreme project text so the serialized summary stays within 2KB", async () => {
    mocks.projectFindUnique.mockResolvedValue({
      ...projectRow,
      name: `超长项目名称${"测".repeat(800)}`,
      code: `CODE-${"X".repeat(400)}`,
      clientName: `超长客户名称${"客".repeat(600)}`,
      status: `STATUS-${"S".repeat(300)}`,
    });
    mocks.ganttTaskCount.mockResolvedValue(Number.MAX_SAFE_INTEGER);

    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });

    expect(summary).not.toBeNull();
    expect(projectAssistantSummaryByteSize(summary!)).toBeLessThanOrEqual(PROJECT_ASSISTANT_SUMMARY_MAX_BYTES);
    if (summary!.project) {
      expect(Array.from(summary!.project.name).length).toBeLessThanOrEqual(60);
      expect(Array.from(summary!.project.clientName).length).toBeLessThanOrEqual(40);
    }
    expect(summary!.counts.overdueTasks).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("derives the same lightweight shape from an already-built full context without new queries", () => {
    const summary = buildProjectAssistantSummaryFromContext(fullContext, { now });

    expect(summary).toMatchObject({
      generatedAt: "2026-12-15T08:00:00.000Z",
      project: { id: "project-1", name: "示例项目", statusLabel: "进行中" },
      counts: {
        members: 2,
        tasks: 20,
        overdueTasks: 3,
        incompleteMatters: 1,
        matters: 2,
        highRisks: 1,
        risks: 2,
        documents: 1,
        openTodos: 2,
        pendingApprovals: 1,
      },
      modules: { budget: true },
    });
    expect(projectAssistantSummaryByteSize(summary)).toBeLessThanOrEqual(PROJECT_ASSISTANT_SUMMARY_MAX_BYTES);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.hasProjectAccess).not.toHaveBeenCalled();
  });
});

describe("formatProjectAssistantSummaryPrompt", () => {
  it("embeds the compact summary JSON and guides the agent loop to Read Tools", async () => {
    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });
    const prompt = formatProjectAssistantSummaryPrompt(summary, { readToolsEnabled: true });

    const jsonLine = prompt.split("\n")[1];
    expect(JSON.parse(jsonLine)).toEqual(summary);
    expect(prompt).toContain("read.gantt.tasks");
    expect(prompt).toContain("read.matters.query");
    expect(prompt).toContain("read.risks.query");
    expect(prompt).toContain("不得根据摘要或历史对话编造明细");
    expect(jsonLine.length).toBeLessThanOrEqual(PROJECT_ASSISTANT_SUMMARY_MAX_BYTES);
  });

  it("keeps legacy mode free of Read Tools instructions and states the compatibility boundary", async () => {
    const summary = await buildProjectAssistantSummaryContext(user, "project-1", { now });
    const prompt = formatProjectAssistantSummaryPrompt(summary, { readToolsEnabled: false });

    expect(prompt).toContain("兼容回答模式");
    expect(prompt).not.toContain("必须调用对应只读工具");
    expect(prompt).toContain(JSON.stringify(summary));
  });

  it("explains the missing project selection when no summary is available", () => {
    expect(formatProjectAssistantSummaryPrompt(null, { readToolsEnabled: true })).toContain("未选择可访问的项目");
    expect(formatProjectAssistantSummaryPrompt(null, { readToolsEnabled: true })).toContain("选择项目");
    expect(formatProjectAssistantSummaryPrompt(null, { readToolsEnabled: true })).toContain("不得编造");
    expect(formatProjectAssistantSummaryPrompt(null)).toContain("不得编造");
  });
});
