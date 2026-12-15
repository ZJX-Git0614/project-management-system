import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureMutableProject: vi.fn(),
  requireUser: vi.fn(),
  userHasPermission: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  getGanttPlanMutationBlockReasonForActor: vi.fn(),
  insertProjectGanttTasks: vi.fn(),
  copyProjectGanttTasks: vi.fn(),
  moveProjectGanttTaskBranches: vi.fn(),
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
  insertProjectGanttTasks: mocks.insertProjectGanttTasks,
  copyProjectGanttTasks: mocks.copyProjectGanttTasks,
  moveProjectGanttTaskBranches: mocks.moveProjectGanttTaskBranches,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { projectMember: { findFirst: mocks.projectMemberFindFirst } },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

describe("POST /api/projects/:id/gantt-tasks/structure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.getGanttPlanMutationBlockReasonForActor.mockResolvedValue(null);
    mocks.insertProjectGanttTasks.mockResolvedValue({ createdTaskIds: ["new-1"] });
    mocks.copyProjectGanttTasks.mockResolvedValue({ createdTaskIds: ["copy-1"] });
    mocks.moveProjectGanttTaskBranches.mockResolvedValue({ movedTaskIds: ["task-1"] });
  });

  const run = async (body: Record<string, unknown>) => {
    const { POST } = await import("./route");
    return POST(new NextRequest("http://localhost/api/projects/project-1/gantt-tasks/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: "project-1" }) });
  };

  it("returns 403 for a non-member before inserting tasks", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const response = await run({ operation: "INSERT", placement: "CHILD_LAST", anchorTaskId: "task-1" });

    expect(response.status).toBe(403);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.insertProjectGanttTasks).not.toHaveBeenCalled();
  });

  it("checks the operation permission before the project access lookup", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const response = await run({ operation: "MOVE", sourceTaskIds: ["task-1"], position: "AFTER", anchorTaskId: "task-2" });

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(member, "project-gantt:edit");
    expect(mocks.projectMemberFindFirst).not.toHaveBeenCalled();
    expect(mocks.moveProjectGanttTaskBranches).not.toHaveBeenCalled();
  });

  it("returns 400 for an unsupported operation requested by a project member", async () => {
    const response = await run({ operation: "UNKNOWN" });

    expect(response.status).toBe(400);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
  });

  it("moves branches for an authorized project member", async () => {
    const response = await run({
      operation: "MOVE",
      sourceTaskIds: ["task-1"],
      position: "AFTER",
      anchorTaskId: "task-2",
    });

    expect(response.status).toBe(200);
    expect(mocks.moveProjectGanttTaskBranches).toHaveBeenCalledWith({
      projectId: "project-1",
      sourceTaskIds: ["task-1"],
      anchorTaskId: "task-2",
      position: "AFTER",
      operator: "项目成员",
    });
  });
});
