import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureMutableProject: vi.fn(),
  getAuthenticatedUser: vi.fn(),
  userHasPermission: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  projectFindUnique: vi.fn(),
  projectBudgetItemFindMany: vi.fn(),
  getOrderedGanttTasks: vi.fn(),
  serializeGanttTaskList: vi.fn(),
  projectGanttTaskCount: vi.fn(),
  projectGanttTaskUpdate: vi.fn(),
  projectBudgetItemCount: vi.fn(),
  operationHistoryCreate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/api-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-utils")>();
  return { ...actual, ensureMutableProject: mocks.ensureMutableProject };
});
vi.mock("@/lib/gantt-task-service", () => ({
  getOrderedGanttTasks: mocks.getOrderedGanttTasks,
  serializeGanttTaskList: mocks.serializeGanttTaskList,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    projectGanttTask: {
      count: mocks.projectGanttTaskCount,
      update: mocks.projectGanttTaskUpdate,
    },
    projectBudgetItem: {
      count: mocks.projectBudgetItemCount,
      findMany: mocks.projectBudgetItemFindMany,
    },
    operationHistory: { create: mocks.operationHistoryCreate },
    $transaction: mocks.transaction,
  },
}));

describe("PUT /api/projects/:id/earned-value", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue({ displayName: "管理员", assignedRoleNames: ["管理员"] });
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.projectGanttTaskCount.mockResolvedValue(1);
    mocks.projectBudgetItemCount.mockResolvedValue(1);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", amountWan: 100 });
    mocks.projectBudgetItemFindMany.mockResolvedValue([]);
    mocks.getOrderedGanttTasks.mockResolvedValue([]);
    mocks.serializeGanttTaskList.mockReturnValue([]);
    mocks.projectGanttTaskUpdate.mockReturnValue({ operation: "update-task" });
    mocks.operationHistoryCreate.mockReturnValue({ operation: "create-history" });
    mocks.transaction.mockResolvedValue([]);
  });

  it("updates cost fields but never overwrites work hours owned by WBS", async () => {
    const { PUT } = await import("./route");
    const request = new Request("http://localhost/api/projects/project-1/earned-value", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entries: [{
          taskId: "task-1",
          budgetItemId: "budget-1",
          budgetAtCompletion: 1200,
          actualCost: 430,
          estimatedWorkHours: 999,
          actualWorkHours: 888,
        }],
      }),
    });

    const response = await PUT(request as never, { params: Promise.resolve({ id: "project-1" }) });

    expect(response.status).toBe(200);
    expect(mocks.projectGanttTaskUpdate).toHaveBeenCalledWith({
      where: { id: "task-1", projectId: "project-1" },
      data: {
        budgetAtCompletion: 1200,
        actualCost: 430,
        budgetItemId: "budget-1",
      },
    });
    expect(mocks.projectGanttTaskUpdate.mock.calls[0][0].data).not.toHaveProperty("estimatedWorkHours");
    expect(mocks.projectGanttTaskUpdate.mock.calls[0][0].data).not.toHaveProperty("actualWorkHours");
  });

  it("rejects writes without earned-value edit permission", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { PUT } = await import("./route");
    const request = new Request("http://localhost/api/projects/project-1/earned-value", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: [] }),
    });

    const response = await PUT(request as never, { params: Promise.resolve({ id: "project-1" }) });

    expect(response.status).toBe(403);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-member before updating earned-value cost fields", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({
      userId: "outsider-1",
      displayName: "外部人员",
      assignedRoleNames: ["项目成员"],
    });
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const { PUT } = await import("./route");
    const request = new Request("http://localhost/api/projects/project-1/earned-value", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: [] }),
    });

    const response = await PUT(request as never, { params: Promise.resolve({ id: "project-1" }) });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.projectGanttTaskUpdate).not.toHaveBeenCalled();
  });
});

describe("GET /api/projects/:id/earned-value", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue({
      userId: "member-1",
      displayName: "项目成员",
      assignedRoleNames: ["项目成员"],
    });
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", amountWan: 100 });
    mocks.projectBudgetItemFindMany.mockResolvedValue([]);
    mocks.getOrderedGanttTasks.mockResolvedValue([]);
    mocks.serializeGanttTaskList.mockReturnValue([]);
  });

  it("returns 403 for a non-member requesting earned value of another project", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const { GET } = await import("./route");
    const response = await GET(
      new NextRequest("http://localhost/api/projects/project-1/earned-value"),
      { params: Promise.resolve({ id: "project-1" }) },
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.projectBudgetItemFindMany).not.toHaveBeenCalled();
  });

  it("requires earned-value:view instead of a bare JWT", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { GET } = await import("./route");
    const response = await GET(
      new NextRequest("http://localhost/api/projects/project-1/earned-value"),
      { params: Promise.resolve({ id: "project-1" }) },
    );

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.objectContaining({ userId: "member-1" }), "earned-value:view");
    expect(mocks.projectMemberFindFirst).not.toHaveBeenCalled();
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });

  it("returns earned value for an authorized project member", async () => {
    const { GET } = await import("./route");
    const response = await GET(
      new NextRequest("http://localhost/api/projects/project-1/earned-value"),
      { params: Promise.resolve({ id: "project-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.projectFindUnique).toHaveBeenCalledWith({
      where: { id: "project-1" },
      select: { id: true, amountWan: true },
    });
  });
});
