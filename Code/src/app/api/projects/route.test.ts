import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  userHasPermission: vi.fn(),
  projectFindMany: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findMany: mocks.projectFindMany, create: vi.fn() },
  },
}));

const memberUser = {
  userId: "user-1",
  username: "zhangsan",
  displayName: "张三",
  assignedRoleNames: ["项目成员"],
  assistantAccessMode: "REQUEST_APPROVAL",
};
const adminUser = {
  userId: "user-admin",
  username: "admin",
  displayName: "管理员",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "REQUEST_APPROVAL",
};

const projectRow = {
  id: "project-1",
  name: "示例项目",
  code: "P001",
  clientName: "客户A",
  amountWan: 120,
  deviceCount: 3,
  repairCycleDays: 5,
  startDate: "2026-01-01",
  expectedEndDate: "2026-12-31",
  status: "IN_PROGRESS",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  _count: { projectMembers: 2, weeklyItems: 4 },
};

const getProjects = async (url = "http://localhost/api/projects") => {
  const { GET } = await import("./route");
  return GET(new Request(url) as never);
};

describe("GET /api/projects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(memberUser);
    mocks.userHasPermission.mockImplementation(async (_user: unknown, key: string) => (
      key === "project-list:view"
    ));
    mocks.projectFindMany.mockResolvedValue([projectRow]);
  });

  it("returns 401 for anonymous callers", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null);

    const response = await getProjects();

    expect(response.status).toBe(401);
    expect(mocks.projectFindMany).not.toHaveBeenCalled();
  });

  it("returns 403 without project-list view permission", async () => {
    mocks.userHasPermission.mockResolvedValue(false);

    const response = await getProjects();

    expect(response.status).toBe(403);
    expect(mocks.projectFindMany).not.toHaveBeenCalled();
  });

  it("scopes the project list to projects the non-admin member can access", async () => {
    const response = await getProjects();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.projectFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        projectMembers: {
          some: {
            OR: [
              { accountId: "user-1" },
              { accountId: null, personName: "张三" },
            ],
          },
        },
      },
    }));
    expect(payload.data[0]).toMatchObject({
      id: "project-1",
      memberCount: 2,
      weeklyItemCount: 4,
    });
  });

  it("masks amountWan when the member lacks project-info:core-view", async () => {
    const response = await getProjects();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.data[0].amountWan).toBe(0);
    expect(payload.data[0].clientName).toBe("客户A");
  });

  it("keeps amountWan when the member can view core project info", async () => {
    mocks.userHasPermission.mockImplementation(async (_user: unknown, key: string) => (
      key === "project-list:view" || key === "project-info:core-view"
    ));

    const response = await getProjects();
    const payload = await response.json();

    expect(payload.data[0].amountWan).toBe(120);
  });

  it("returns every project with unmasked amountWan for system administrators", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);

    const response = await getProjects("http://localhost/api/projects?status=IN_PROGRESS");
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.projectFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: "IN_PROGRESS" },
    }));
    expect(payload.data[0].amountWan).toBe(120);
  });
});
