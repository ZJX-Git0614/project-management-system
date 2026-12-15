import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    project: { update: vi.fn() },
  };
  return {
    ensureMutableProject: vi.fn(),
    getAuthenticatedUser: vi.fn(),
    userHasPermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    operationHistoryCreate: vi.fn(),
    transaction: vi.fn(),
    getGanttBaselinePermissions: vi.fn(),
    isProjectGanttManager: vi.fn(),
    materializeProjectGanttRelativeSchedule: vi.fn(),
    refreshProjectGanttDerivedState: vi.fn(),
    tx,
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
  getGanttBaselinePermissions: mocks.getGanttBaselinePermissions,
  isProjectGanttManager: mocks.isProjectGanttManager,
}));
vi.mock("@/lib/gantt-task-service", () => ({
  materializeProjectGanttRelativeSchedule: mocks.materializeProjectGanttRelativeSchedule,
  refreshProjectGanttDerivedState: mocks.refreshProjectGanttDerivedState,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: {
      findUnique: mocks.projectFindUnique,
      update: vi.fn(),
    },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    operationHistory: { create: mocks.operationHistoryCreate },
    $transaction: mocks.transaction,
  },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

describe("GET /api/projects/:id/gantt-settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.projectFindUnique.mockResolvedValue({
      ganttCalendarMode: "CALENDAR_DAYS",
      ganttHardFinishDate: "",
      startDate: "2026-01-01",
    });
  });

  it("returns schedule settings to a project member", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/gantt-settings"), {
      params: Promise.resolve({ id: "project-1" }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        calendarMode: "CALENDAR_DAYS",
        projectStartDate: "2026-01-01",
      },
    });
  });

  it("returns 403 for a non-member before reading settings", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/gantt-settings"), {
      params: Promise.resolve({ id: "project-1" }),
    });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });

  it("checks project-gantt:view before looking up project membership", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/gantt-settings"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(403);
    expect(mocks.projectMemberFindFirst).not.toHaveBeenCalled();
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("PUT /api/projects/:id/gantt-settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(member);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.projectFindUnique.mockResolvedValue({
      ganttCalendarMode: "CALENDAR_DAYS",
      ganttHardFinishDate: "",
      startDate: "2026-01-01",
      ganttBaselineState: "DRAFT",
      ganttBaselineVersion: 0,
    });
    mocks.isProjectGanttManager.mockResolvedValue(true);
    mocks.getGanttBaselinePermissions.mockReturnValue({ planningMutationBlocker: null });
    mocks.transaction.mockImplementation(async (callback) => callback(mocks.tx));
    mocks.materializeProjectGanttRelativeSchedule.mockResolvedValue(undefined);
    mocks.refreshProjectGanttDerivedState.mockResolvedValue(undefined);
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("returns 403 for a non-member before mutating schedule settings", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest("http://localhost/api/projects/project-1/gantt-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ calendarMode: "WORKING_DAYS" }),
    }), { params: Promise.resolve({ id: "project-1" }) });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("updates calendar settings for an authorized project member", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest("http://localhost/api/projects/project-1/gantt-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ calendarMode: "WORKING_DAYS" }),
    }), { params: Promise.resolve({ id: "project-1" }) });

    expect(response.status).toBe(200);
    expect(mocks.ensureMutableProject).toHaveBeenCalledWith("project-1");
    expect(mocks.materializeProjectGanttRelativeSchedule).toHaveBeenCalledWith(
      "project-1",
      "2026-01-01",
      "WORKING_DAYS",
      mocks.tx,
    );
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1" }),
    }));
  });
});
