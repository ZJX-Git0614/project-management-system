import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class GanttRevisionConflictError extends Error {
    code = "GANTT_REVISION_CONFLICT";
  }
  class GanttOwnerReadOnlyError extends Error {}
  return {
    ensureMutableProject: vi.fn(),
    getAuthenticatedUser: vi.fn(),
    userHasPermission: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    taskFindFirst: vi.fn(),
    taskCount: vi.fn(),
    taskFindMany: vi.fn(),
    taskUpdate: vi.fn(),
    dependencyCount: vi.fn(),
    budgetItemFindFirst: vi.fn(),
    projectMemberFindMany: vi.fn(),
    projectFindUnique: vi.fn(),
    projectUpdate: vi.fn(),
    transaction: vi.fn(),
    getGanttPlanMutationBlockReasonForActor: vi.fn(),
    hasGanttTaskPlanningMutation: vi.fn(),
    isProjectGanttManager: vi.fn(),
    convertFixedSuccessorsBlockedByActualCompletion: vi.fn(),
    deleteGanttTaskSubtrees: vi.fn(),
    getProjectGanttCalendarMode: vi.fn(),
    getOrderedGanttTasks: vi.fn(),
    parseGanttDependencyInput: vi.fn(),
    refreshProjectGanttDerivedState: vi.fn(),
    replaceGanttTaskDependencies: vi.fn(),
    serializeGanttTaskList: vi.fn(),
    synchronizeGanttTaskCategoriesAfterNameChange: vi.fn(),
    applyGanttOwnerChange: vi.fn(),
    applyGanttOwnerSet: vi.fn(),
    shouldApplyGanttOwnerChange: vi.fn(),
    previewProjectManualScheduleImpact: vi.fn(),
    resourceConflictAnalysis: vi.fn(),
    GanttRevisionConflictError,
    GanttOwnerReadOnlyError,
  };
});

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/api-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-utils")>();
  return { ...actual, ensureMutableProject: mocks.ensureMutableProject };
});
vi.mock("@/lib/gantt-baseline-service", () => ({
  getGanttPlanMutationBlockReasonForActor: mocks.getGanttPlanMutationBlockReasonForActor,
  hasGanttTaskPlanningMutation: mocks.hasGanttTaskPlanningMutation,
  isProjectGanttManager: mocks.isProjectGanttManager,
}));
vi.mock("@/lib/gantt-task-service", () => ({
  convertFixedSuccessorsBlockedByActualCompletion: mocks.convertFixedSuccessorsBlockedByActualCompletion,
  deleteGanttTaskSubtrees: mocks.deleteGanttTaskSubtrees,
  GanttRevisionConflictError: mocks.GanttRevisionConflictError,
  getProjectGanttCalendarMode: mocks.getProjectGanttCalendarMode,
  getOrderedGanttTasks: mocks.getOrderedGanttTasks,
  parseGanttDependencyInput: mocks.parseGanttDependencyInput,
  refreshProjectGanttDerivedState: mocks.refreshProjectGanttDerivedState,
  replaceGanttTaskDependencies: mocks.replaceGanttTaskDependencies,
  serializeGanttTaskList: mocks.serializeGanttTaskList,
}));
vi.mock("@/lib/gantt-hierarchy", () => ({
  synchronizeGanttTaskCategoriesAfterNameChange: mocks.synchronizeGanttTaskCategoriesAfterNameChange,
}));
vi.mock("@/lib/gantt-owner-service", () => ({
  applyGanttOwnerChange: mocks.applyGanttOwnerChange,
  applyGanttOwnerSet: mocks.applyGanttOwnerSet,
  GanttOwnerReadOnlyError: mocks.GanttOwnerReadOnlyError,
  shouldApplyGanttOwnerChange: mocks.shouldApplyGanttOwnerChange,
}));
vi.mock("@/lib/gantt-resource-service", () => ({
  previewProjectManualScheduleImpact: mocks.previewProjectManualScheduleImpact,
  resourceConflictAnalysis: mocks.resourceConflictAnalysis,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: {
      findUnique: mocks.projectFindUnique,
      update: mocks.projectUpdate,
    },
    projectMember: {
      findFirst: mocks.projectMemberFindFirst,
      findMany: mocks.projectMemberFindMany,
    },
    projectGanttTask: {
      findFirst: mocks.taskFindFirst,
      findMany: mocks.taskFindMany,
      count: mocks.taskCount,
      update: mocks.taskUpdate,
    },
    projectGanttDependency: { count: mocks.dependencyCount },
    projectBudgetItem: { findFirst: mocks.budgetItemFindFirst },
    $transaction: mocks.transaction,
  },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

describe("PUT /api/projects/:id/gantt-tasks/:taskId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.getGanttPlanMutationBlockReasonForActor.mockResolvedValue(null);
    mocks.taskFindFirst.mockResolvedValue(null);
  });

  const run = async (taskId: string, body: Record<string, unknown> = { taskName: "任务" }) => {
    const { PUT } = await import("./route");
    return PUT(new NextRequest(`http://localhost/api/projects/project-1/gantt-tasks/${taskId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: "project-1", taskId }) });
  };

  it("returns 403 for a non-member before loading the task", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const response = await run("task-1");

    expect(response.status).toBe(403);
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("checks the edit permission before the project access lookup", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const response = await run("task-1");

    expect(response.status).toBe(403);
    expect(mocks.projectMemberFindFirst).not.toHaveBeenCalled();
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
  });

  it("does not load a task that belongs to another project", async () => {
    const response = await run("task-from-project-2");

    expect(response.status).toBe(404);
    expect(mocks.taskFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "task-from-project-2", projectId: "project-1" },
    }));
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id/gantt-tasks/:taskId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.getGanttPlanMutationBlockReasonForActor.mockResolvedValue(null);
    mocks.taskFindFirst.mockResolvedValue({ id: "task-1", projectId: "project-1" });
    mocks.deleteGanttTaskSubtrees.mockResolvedValue({ deletedTaskCount: 1 });
  });

  const run = async (taskId: string) => {
    const { DELETE } = await import("./route");
    return DELETE(new NextRequest(`http://localhost/api/projects/project-1/gantt-tasks/${taskId}`, {
      method: "DELETE",
    }), { params: Promise.resolve({ id: "project-1", taskId }) });
  };

  it("returns 403 for a non-member before deleting", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const response = await run("task-1");

    expect(response.status).toBe(403);
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
    expect(mocks.deleteGanttTaskSubtrees).not.toHaveBeenCalled();
  });

  it("returns 404 when the task belongs to another project", async () => {
    mocks.taskFindFirst.mockResolvedValue(null);
    const response = await run("task-from-project-2");

    expect(response.status).toBe(404);
    expect(mocks.taskFindFirst).toHaveBeenCalledWith({
      where: { id: "task-from-project-2", projectId: "project-1" },
    });
    expect(mocks.deleteGanttTaskSubtrees).not.toHaveBeenCalled();
  });

  it("deletes through the project-scoped task service", async () => {
    const response = await run("task-1");

    expect(response.status).toBe(200);
    expect(mocks.deleteGanttTaskSubtrees).toHaveBeenCalledWith({
      projectId: "project-1",
      rootTaskIds: ["task-1"],
      operator: "项目成员",
      operatorUserId: "member-1",
    });
  });
});
