import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  runFindMany: vi.fn(),
  runFindFirst: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requireUser: mocks.requireUser,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    scheduleAnalysisRun: {
      findMany: mocks.runFindMany,
      findFirst: mocks.runFindFirst,
    },
  },
}));

const member = {
  userId: "member-1",
  displayName: "项目成员",
  assignedRoleNames: ["项目成员"],
};

describe("GET /api/projects/:id/schedule-analysis", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(member);
    mocks.projectMemberFindFirst.mockResolvedValue({ id: "member-1" });
    mocks.runFindMany.mockResolvedValue([]);
    mocks.runFindFirst.mockResolvedValue(null);
  });

  it("returns 403 for a non-member before listing analysis runs", async () => {
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/schedule-analysis"), {
      params: Promise.resolve({ id: "project-1" }),
    });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.runFindMany).not.toHaveBeenCalled();
  });

  it("scopes a runId lookup to the requested project", async () => {
    mocks.runFindFirst.mockResolvedValue(null);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/schedule-analysis?runId=run-from-project-2"), {
      params: Promise.resolve({ id: "project-1" }),
    });

    expect(response.status).toBe(404);
    expect(mocks.runFindFirst).toHaveBeenCalledWith({
      where: { id: "run-from-project-2", projectId: "project-1" },
    });
  });

  it("lists analysis runs for an authorized project member", async () => {
    mocks.runFindMany.mockResolvedValue([{
      id: "run-1",
      snapshotId: "snapshot-1",
      sourceFileName: "plan.mpp",
      statusDate: "2026-08-01",
      status: "COMPLETED",
      createdBy: "成员",
      createdAt: new Date("2026-08-01T02:00:00.000Z"),
      resultJson: JSON.stringify({ summary: { total: 3 } }),
    }]);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1/schedule-analysis"), {
      params: Promise.resolve({ id: "project-1" }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: [{
        id: "run-1",
        summary: { total: 3 },
      }],
    });
    expect(mocks.runFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
  });
});
