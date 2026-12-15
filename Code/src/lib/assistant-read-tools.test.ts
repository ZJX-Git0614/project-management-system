import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const writeSpy = () => vi.fn();
  const model = <T extends Record<string, ReturnType<typeof vi.fn>>>(readMethods: T) => ({
    ...readMethods,
    create: writeSpy(),
    createMany: writeSpy(),
    update: writeSpy(),
    updateMany: writeSpy(),
    upsert: writeSpy(),
    delete: writeSpy(),
    deleteMany: writeSpy(),
  });
  return {
    hasProjectAccess: vi.fn(),
    userHasPermission: vi.fn(),
    getCurrentScheduleSnapshot: vi.fn(),
    resourceScheduleAnalysis: vi.fn(),
    serializeResourceConflict: vi.fn(),
    queryRagLite: vi.fn(),
    prisma: {
      project: model({ findUnique: vi.fn(), findMany: vi.fn() }),
      projectMember: model({ count: vi.fn(), findMany: vi.fn() }),
      projectGanttTask: model({ count: vi.fn(), findMany: vi.fn() }),
      weeklyItem: model({ count: vi.fn(), findMany: vi.fn() }),
      riskRegisterItem: model({ count: vi.fn(), findMany: vi.fn() }),
      projectDocumentFile: model({ count: vi.fn(), findMany: vi.fn() }),
      todoItem: model({ count: vi.fn() }),
      approvalWorkflowInstance: model({ count: vi.fn() }),
      projectBudgetCategory: model({ count: vi.fn(), findMany: vi.fn() }),
      projectBudgetItem: model({ count: vi.fn(), findMany: vi.fn() }),
      scheduleAnalysisRun: model({ findFirst: vi.fn() }),
      $transaction: writeSpy(),
    },
  };
});

vi.mock("@/lib/server-auth", () => ({ userHasPermission: mocks.userHasPermission }));
vi.mock("@/lib/project-access", () => ({ hasProjectAccess: mocks.hasProjectAccess }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/schedule-snapshot", () => ({ getCurrentScheduleSnapshot: mocks.getCurrentScheduleSnapshot }));
vi.mock("@/lib/gantt-resource-service", () => ({
  resourceScheduleAnalysis: mocks.resourceScheduleAnalysis,
  serializeResourceConflict: mocks.serializeResourceConflict,
}));
vi.mock("@/lib/raglite-client", () => ({ queryRagLite: mocks.queryRagLite }));

import {
  ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES,
  ASSISTANT_READ_TOOL_NAMES,
  ASSISTANT_READ_TOOLS,
  executeAssistantReadTool,
  getAssistantReadTool,
  getAssistantReadToolOpenAISchemas,
  isAssistantReadToolName,
  listAssistantReadTools,
} from "@/lib/assistant-read-tools";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

const user = {
  userId: "user-1",
  username: "admin",
  displayName: "管理员",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "REQUEST_APPROVAL",
} as AuthenticatedUser;

const ragRuntime = {
  retrievalEnabled: true,
  ragliteBaseUrl: "http://raglite.local",
  ragliteToken: "token",
  embeddingProvider: {
    id: "embedding-1",
    providerKind: "EMBEDDING",
    providerType: "OPENAI_COMPATIBLE",
    name: "向量模型",
    baseUrl: "http://embedding.local",
    model: "bge-m3",
    apiKey: "",
  },
  retrievalTopK: 6,
  chunkMaxSize: 2048,
  vectorDistanceMetric: "cosine",
  vectorSearchMultivector: true,
  vectorSearchQueryAdapter: true,
  rerankerEnabled: true,
} as AssistantRuntimeConfig;

const isoDay = (offsetDays: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const defaultProject = () => ({
  id: "project-1",
  name: "示例项目",
  code: "P001",
  clientName: "客户A",
  amountWan: 100,
  deviceCount: 5,
  repairCycleDays: 0,
  startDate: "2026-08-01",
  expectedEndDate: "2026-12-31",
  status: "IN_PROGRESS",
  ganttCalendarMode: "CALENDAR_DAYS",
  ganttRevision: 7,
  ganttBaselineVersion: 2,
  ganttBaselineState: "PUBLISHED",
  ganttBaselinePublishedAt: new Date("2026-08-01T00:00:00.000Z"),
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  budgetSetting: { contractAmount: 1_000_000, profitTargetRate: 10 },
});

const makeTask = (overrides: Record<string, unknown> = {}) => ({
  id: "task-1",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  projectId: "project-1",
  parentId: null,
  ownerMemberId: "member-1",
  taskCode: "Task1",
  taskCategory: "开发",
  taskName: "需求开发",
  taskDescription: "任务描述",
  startDate: isoDay(-20),
  finishDate: isoDay(-1),
  relativeStartOffsetDays: null,
  relativeFinishOffsetDays: null,
  earlyStartDate: isoDay(-20),
  earlyFinishDate: isoDay(-1),
  lateStartDate: isoDay(-20),
  lateFinishDate: isoDay(-1),
  totalFloatMinutes: 0,
  freeFloatMinutes: 0,
  scheduleStatus: "CRITICAL",
  scheduleCalculatedAt: new Date("2026-08-01T00:00:00.000Z"),
  durationDays: 20,
  durationMinutes: 9000,
  durationFormat: 7,
  actualStartDate: "",
  actualEndDate: "",
  estimatedWorkHours: 160,
  actualWorkHours: 60,
  progress: 40,
  predecessorTask: "",
  taskMode: "AUTO",
  startSlot: "AM",
  finishSlot: "PM",
  actualStartSlot: "AM",
  actualFinishSlot: "PM",
  parentBoundaryMode: "ROLLUP",
  schedulePriority: 500,
  userPriority: "MEDIUM",
  effectivePriority: "MEDIUM",
  effortDriven: false,
  parallelizable: false,
  isMilestone: false,
  externalUid: "",
  wbsCode: "1",
  outlineNumber: "1",
  calendarUid: "",
  constraintType: null,
  constraintDate: "",
  resourceNotBeforeDate: "",
  baselineStartDate: "",
  baselineFinishDate: "",
  baselineCost: 0,
  budgetAtCompletion: 0,
  actualCost: 0,
  budgetItemId: null,
  baselines: [],
  remark: "",
  sortOrder: 1,
  ownerMember: { id: "member-1", accountId: "user-1", personName: "张三", roleName: "开发" },
  ownerLinks: [],
  predecessorDependencies: [],
  ...overrides,
});

const scheduleSnapshotTask = (overrides: Record<string, unknown> = {}) => ({
  id: "task-1",
  databaseId: "task-1",
  externalUid: "",
  taskCode: "Task1",
  taskName: "需求开发",
  taskCategory: "开发",
  parentId: null,
  wbsCode: "1",
  outlineNumber: "1",
  startDate: isoDay(-20),
  finishDate: isoDay(-2),
  durationDays: 20,
  durationMinutes: 9000,
  durationFormat: 7,
  actualStartDate: "",
  actualEndDate: "",
  progress: 50,
  taskMode: "AUTO",
  isMilestone: false,
  calendarUid: "",
  constraintType: null,
  constraintDate: "",
  baselineStartDate: "",
  baselineFinishDate: "",
  baselineCost: 0,
  budgetAtCompletion: 0,
  actualCost: 0,
  baselines: [],
  dependencies: [],
  ...overrides,
});

const makeMatter = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: `matter-${index}`,
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  projectId: "project-1",
  matterCode: `Matter${String(index).padStart(3, "0")}`,
  sortOrder: index,
  title: `接口联调 ${index}`,
  ganttTaskId: null,
  taskName: "",
  description: "",
  dueDate: isoDay(5),
  status: "IN_PROGRESS",
  owner: "张三",
  priority: "HIGH",
  plannedStartDate: "",
  actualStartDate: "",
  plannedEndDate: "",
  actualEndDate: "",
  progress: 50,
  health: "AT_RISK",
  issueAndAction: "",
  dependency: "",
  risk: "",
  riskStatus: "NONE",
  remark: "",
  ganttTask: null,
  ganttTaskLinks: [],
  riskItems: [],
  riskLinks: [],
  ...overrides,
});

const makeRisk = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: `risk-${index}`,
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  projectId: "project-1",
  sortOrder: index,
  riskCode: `Risk${String(index).padStart(3, "0")}`,
  ganttTaskId: null,
  weeklyItemId: null,
  riskName: `交付延期风险 ${index}`,
  linkedItemName: "",
  category: "进度",
  trigger: "关键路径延期",
  probability: "中",
  impact: "高",
  level: "高",
  response: "增加资源并压缩关键路径",
  owner: "李四",
  status: "跟踪中",
  targetDate: isoDay(10),
  weeklyItem: null,
  weeklyItemLinks: [],
  ...overrides,
});

