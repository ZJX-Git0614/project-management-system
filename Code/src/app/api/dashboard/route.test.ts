import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  accessibleProjectWhere: vi.fn(),
  projectFindMany: vi.fn(),
  projectMemberCount: vi.fn(),
  weeklyItemCount: vi.fn(),
  weeklyItemGroupBy: vi.fn(),
  todoItemGroupBy: vi.fn(),
  operationHistoryFindMany: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof Response,
}));
vi.mock("@/lib/project-access", () => ({
  accessibleProjectWhere: mocks.accessibleProjectWhere,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findMany: mocks.projectFindMany },
    projectMember: { count: mocks.projectMemberCount },
    weeklyItem: { count: mocks.weeklyItemCount, groupBy: mocks.weeklyItemGroupBy },
    todoItem: { groupBy: mocks.todoItemGroupBy },
    operationHistory: { findMany: mocks.operationHistoryFindMany },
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

describe("GET /api/dashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.accessibleProjectWhere.mockReturnValue(memberScope);
    mocks.projectFindMany.mockResolvedValue([{ status: "IN_PROGRESS" }, { status: "DRAFT" }]);
    mocks.projectMemberCount.mockResolvedValue(3);
    mocks.weeklyItemCount.mockResolvedValue(5);
    mocks.weeklyItemGroupBy.mockResolvedValue([{ status: "IN_PROGRESS", _count: 5 }]);
    mocks.todoItemGroupBy.mockResolvedValue([{ status: "OPEN", _count: 2 }]);
    mocks.operationHistoryFindMany.mockResolvedValue([
      {
        id: "history-1",
        projectId: "project-1",
        project: { id: "project-1", name: "示例项目" },
        entityType: "PROJECT",
        entityId: "project-1",
        actionType: "UPDATE",
        operator: "张三",
        detail: "更新项目",
        createdAt: new Date("2026-12-15T00:00:00.000Z"),
      },
    ]);
  });

  it("returns 403 without project-list view permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/dashboard") as never);

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-list:view");
    expect(mocks.projectFindMany).not.toHaveBeenCalled();
    expect(mocks.accessibleProjectWhere).not.toHaveBeenCalled();
  });

  it("scopes every dashboard statistic to the accessible project filter", async () => {
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/dashboard") as never);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.accessibleProjectWhere).toHaveBeenCalledWith(memberUser);
    expect(mocks.projectFindMany).toHaveBeenCalledWith({
      where: memberScope,
      select: { status: true },
    });
    expect(mocks.projectMemberCount).toHaveBeenCalledWith({ where: { project: memberScope } });
    expect(mocks.weeklyItemCount).toHaveBeenCalledWith({ where: { project: memberScope } });
    expect(mocks.weeklyItemGroupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { project: memberScope },
      _count: true,
    });
    expect(mocks.todoItemGroupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { project: memberScope },
      _count: true,
    });
    expect(mocks.operationHistoryFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { project: memberScope },
    }));
    expect(payload.data).toMatchObject({
      totalProjects: 2,
      totalMembers: 3,
      totalWeeklyItems: 5,
      projectsByStatus: { DRAFT: 1, IN_PROGRESS: 1, COMPLETED: 0, VOIDED: 0 },
      weeklyItemsByStatus: { IN_PROGRESS: 5 },
      todoCounts: { OPEN: 2 },
    });
    expect(payload.data.recentHistory[0]).toMatchObject({ id: "history-1", projectName: "示例项目" });
  });
});
