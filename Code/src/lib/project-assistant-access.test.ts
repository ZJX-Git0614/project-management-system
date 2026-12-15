import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasProjectAccess: vi.fn(),
  accessibleProjectWhere: vi.fn(),
  projectFindMany: vi.fn(),
  projectFindUnique: vi.fn(),
  todoFindMany: vi.fn(),
  scheduleMetadataFindUnique: vi.fn(),
  scheduleAnalysisFindMany: vi.fn(),
}));

vi.mock("@/lib/project-access", () => ({
  hasProjectAccess: mocks.hasProjectAccess,
  accessibleProjectWhere: mocks.accessibleProjectWhere,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findMany: mocks.projectFindMany, findUnique: mocks.projectFindUnique },
    todoItem: { findMany: mocks.todoFindMany },
    projectScheduleImportMetadata: { findUnique: mocks.scheduleMetadataFindUnique },
    scheduleAnalysisRun: { findMany: mocks.scheduleAnalysisFindMany },
  },
}));

const memberUser = {
  userId: "user-1",
  username: "zhangsan",
  displayName: "张三",
  assignedRoleNames: ["项目成员"],
  assistantAccessMode: "REQUEST_APPROVAL",
};
const memberScope = {
  projectMembers: { some: { OR: [{ accountId: "user-1" }, { accountId: null, personName: "张三" }] } },
};

const portfolioProject = {
  id: "project-mine",
  name: "我的项目",
  code: "P001",
  clientName: "客户A",
  amountWan: 10,
  status: "IN_PROGRESS",
  startDate: "2026-01-01",
  expectedEndDate: "2026-12-31",
};

describe("buildProjectAssistantContext project access defense", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accessibleProjectWhere.mockReturnValue(memberScope);
    mocks.projectFindMany.mockResolvedValue([portfolioProject]);
    mocks.todoFindMany.mockResolvedValue([]);
    mocks.scheduleMetadataFindUnique.mockResolvedValue(null);
    mocks.scheduleAnalysisFindMany.mockResolvedValue([]);
  });

  it("does not build project data for a project the user cannot access", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false);
    const { buildProjectAssistantContext } = await import("./project-assistant");

    const context = await buildProjectAssistantContext({ user: memberUser, projectId: "project-other" });

    expect(mocks.hasProjectAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "project-other",
    );
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.scheduleMetadataFindUnique).not.toHaveBeenCalled();
    expect(context.project).toBeNull();
    expect(context.portfolio.projects.map((project) => project.id)).toEqual(["project-mine"]);
    expect(mocks.accessibleProjectWhere).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      displayName: "张三",
    }));
  });

  it("loads the requested project for a member with access", async () => {
    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue({
      id: "project-1",
      name: "示例项目",
      code: "P001",
      clientName: "客户A",
      amountWan: 10,
      deviceCount: 1,
      startDate: "2026-01-01",
      expectedEndDate: "2026-12-31",
      status: "IN_PROGRESS",
      projectMembers: [],
      ganttTasks: [],
      weeklyItems: [],
      budgetCategories: [],
      budgetSetting: null,
      riskRegisterItems: [],
      documentFiles: [],
      todos: [],
      operationHistories: [],
      approvalInstances: [],
      collaborationThreads: [],
    });
    const { buildProjectAssistantContext } = await import("./project-assistant");

    const context = await buildProjectAssistantContext({ user: memberUser, projectId: "project-1" });

    expect(mocks.projectFindUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "project-1" },
    }));
    expect(context.project).toMatchObject({ id: "project-1", name: "示例项目" });
  });
});