const makeBudgetItem = (overrides: Record<string, unknown> = {}) => ({
  id: "budget-item-1",
  projectId: "project-1",
  categoryId: "category-1",
  sortOrder: 1,
  title: "",
  groupName: "",
  person: "",
  personMonths: 0,
  monthlyCostPerPerson: 0,
  unitPrice: 0,
  sampleQuantity: 0,
  productionQuantity: 0,
  amount: 0,
  minRate: 0,
  maxRate: 0,
  defaultRate: 0,
  currentRate: 0,
  remark: "",
  ...overrides,
});

const defaultResourceAnalysis = () => ({
  context: {
    currentProject: { ganttRevision: 7 },
    summaries: [],
  },
  result: {
    snapshotHash: "snap-1",
    conflicts: [],
    candidates: [{
      kind: "FORMAL",
      changes: [],
      remainingConflicts: [],
      metrics: { totalShiftDays: 0, completionDate: "" },
    }],
  },
});

const WRITE_SPIES = () => [
  mocks.prisma.project.create,
  mocks.prisma.project.update,
  mocks.prisma.project.updateMany,
  mocks.prisma.project.delete,
  mocks.prisma.project.deleteMany,
  mocks.prisma.projectGanttTask.create,
  mocks.prisma.projectGanttTask.createMany,
  mocks.prisma.projectGanttTask.update,
  mocks.prisma.projectGanttTask.updateMany,
  mocks.prisma.projectGanttTask.upsert,
  mocks.prisma.projectGanttTask.delete,
  mocks.prisma.projectGanttTask.deleteMany,
  mocks.prisma.weeklyItem.create,
  mocks.prisma.weeklyItem.createMany,
  mocks.prisma.weeklyItem.update,
  mocks.prisma.weeklyItem.updateMany,
  mocks.prisma.weeklyItem.upsert,
  mocks.prisma.weeklyItem.delete,
  mocks.prisma.weeklyItem.deleteMany,
  mocks.prisma.riskRegisterItem.create,
  mocks.prisma.riskRegisterItem.createMany,
  mocks.prisma.riskRegisterItem.update,
  mocks.prisma.riskRegisterItem.updateMany,
  mocks.prisma.riskRegisterItem.upsert,
  mocks.prisma.riskRegisterItem.delete,
  mocks.prisma.riskRegisterItem.deleteMany,
  mocks.prisma.projectDocumentFile.create,
  mocks.prisma.projectDocumentFile.update,
  mocks.prisma.projectDocumentFile.delete,
  mocks.prisma.projectMember.create,
  mocks.prisma.projectMember.update,
  mocks.prisma.projectMember.delete,
  mocks.prisma.todoItem.create,
  mocks.prisma.todoItem.update,
  mocks.prisma.todoItem.delete,
  mocks.prisma.approvalWorkflowInstance.create,
  mocks.prisma.approvalWorkflowInstance.update,
  mocks.prisma.approvalWorkflowInstance.delete,
  mocks.prisma.projectBudgetCategory.create,
  mocks.prisma.projectBudgetCategory.update,
  mocks.prisma.projectBudgetCategory.delete,
  mocks.prisma.projectBudgetItem.create,
  mocks.prisma.projectBudgetItem.update,
  mocks.prisma.projectBudgetItem.delete,
  mocks.prisma.scheduleAnalysisRun.create,
  mocks.prisma.scheduleAnalysisRun.update,
  mocks.prisma.scheduleAnalysisRun.delete,
  mocks.prisma.$transaction,
];

