import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  userHasPermission: vi.fn(),
  projectCount: vi.fn(),
  weeklyItemCount: vi.fn(),
  ganttTaskFindMany: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  userHasPermission: mocks.userHasPermission,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { count: mocks.projectCount },
    weeklyItem: { count: mocks.weeklyItemCount },
    projectGanttTask: { findMany: mocks.ganttTaskFindMany },
  },
}));

describe("GET /api/overview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectCount.mockResolvedValue(1);
    mocks.weeklyItemCount.mockResolvedValue(0);
    mocks.ganttTaskFindMany.mockResolvedValue([]);
  });

  it("scopes every aggregate to projects the caller can access", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({
      userId: "user-1",
      username: "member",
      displayName: "项目成员",
      assignedRoleNames: ["项目成员"],
    });
    const { GET } = await import("./route");

    const response = await GET(new NextRequest("http://localhost/api/overview"));
    expect(response.status).toBe(200);

    const memberWhere = {
      projectMembers: {
        some: {
          OR: [
            { accountId: "user-1" },
            { accountId: null, personName: "项目成员" },
          ],
        },
      },
    };
    expect(mocks.projectCount).toHaveBeenCalledWith({ where: memberWhere });
    expect(mocks.projectCount).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ...memberWhere, status: "IN_PROGRESS" }),
    }));
    expect(mocks.weeklyItemCount).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ project: memberWhere }),
    }));
    expect(mocks.ganttTaskFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { project: memberWhere },
    }));
  });

  it("lets administrators aggregate all projects", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({
      userId: "admin-1",
      username: "admin",
      displayName: "管理员",
      assignedRoleNames: ["管理员"],
    });
    const { GET } = await import("./route");

    const response = await GET(new NextRequest("http://localhost/api/overview"));
    expect(response.status).toBe(200);
    expect(mocks.projectCount).toHaveBeenCalledWith({ where: {} });
    expect(mocks.ganttTaskFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { project: {} } }));
  });
});
