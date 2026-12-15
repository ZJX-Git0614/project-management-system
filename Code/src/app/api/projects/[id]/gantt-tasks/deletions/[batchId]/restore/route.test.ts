import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class GanttRevisionConflictError extends Error {
    code = "GANTT_REVISION_CONFLICT";
  }
  return {
    ensureMutableProject: vi.fn(),
    requireUser: vi.fn(),
    userHasPermission: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    getGanttPlanMutationBlockReasonForActor: vi.fn(),
    restoreGanttTaskDeletionBatch: vi.fn(),
    GanttRevisionConflictError,
  };
});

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
  restoreGanttTaskDeletionBatch: mocks.restoreGanttTaskDeletionBatch,
  GanttRevisionConflictError: mocks.GanttRevisionConflictError,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { projectMember: { findFirst: mocks.projectMemberFindFirst } },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

const run = async (batchId: string) => {
  const { POST } = await import("./route");
  return POST(
    new NextRequest(`http://localhost/api/projects/project-1/gantt-tasks/deletions/${batchId}/restore`, { method: "POST" }),
    { params: Promise.resolve({ id: "project-1", batchId }) },
  );
};

describe("POST /api/projects/:id/gantt-tasks/deletions/:batchId/restore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.getGanttPlanMutationBlockReasonForActor.mockResolvedValue(null);
    mocks.restoreGanttTaskDeletionBatch.mockResolvedValue({ restoredTaskCount: 1, warnings: [] });
  });

  it("returns 403 for a non-member before restoring a deletion batch", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const response = await run("batch-1");

    expect(response.status).toBe(403);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.restoreGanttTaskDeletionBatch).not.toHaveBeenCalled();
  });

  it("passes both projectId and batchId so the service can scope the batch lookup", async () => {
    mocks.restoreGanttTaskDeletionBatch.mockRejectedValue(new Error("删除批次不存在"));
    const response = await run("batch-from-project-2");
    const body = await response.json();

    expect(mocks.restoreGanttTaskDeletionBatch).toHaveBeenCalledWith({
      projectId: "project-1",
      batchId: "batch-from-project-2",
      operator: "项目成员",
      operatorUserId: "member-1",
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ success: false, error: "删除批次不存在" });
  });

  it("restores a batch for an authorized project member", async () => {
    const response = await run("batch-1");

    expect(response.status).toBe(200);
    expect(mocks.restoreGanttTaskDeletionBatch).toHaveBeenCalledWith({
      projectId: "project-1",
      batchId: "batch-1",
      operator: "项目成员",
      operatorUserId: "member-1",
    });
  });
});