const expectNoWrites = () => {
  for (const spy of WRITE_SPIES()) {
    expect(spy).not.toHaveBeenCalled();
  }
};

describe("assistant read tools (P2.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.prisma.project.findUnique.mockResolvedValue(defaultProject());
    mocks.prisma.project.findMany.mockResolvedValue([]);
    mocks.prisma.projectMember.count.mockResolvedValue(0);
    mocks.prisma.projectMember.findMany.mockResolvedValue([]);
    mocks.prisma.projectGanttTask.count.mockResolvedValue(0);
    mocks.prisma.projectGanttTask.findMany.mockResolvedValue([]);
    mocks.prisma.weeklyItem.count.mockResolvedValue(0);
    mocks.prisma.weeklyItem.findMany.mockResolvedValue([]);
    mocks.prisma.riskRegisterItem.count.mockResolvedValue(0);
    mocks.prisma.riskRegisterItem.findMany.mockResolvedValue([]);
    mocks.prisma.projectDocumentFile.count.mockResolvedValue(0);
    mocks.prisma.projectDocumentFile.findMany.mockResolvedValue([]);
    mocks.prisma.todoItem.count.mockResolvedValue(0);
    mocks.prisma.approvalWorkflowInstance.count.mockResolvedValue(0);
    mocks.prisma.projectBudgetCategory.count.mockResolvedValue(0);
    mocks.prisma.projectBudgetCategory.findMany.mockResolvedValue([]);
    mocks.prisma.projectBudgetItem.count.mockResolvedValue(0);
    mocks.prisma.projectBudgetItem.findMany.mockResolvedValue([]);
    mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue(null);
    mocks.getCurrentScheduleSnapshot.mockResolvedValue({
      schemaVersion: "1.0",
      sourceFileName: "当前计划",
      statusDate: isoDay(0),
      tasks: [],
      metadata: null,
    });
    mocks.resourceScheduleAnalysis.mockResolvedValue(defaultResourceAnalysis());
    mocks.serializeResourceConflict.mockImplementation((conflict: Record<string, unknown>) => ({
      ...conflict,
      tasks: [],
    }));
    mocks.queryRagLite.mockResolvedValue(null);
  });

  it("registers exactly the 8 specified read tools with READ risk and standard schemas", () => {
    expect(ASSISTANT_READ_TOOL_NAMES).toEqual([
      "read.project.summary",
      "read.gantt.tasks",
      "read.schedule.analysis",
      "read.earned_value.summary",
      "read.matters.query",
      "read.risks.query",
      "read.budget.summary",
      "read.members.and_docs",
    ]);
    expect(listAssistantReadTools()).toHaveLength(8);
    for (const tool of ASSISTANT_READ_TOOLS) {
      expect(tool.riskLevel).toBe("READ");
      expect(tool.parameters).toMatchObject({ type: "object", additionalProperties: false });
      expect(Array.isArray(tool.parameters.required)).toBe(true);
      expect(tool.permissions.length).toBeGreaterThan(0);
    }
    expect(getAssistantReadTool("read.project.summary")).not.toBeNull();
    expect(getAssistantReadTool("write.unknown")).toBeNull();
    expect(isAssistantReadToolName("read.risks.query")).toBe(true);
    expect(isAssistantReadToolName("risk.create")).toBe(false);

    const membersTool = getAssistantReadTool("read.members.and_docs")!;
    expect(membersTool.permissionMode).toBe("ANY");
    expect(membersTool.permissions).toEqual(["project-members:view", "project-documents:view"]);
    expect(membersTool.scopePermissions).toEqual({
      members: ["project-members:view"],
      documents: ["project-documents:view"],
      rag: ["project-documents:view"],
    });
    for (const tool of ASSISTANT_READ_TOOLS.filter((item) => item.name !== "read.members.and_docs")) {
      expect(tool.permissionMode).toBe("ALL");
    }

    const schemas = getAssistantReadToolOpenAISchemas();
    expect(schemas).toHaveLength(8);
    expect(schemas.map((schema) => schema.function.name)).toEqual([...ASSISTANT_READ_TOOL_NAMES]);
    for (const schema of schemas) {
      expect(schema.type).toBe("function");
      expect(schema.function.description).toMatch(/[\u4e00-\u9fa5]/);
      expect(schema.function.parameters).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("denies project access, missing permissions, bad args and unknown tools without querying data", async () => {
    const unknown = await executeAssistantReadTool({ user, projectId: "project-1", toolName: "read.unknown", args: {} });
    expect(unknown).toMatchObject({ ok: false, errorCode: "TOOL_NOT_FOUND" });

    mocks.hasProjectAccess.mockResolvedValue(false);
    const noAccess = await executeAssistantReadTool({ user, projectId: "project-1", toolName: "read.risks.query", args: {} });
    expect(noAccess).toMatchObject({ ok: false, errorCode: "PROJECT_ACCESS_DENIED" });
    expect(mocks.prisma.riskRegisterItem.findMany).not.toHaveBeenCalled();

    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.userHasPermission.mockImplementation(async (_user, key) => key === "project-info:view");
    const noPermission = await executeAssistantReadTool({ user, projectId: "project-1", toolName: "read.risks.query", args: {} });
    expect(noPermission).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect(mocks.prisma.riskRegisterItem.findMany).not.toHaveBeenCalled();

    mocks.userHasPermission.mockResolvedValue(true);
    const badStatus = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { status: "WHATEVER" },
    });
    expect(badStatus).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
    expect((badStatus as { validationErrors?: string[] }).validationErrors?.join(" ")).toContain("status");

    const badLimit = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.matters.query",
      args: { limit: "10" },
    });
    expect(badLimit).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });

    const badOffset = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.matters.query",
      args: { offset: -1 },
    });
    expect(badOffset).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });

    const mismatch = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.project.summary",
      args: { projectId: "project-2" },
    });
    expect(mismatch).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });

    const missingProject = await executeAssistantReadTool({
      user,
      projectId: "",
      toolName: "read.project.summary",
      args: {},
    });
    expect(missingProject).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
    expect(mocks.prisma.riskRegisterItem.findMany).not.toHaveBeenCalled();
  });

  it("enforces scope-specific permissions for read.members.and_docs (ANY entry + scope check)", async () => {
    // 只有成员查看权限：可以看 members，但不能看 documents / rag。
    mocks.userHasPermission.mockImplementation(async (_user, key) => key === "project-members:view");
    mocks.prisma.projectMember.count.mockResolvedValue(1);
    mocks.prisma.projectMember.findMany.mockResolvedValue([{
      id: "member-1",
      personName: "张三",
      roleName: "开发",
      accountId: "user-1",
      capacityHoursPerDay: 7.5,
      maxConcurrentAssignments: 2,
    }]);
    const members = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "members" },
    });
    expect(members).toMatchObject({ ok: true, toolName: "read.members.and_docs" });
    if (members.ok) {
      expect(members.data).toMatchObject({
        scope: "members",
        total: 1,
        hasMore: false,
        items: [{
          memberId: "member-1",
          personName: "张三",
          roleName: "开发",
          accountId: "user-1",
        }],
      });
    }
    const docsDenied = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "documents" },
    });
    expect(docsDenied).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect((docsDenied as { error: string }).error).toContain("project-documents:view");
    const ragDenied = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "rag", query: "验收" },
      runtime: ragRuntime,
    });
    expect(ragDenied).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });

    // 只有文档查看权限：可以看 documents，但不能看 members。
    mocks.userHasPermission.mockImplementation(async (_user, key) => key === "project-documents:view");
    const docsAllowed = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "documents" },
    });
    expect(docsAllowed).toMatchObject({ ok: true });
    const membersDenied = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "members" },
    });
    expect(membersDenied).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });

    // 两个权限都没有：入口 ANY 校验直接拒绝。
    mocks.userHasPermission.mockResolvedValue(false);
    const none = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "members" },
    });
    expect(none).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
    expect((none as { error: string }).error).toContain("之一");
  });

  it("read.project.summary hides contract amount without core-view and reports aligned counts", async () => {
    mocks.userHasPermission.mockImplementation(async (_user, key) => key === "project-info:view");
    mocks.prisma.projectMember.count.mockResolvedValue(4);
    mocks.prisma.projectGanttTask.count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if (where.isMilestone) return 1;
      if (where.finishDate) return 2;
      if (where.progress) return 3;
      return 10;
    });
    mocks.prisma.weeklyItem.count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => (where.progress ? 4 : 6));
    mocks.prisma.riskRegisterItem.count.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => (where.level ? 2 : 5));
    mocks.prisma.projectDocumentFile.count.mockResolvedValue(7);
    mocks.prisma.todoItem.count.mockResolvedValue(3);
    mocks.prisma.approvalWorkflowInstance.count.mockResolvedValue(2);
    mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue({
      id: "run-1",
      sourceFileName: "本周计划.mpp",
      statusDate: isoDay(0),
      status: "COMPLETED",
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
    });

    const hidden = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.project.summary",
      args: {},
    });
    expect(hidden).toMatchObject({ ok: true, toolName: "read.project.summary", riskLevel: "READ" });
    if (hidden.ok) {
      const project = hidden.data.project as Record<string, unknown>;
      expect(project).toMatchObject({
        id: "project-1",
        name: "示例项目",
        statusLabel: "进行中",
        ganttRevision: 7,
        contractAmountHidden: true,
      });
      expect(project.contractAmount).toBeUndefined();
      expect(project.amountWan).toBeUndefined();
      expect(hidden.data.counts).toEqual({
        members: 4,
        tasks: 10,
        overdueTasks: 2,
        incompleteTasks: 3,
        milestones: 1,
        matters: 6,
        incompleteMatters: 4,
        risks: 5,
        highRisks: 2,
        documents: 7,
        openTodos: 3,
        pendingApprovals: 2,
      });
      expect(hidden.data.latestAnalysis).toMatchObject({ id: "run-1", sourceFileName: "本周计划.mpp" });
      expect(hidden.summary).toContain("示例项目");
      expect(hidden.summary).toContain("延期 2");
    }
    expect(hidden.ok && JSON.stringify(hidden.data)).not.toContain("1000000");

    // 有 project-info:core-view 与 project-budget:view 时展示合同金额与预算计数。
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.prisma.projectBudgetCategory.count.mockResolvedValue(3);
    mocks.prisma.projectBudgetItem.count.mockResolvedValue(8);
    const visible = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.project.summary",
      args: {},
    });
    expect(visible).toMatchObject({ ok: true });
    if (visible.ok) {
      const project = visible.data.project as Record<string, unknown>;
      expect(project.contractAmount).toBe(1_000_000);
      expect(project.amountWan).toBe(100);
      expect(project.contractAmountHidden).toBeUndefined();
      expect(visible.data.counts).toMatchObject({ budgetCategories: 3, budgetItems: 8 });
    }
    expectNoWrites();
  });

  it("read.gantt.tasks paginates, filters and marks critical tasks", async () => {
    const t1 = makeTask({ id: "task-1", taskCode: "Task1", taskName: "需求开发", ownerMemberId: "member-1", ownerMember: { id: "member-1", accountId: "user-1", personName: "张三", roleName: "开发" } });
    const t2 = makeTask({
      id: "task-2",
      parentId: "task-1",
      taskCode: "Task1.1",
      taskName: "接口联调",
      ownerMemberId: "member-2",
      ownerMember: { id: "member-2", accountId: "user-2", personName: "李四", roleName: "测试" },
      scheduleStatus: "NORMAL",
      totalFloatMinutes: 2000,
      freeFloatMinutes: 1000,
      progress: 100,
      startDate: isoDay(-10),
      finishDate: isoDay(5),
      sortOrder: 2,
    });
    const t3 = makeTask({
      id: "task-3",
      taskCode: "Task2",
      taskName: "验收里程碑",
      ownerMemberId: "member-3",
      ownerMember: { id: "member-3", accountId: "user-3", personName: "王五", roleName: "项目经理" },
      scheduleStatus: "CRITICAL",
      totalFloatMinutes: 0,
      freeFloatMinutes: 0,
      progress: 0,
      isMilestone: true,
      startDate: isoDay(6),
      finishDate: isoDay(6),
      sortOrder: 3,
    });
    mocks.prisma.projectGanttTask.findMany.mockResolvedValue([t1, t2, t3]);

    const all = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: {},
    });
    expect(all).toMatchObject({ ok: true });
    if (all.ok) {
      expect(all.data).toMatchObject({ total: 3, hasMore: false, limit: 20, offset: 0, returned: 3 });
      const items = all.data.items as Array<Record<string, unknown>>;
      expect(items.map((item) => item.taskCode)).toEqual(["Task1", "Task1.1", "Task2"]);
      // 父任务负责人按后代汇总（李四、张三）；关键路径只标记未完成的叶子任务。
      expect(items[0]).toMatchObject({
        id: "task-1",
        taskName: "需求开发",
        ownerName: "李四、张三",
        progress: 40,
        durationDays: 20,
        parentCode: null,
        isCritical: false,
      });
      expect(items[1]).toMatchObject({ parentCode: "Task1", isCritical: false });
      expect(items[2]).toMatchObject({ parentCode: null, isCritical: true });
    }

    const paged = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { limit: 1, offset: 1 },
    });
    expect(paged).toMatchObject({ ok: true });
    if (paged.ok) {
      expect(paged.data).toMatchObject({ total: 3, hasMore: true, limit: 1, offset: 1, returned: 1 });
      expect((paged.data.items as Array<Record<string, unknown>>)[0].id).toBe("task-2");
    }

    const delayed = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { status: "DELAYED" },
    });
    expect(delayed.ok && (delayed.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-1"]);

    const milestone = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { status: "MILESTONE" },
    });
    expect(milestone.ok && (milestone.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-3"]);

    const incomplete = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { status: "INCOMPLETE" },
    });
    expect(incomplete.ok && (incomplete.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-1", "task-3"]);

    const byOwner = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { ownerName: "王" },
    });
    expect(byOwner.ok && (byOwner.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-3"]);

    const byCode = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { taskCodes: ["Task1"] },
    });
    expect(byCode.ok && (byCode.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-1"]);

    const byDepth = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.gantt.tasks",
      args: { depth: 2 },
    });
    expect(byDepth.ok && (byDepth.data.items as Array<Record<string, unknown>>).map((item) => item.id)).toEqual(["task-2"]);
    expectNoWrites();
  });

  it("read.schedule.analysis exposes critical path, overdue, resource conflicts, baseline drift and analysis run ids", async () => {
    const t1 = makeTask({
      id: "task-1",
      taskCode: "Task1",
      taskName: "需求开发",
      startDate: isoDay(-10),
      finishDate: isoDay(-2),
      baselineStartDate: isoDay(-13),
      baselineFinishDate: isoDay(-5),
      progress: 50,
      scheduleStatus: "CRITICAL",
      totalFloatMinutes: 0,
    });
    const t2 = makeTask({
      id: "task-2",
      taskCode: "Task2",
      taskName: "接口联调",
      ownerMemberId: "member-2",
      ownerMember: { id: "member-2", accountId: "user-2", personName: "李四", roleName: "测试" },
      startDate: isoDay(-5),
      finishDate: isoDay(5),
      progress: 0,
      scheduleStatus: "NORMAL",
      totalFloatMinutes: 2000,
      sortOrder: 2,
    });
    mocks.prisma.projectGanttTask.findMany.mockResolvedValue([t1, t2]);
    mocks.getCurrentScheduleSnapshot.mockResolvedValue({
      schemaVersion: "1.0",
      sourceFileName: "当前计划",
      statusDate: isoDay(0),
      tasks: [scheduleSnapshotTask()],
      metadata: null,
    });
    mocks.resourceScheduleAnalysis.mockResolvedValue({
      context: {
        currentProject: { ganttRevision: 7 },
        summaries: [{ id: "task-1", projectId: "project-1", projectName: "示例项目", taskCode: "Task1", taskName: "需求开发", startDate: isoDay(-10), finishDate: isoDay(-2), isCurrentProject: true }],
      },
      result: {
        snapshotHash: "snap-7",
        conflicts: [{ id: "conflict-1", taskIds: ["task-1"], ownerKey: "member:1" }],
        candidates: [{
          kind: "FORMAL",
          changes: [{ taskId: "task-2", startDate: isoDay(-4), finishDate: isoDay(6) }],
          remainingConflicts: [],
          metrics: { totalShiftDays: 2, completionDate: "2026-09-01" },
        }],
      },
    });
    mocks.prisma.scheduleAnalysisRun.findFirst.mockResolvedValue({
      id: "run-1",
      sourceFileName: "本周计划.mpp",
      statusDate: isoDay(0),
      status: "COMPLETED",
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      resultJson: JSON.stringify({
        summary: { errors: 1, warnings: 2, changedFields: 3 },
        issues: [
          { ruleId: "WARN", severity: "WARNING", taskCodes: ["Task2"], message: "警告", suggestion: "观察" },
          { ruleId: "ERR", severity: "ERROR", taskCodes: ["Task1"], message: "依赖循环", suggestion: "调整依赖" },
        ],
      }),
    });

    const result = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.schedule.analysis",
      args: {},
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.data.project).toMatchObject({ id: "project-1", revision: 7, ganttBaselineVersion: 2, ganttBaselineState: "PUBLISHED" });
    expect(result.data.criticalTaskTotal).toBe(1);
    const critical = result.data.criticalTasks as Array<Record<string, unknown>>;
    expect(critical).toHaveLength(1);
    expect(critical[0]).toMatchObject({ id: "task-1", taskCode: "Task1", ownerName: "张三", totalFloatDays: 0 });
    expect(result.data.overdue).toMatchObject({ count: 1, milestoneCount: 0 });
    expect((result.data.overdue as { items: Array<Record<string, unknown>> }).items[0]).toMatchObject({ id: "task-1", overdueDays: 2 });
    expect(result.data.resourceConflictTotal).toBe(1);
    expect(result.data.resourceOptimization).toMatchObject({
      revision: 7,
      snapshotHash: "snap-7",
      conflictCount: 1,
      candidates: [{ kind: "FORMAL", changeCount: 1, totalShiftDays: 2, completionDate: "2026-09-01", remainingConflictCount: 0 }],
    });
    expect(result.data.baselineDrift).toMatchObject({
      taskCountWithBaseline: 1,
      driftedTaskCount: 1,
      maxDelayDays: 3,
    });
    expect((result.data.baselineDrift as { topDrifts: Array<Record<string, unknown>> }).topDrifts[0]).toMatchObject({
      id: "task-1",
      startDriftDays: 3,
      finishDriftDays: 3,
    });
    expect(result.data.liveIssueTotal).toBeGreaterThanOrEqual(1);
    expect((result.data.liveIssues as Array<Record<string, unknown>>).some((issue) => issue.ruleId === "SCHEDULE_PROGRESS_OVERDUE")).toBe(true);
    expect(result.data.latestAnalysisRun).toMatchObject({
      id: "run-1",
      sourceFileName: "本周计划.mpp",
      issueTotal: 2,
    });
    const latestIssues = (result.data.latestAnalysisRun as { issues: Array<Record<string, unknown>> }).issues;
    expect(latestIssues[0]).toMatchObject({ ruleId: "ERR", severity: "ERROR", message: "依赖循环" });
    expect(result.summary).toContain("WBS 修订号 7");
    expect(result.summary).toContain("snap-7");

    mocks.resourceScheduleAnalysis.mockClear();
    const light = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.schedule.analysis",
      args: { includeResourceConflicts: false, includeBaselineDrift: false },
    });
    expect(light).toMatchObject({ ok: true });
    if (light.ok) {
      expect(light.data.baselineDrift).toBeNull();
      expect(light.data.resourceOptimization).toMatchObject({ revision: 7, snapshotHash: null, conflictCount: null, candidates: [] });
      expect((light.data.resourceOptimization as { note: string }).note).toContain("includeResourceConflicts=false");
    }
    expect(mocks.resourceScheduleAnalysis).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it("read.earned_value.summary returns EVM metrics with qualitative assessment", async () => {
    mocks.prisma.projectGanttTask.findMany.mockResolvedValue([
      {
        id: "task-1",
        taskCode: "Task1",
        taskName: "需求开发",
        parentId: null,
        startDate: isoDay(-10),
        finishDate: isoDay(10),
        durationDays: 21,
        progress: 50,
        isMilestone: false,
        baselineStartDate: "",
        baselineFinishDate: "",
        budgetAtCompletion: 100_000,
        actualCost: 40_000,
        estimatedWorkHours: 100,
        actualWorkHours: 50,
        budgetItemId: null,
      },
      {
        id: "task-2",
        taskCode: "Task2",
        taskName: "接口联调",
        parentId: null,
        startDate: isoDay(-10),
        finishDate: isoDay(10),
        durationDays: 21,
        progress: 100,
        isMilestone: false,
        baselineStartDate: "",
        baselineFinishDate: "",
        budgetAtCompletion: 50_000,
        actualCost: 50_000,
        estimatedWorkHours: 0,
        actualWorkHours: 0,
        budgetItemId: null,
      },
    ]);
    mocks.prisma.projectBudgetItem.findMany.mockResolvedValue([]);

    const result = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.earned_value.summary",
      args: { statusDate: isoDay(0) },
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      statusDate: isoDay(0),
      ev: 100_000,
      ac: 90_000,
      bac: 150_000,
      taskCount: 2,
    });
    expect(result.data.pv).toBeGreaterThan(0);
    expect(result.data.spi).toBeGreaterThan(1);
    expect(result.data.cpi).toBeGreaterThan(1);
    expect(typeof result.data.eac).toBe("number");
    expect(result.data.forecast).toMatchObject({ typical: expect.any(Object), atypical: expect.any(Object) });
    expect(result.data.assessment).toMatchObject({
      schedule: expect.stringContaining("进度超前"),
      cost: expect.stringContaining("成本节约"),
    });
    expect(result.summary).toContain("PV=");
    expect(result.summary).toContain("SPI=");

    const badDate = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.earned_value.summary",
      args: { statusDate: "2026/08/01" },
    });
    expect(badDate).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
    expectNoWrites();
  });

  it("read.matters.query applies filters and enforces limit <= 50 with total/hasMore", async () => {
    const matter = makeMatter(1, {
      ganttTask: { taskCode: "Task1" },
      ganttTaskLinks: [{ ganttTask: { taskCode: "Task2" } }, { ganttTask: { taskCode: "Task2" } }],
      riskItems: [{ riskCode: "Risk001" }],
      riskLinks: [{ riskItem: { riskCode: "Risk002" } }],
    });
    mocks.prisma.weeklyItem.count.mockResolvedValue(3);
    mocks.prisma.weeklyItem.findMany.mockResolvedValue([matter]);

    const filtered = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.matters.query",
      args: {
        keyword: "联调",
        owner: "张",
        priority: "HIGH",
        health: "AT_RISK",
        onlyOpen: true,
        startDate: "2026-08-01",
        endDate: "2026-08-31",
        limit: 2,
        offset: 1,
      },
    });
    expect(filtered).toMatchObject({ ok: true });
    if (filtered.ok) {
      expect(filtered.data).toMatchObject({ total: 3, hasMore: true, limit: 2, offset: 1, returned: 1 });
      expect((filtered.data.items as Array<Record<string, unknown>>)[0]).toMatchObject({
        id: "matter-1",
        matterCode: "Matter001",
        title: "接口联调 1",
        owner: "张三",
        progress: 50,
        health: "AT_RISK",
        healthLabel: "有风险",
        linkedTaskCodes: ["Task2"],
        linkedRiskCodes: ["Risk002"],
      });
    }
    const where = (mocks.prisma.weeklyItem.count.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.projectId).toBe("project-1");
    const and = where.AND as Array<Record<string, unknown>>;
    expect(and).toEqual(expect.arrayContaining([
      { owner: { contains: "张", mode: "insensitive" } },
      { priority: "HIGH" },
      { health: "AT_RISK" },
      { progress: { lt: 100 } },
      { dueDate: { gte: "2026-08-01", lte: "2026-08-31" } },
    ]));

    // limit=999 必须被强制截断为 50，findMany 也只取 50 条。
    mocks.prisma.weeklyItem.findMany.mockImplementation(async ({ take }: { take: number }) => (
      Array.from({ length: take }, (_, index) => makeMatter(index + 1))
    ));
    mocks.prisma.weeklyItem.count.mockResolvedValue(120);
    const clamped = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.matters.query",
      args: { limit: 999 },
    });
    expect(clamped).toMatchObject({ ok: true });
    if (clamped.ok) {
      expect(clamped.data).toMatchObject({ total: 120, hasMore: true, limit: 50, offset: 0 });
      const clampedItems = clamped.data.items as unknown[];
      expect(clampedItems.length).toBeLessThanOrEqual(50);
      expect(clamped.data.returned).toBe(clampedItems.length);
      if (clamped.data.truncated) expect(clamped.data.hasMore).toBe(true);
    }
    expect((mocks.prisma.weeklyItem.findMany.mock.calls.at(-1)![0] as { take: number; skip: number })).toMatchObject({ take: 50, skip: 0 });
    expectNoWrites();
  });

  it("read.risks.query paginates and protects responses to <= 12KB", async () => {
    mocks.prisma.riskRegisterItem.count.mockResolvedValue(3);
    mocks.prisma.riskRegisterItem.findMany.mockResolvedValue([
      makeRisk(1, {
        weeklyItem: { matterCode: "Matter001" },
        weeklyItemLinks: [{ weeklyItem: { matterCode: "Matter002" } }],
      }),
      makeRisk(2),
    ]);
    const paged = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.risks.query",
      args: { limit: 2, offset: 0 },
    });
    expect(paged).toMatchObject({ ok: true });
    if (paged.ok) {
      expect(paged.data).toMatchObject({ total: 3, hasMore: true, limit: 2, offset: 0, returned: 2 });
      expect((paged.data.items as Array<Record<string, unknown>>)[0]).toMatchObject({
        id: "risk-1",
        riskCode: "Risk001",
        riskName: "交付延期风险 1",
        level: "高",
        status: "跟踪中",
        owner: "李四",
        mitigationPlan: "增加资源并压缩关键路径",
        linkedMatterCodes: ["Matter002"],
      });
    }
    expect(mocks.prisma.riskRegisterItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2, skip: 0 }));

    // 超长 mitigationPlan 触发 12KB 保护：裁剪 items，保留 total 并标记 truncated/hasMore。
    const huge = Array.from({ length: 10 }, (_, index) => makeRisk(index + 1, { response: "长".repeat(3_000) }));
    mocks.prisma.riskRegisterItem.count.mockResolvedValue(10);
    mocks.prisma.riskRegisterItem.findMany.mockResolvedValue(huge);
    const guarded = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.risks.query",
      args: { limit: 10 },
    });
    expect(guarded).toMatchObject({ ok: true });
    if (guarded.ok) {
      const bytes = Buffer.byteLength(JSON.stringify(guarded.data), "utf8");
      expect(bytes).toBeLessThanOrEqual(ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES);
      expect(guarded.data.truncated).toBe(true);
      expect(guarded.data.total).toBe(10);
      expect(guarded.data.hasMore).toBe(true);
      const items = guarded.data.items as Array<Record<string, unknown>>;
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(10);
      expect(guarded.data.returned).toBe(items.length);
    }
    expectNoWrites();
  });

  it("read.budget.summary aggregates categories, hides contract amount without core-view and filters items", async () => {
    mocks.prisma.projectBudgetCategory.findMany.mockResolvedValue([
      {
        id: "category-1",
        name: "人力",
        kind: "MANPOWER",
        sortOrder: 1,
        items: [
          makeBudgetItem({ id: "bi-1", title: "开发人力", person: "张三", groupName: "开发组", personMonths: 2, monthlyCostPerPerson: 10_000 }),
        ],
      },
      {
        id: "category-2",
        name: "采购",
        kind: "PURCHASE",
        sortOrder: 2,
        items: [
          makeBudgetItem({ id: "bi-2", title: "服务器", unitPrice: 100, sampleQuantity: 1, productionQuantity: 2 }),
        ],
      },
    ]);

    mocks.userHasPermission.mockResolvedValue(true);
    const full = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.budget.summary",
      args: { includeItems: true, limit: 1 },
    });
    expect(full).toMatchObject({ ok: true });
    if (full.ok) {
      expect(full.data).toMatchObject({
        contractAmount: 1_000_000,
        contractAmountHidden: false,
        totalBudget: 20_300,
        filteredSubtotal: 20_300,
        itemTotal: 2,
        limit: 1,
        hasMore: true,
        returned: 1,
      });
      expect(full.data.categories).toEqual([
        { id: "category-1", name: "人力", kind: "MANPOWER", itemCount: 1, subtotal: 20_000 },
        { id: "category-2", name: "采购", kind: "PURCHASE", itemCount: 1, subtotal: 300 },
      ]);
      expect((full.data.items as Array<Record<string, unknown>>)[0]).toMatchObject({
        id: "bi-1",
        categoryName: "人力",
        title: "开发人力",
        person: "张三",
        subtotal: 20_000,
      });
    }

    const keyword = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.budget.summary",
      args: { includeItems: true, keyword: "服务器", categoryName: "采购" },
    });
    expect(keyword).toMatchObject({ ok: true });
    if (keyword.ok) {
      expect(keyword.data).toMatchObject({ itemTotal: 1, filteredSubtotal: 300 });
      expect(keyword.data.categories).toEqual([{ id: "category-2", name: "采购", kind: "PURCHASE", itemCount: 1, subtotal: 300 }]);
    }

    // 没有 project-info:core-view：合同金额、利润率与剩余预算均隐藏。
    mocks.userHasPermission.mockImplementation(async (_user, key) => key === "project-budget:view");
    const hidden = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.budget.summary",
      args: {},
    });
    expect(hidden).toMatchObject({ ok: true });
    if (hidden.ok) {
      expect(hidden.data).toMatchObject({
        contractAmount: null,
        contractAmountHidden: true,
        profitTargetRate: null,
        includeItems: false,
        items: [],
        hasMore: false,
      });
      expect(hidden.summary).toContain("合同金额已按权限隐藏");
    }
    expectNoWrites();
  });

  it("read.members.and_docs lists documents with directories and retrieves RAG chunks", async () => {
    mocks.userHasPermission.mockResolvedValue(true);
    const doc = {
      id: "doc-1",
      originalName: "需求说明书.docx",
      directoryKey: "design",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 12_000,
      uploadedBy: "张三",
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
    };
    mocks.prisma.projectDocumentFile.count.mockResolvedValue(3);
    mocks.prisma.projectDocumentFile.findMany
      .mockResolvedValueOnce([doc])
      .mockResolvedValueOnce([{ directoryKey: "design" }, { directoryKey: "design" }, { directoryKey: "plan" }]);
    const docs = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "documents", query: "需求", limit: 1 },
    });
    expect(docs).toMatchObject({ ok: true });
    if (docs.ok) {
      expect(docs.data).toMatchObject({
        scope: "documents",
        total: 3,
        hasMore: true,
        limit: 1,
        returned: 1,
        directories: [{ directoryKey: "design", count: 2 }, { directoryKey: "plan", count: 1 }],
      });
      expect((docs.data.items as Array<Record<string, unknown>>)[0]).toMatchObject({
        documentId: "doc-1",
        name: "需求说明书.docx",
        directoryKey: "design",
        uploadedBy: "张三",
      });
    }

    mocks.queryRagLite.mockResolvedValue({
      answer: "验收需覆盖接口联调。",
      chunks: [
        { content: "片段1", metadata: { source: "需求说明书.docx" } },
        { content: "片段2" },
        { content: "片段3" },
      ],
    });
    const rag = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "rag", query: "验收", limit: 2 },
      runtime: ragRuntime,
    });
    expect(rag).toMatchObject({ ok: true });
    if (rag.ok) {
      expect(rag.data).toMatchObject({
        scope: "rag",
        query: "验收",
        available: true,
        answer: "验收需覆盖接口联调。",
        total: 3,
        hasMore: true,
        limit: 2,
        returned: 2,
      });
      expect((rag.data.chunks as Array<Record<string, unknown>>).map((chunk) => chunk.content)).toEqual(["片段1", "片段2"]);
    }
    expect(mocks.queryRagLite).toHaveBeenCalledWith(
      { query: "验收", projectId: "project-1", categories: ["project-document", "project-task", "weekly-item", "risk", "budget"] },
      ragRuntime,
      undefined,
    );

    // 未启用检索时返回可解释的 available=false，而不是抛错。
    mocks.queryRagLite.mockClear();
    const unavailable = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "rag", query: "验收" },
      runtime: { ...ragRuntime, retrievalEnabled: false },
    });
    expect(unavailable).toMatchObject({ ok: true });
    if (unavailable.ok) {
      expect(unavailable.data).toMatchObject({ available: false, chunks: [], total: 0 });
      expect(unavailable.data.note).toContain("RAGLite");
    }
    expect(mocks.queryRagLite).not.toHaveBeenCalled();

    const missingQuery = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "read.members.and_docs",
      args: { scope: "rag" },
      runtime: ragRuntime,
    });
    expect(missingQuery).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
    expectNoWrites();
  });

  it("executes all read tools without calling any database write method", async () => {
    const calls = [
      { toolName: "read.project.summary", args: {} },
      { toolName: "read.gantt.tasks", args: {} },
      { toolName: "read.schedule.analysis", args: {} },
      { toolName: "read.earned_value.summary", args: {} },
      { toolName: "read.matters.query", args: {} },
      { toolName: "read.risks.query", args: {} },
      { toolName: "read.budget.summary", args: {} },
      { toolName: "read.members.and_docs", args: { scope: "members" } },
      { toolName: "read.members.and_docs", args: { scope: "documents" } },
      { toolName: "read.members.and_docs", args: { scope: "rag", query: "验收" }, runtime: ragRuntime },
    ];
    for (const call of calls) {
      const result = await executeAssistantReadTool({
        user,
        projectId: "project-1",
        toolName: call.toolName,
        args: call.args,
        runtime: "runtime" in call ? call.runtime : undefined,
      });
      expect(result).toMatchObject({ ok: true });
    }
    expectNoWrites();
  });

  it("keeps the read-only surface limited to whitelisted tool names", async () => {
    const writeLike = await executeAssistantReadTool({
      user,
      projectId: "project-1",
      toolName: "gantt.progress.update",
      args: { taskId: "task-1", progress: 80 },
    });
    expect(writeLike).toMatchObject({ ok: false, errorCode: "TOOL_NOT_FOUND" });
    expectNoWrites();
  });
});
