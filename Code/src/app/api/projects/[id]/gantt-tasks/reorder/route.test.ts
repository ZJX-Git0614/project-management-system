import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureMutableProject: vi.fn(),
  requireUser: vi.fn(),
  userHasPermission: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  taskFindMany: vi.fn(),
  taskUpdate: vi.fn(),
  projectUpdate: vi.fn(),
  transaction: vi.fn(),
  getGanttPlanMutationBlockReasonForActor: vi.fn(),
  renumberProjectGanttTaskCodes: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requireUser: mocks.requireUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/api-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-utils")>();
  return { ...actual, ensureMutableProject: mocks.ensureMutableProject };
});
vi.mock("@/lib/gantt-baseline-service", () => ({
  getGanttPlanMutationBlockReasonForActor: mocks.getGanttPlanMutationBlockReasonForActor,
}));
vi.mock("@/lib/gantt-task-service", () => ({
  renumberProjectGanttTaskCodes: mocks.renumberProjectGanttTaskCodes,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    projectGanttTask: {
      findMany: mocks.taskFindMany,
      update: mocks.taskUpdate,
    },
    project: { update: mocks.projectUpdate },
    $transaction: mocks.transaction,
  },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

describe("PUT /api/projects/:id/gantt-tasks/reorder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.getGanttPlanMutationBlockReasonForActor.mockResolvedValue(null);
    mocks.taskFindMany.mockResolvedValue([{ id: "task-1" }, { id: "task-2" }]);
    mocks.taskUpdate.mockImplementation((args) => ({ operation: "update-task", args }));
    mocks.projectUpdate.mockImplementation((args) => ({ operation: "update-project", args }));
    mocks.transaction.mockResolvedValue([]);
    mocks.renumberProjectGanttTaskCodes.mockResolvedValue(undefined);
  });

  const run = async (taskIds: string[]) => {
    const { PUT } = await import("./route");
    return PUT(new NextRequest("http://localhost/api/projects/project-1/gantt-tasks/reorder", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskIds }),
    }), { params: Promise.resolve({ id: "project-1" }) });
  };

  it("returns 403 for a non-member before reading or reordering tasks", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const response = await run(["task-1"]);

    expect(response.status).toBe(403);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.taskFindMany).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects cross-project task ids before opening a transaction", async () => {
    mocks.taskFindMany.mockResolvedValue([{ id: "task-1" }]);
    const response = await run(["task-1", "task-from-project-2"]);
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toMatchObject({ success: false, error: "甘特任务不存在" });
    expect(mocks.taskFindMany).toHaveBeenCalledWith({
      where: { projectId: "project-1", id: { in: ["task-1", "task-from-project-2"] } },
      select: { id: true },
    });
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("scopes every sort-order update by projectId", async () => {
    const response = await run(["task-1", "task-2"]);

    expect(response.status).toBe(200);
    expect(mocks.taskUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: "task-1", projectId: "project-1" },
      data: { sortOrder: 1 },
    });
    expect(mocks.taskUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: "task-2", projectId: "project-1" },
      data: { sortOrder: 2 },
    });
    expect(mocks.renumberProjectGanttTaskCodes).toHaveBeenCalledWith("project-1");
  });
});
