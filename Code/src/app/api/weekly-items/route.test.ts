import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden, unauthorized } from "@/lib/api-utils";

const mocks = vi.hoisted(() => {
  const tx = {
    weeklyItem: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    weeklyItemGanttTask: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    requirePermission: vi.fn(),
    requireUser: vi.fn(),
    userHasPermission: vi.fn(),
    requireProjectAccess: vi.fn(),
    accessibleProjectWhere: vi.fn(),
    acquireProjectWriteLock: vi.fn(),
    weeklyItemFindMany: vi.fn(),
    weeklyItemUpdate: vi.fn(),
    projectFindUnique: vi.fn(),
    transaction: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  requireUser: mocks.requireUser,
  userHasPermission: mocks.userHasPermission,
  isAuthFailure: (value: unknown) => Boolean(value && typeof value === "object" && "status" in value),
}));

vi.mock("@/lib/project-access", () => ({
  requireProjectAccess: mocks.requireProjectAccess,
  accessibleProjectWhere: mocks.accessibleProjectWhere,
}));

vi.mock("@/lib/pg-project-lock", () => ({
  acquireProjectWriteLock: mocks.acquireProjectWriteLock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    weeklyItem: {
      findMany: mocks.weeklyItemFindMany,
      update: mocks.weeklyItemUpdate,
    },
    $transaction: mocks.transaction,
  },
}));

const makeWeeklyItem = (overrides: Record<string, unknown> = {}) => ({
  id: "i1",
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  updatedAt: new Date("2026-07-01T00:00:00.000Z"),
  projectId: "p1",
  matterCode: "Matter001",
  sortOrder: 1,
  title: "事项",
  ganttTaskId: null,
  taskName: "",
  description: "",
  dueDate: "2026-07-12",
  status: "PENDING",
  owner: "张三",
  priority: "NORMAL",
  plannedStartDate: "",
  actualStartDate: "",
  plannedEndDate: "",
  actualEndDate: "",
  progress: 0,
  health: "UNKNOWN",
  issueAndAction: "",
  dependency: "",
  risk: "",
  riskStatus: "NONE",
  remark: "",
  project: { id: "p1", name: "项目一", code: "P1", status: "IN_PROGRESS" },
  ganttTask: null,
  ganttTaskLinks: [],
  riskItems: [],
  riskLinks: [],
  ...overrides,
});

const viewer = { userId: "u1", displayName: "成员", assignedRoleNames: ["普通成员"] };

describe("GET /api/weekly-items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(viewer);
    mocks.requireProjectAccess.mockResolvedValue(null);
    mocks.accessibleProjectWhere.mockReturnValue({
      projectMembers: { some: { accountId: "u1" } },
    });
  });

  it("keeps original matter codes for a date-filtered subset and never writes on GET", async () => {
    const items = [
      makeWeeklyItem({ id: "i1", matterCode: "Matter001", sortOrder: 1, dueDate: "2026-07-01" }),
      makeWeeklyItem({ id: "i2", matterCode: "Matter002", sortOrder: 2, dueDate: "2026-07-02" }),
      makeWeeklyItem({ id: "i3", matterCode: "Matter003", sortOrder: 3, dueDate: "2026-07-03" }),
      makeWeeklyItem({ id: "i4", matterCode: "Matter004", sortOrder: 4, dueDate: "2026-07-12" }),
      makeWeeklyItem({ id: "i5", matterCode: "Matter005", sortOrder: 5, dueDate: "2026-07-13" }),
    ];
    // 日期过滤在数据库侧只命中后两条事项
    mocks.weeklyItemFindMany.mockResolvedValue([items[3], items[4]]);

    const { GET } = await import("./route");
    const request = new NextRequest(
      "http://localhost/api/weekly-items?projectId=p1&startDate=2026-07-10&endDate=2026-07-15",
    );
    const response = await GET(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.map((item: { matterCode: string }) => item.matterCode)).toEqual([
      "Matter004",
      "Matter005",
    ]);
    expect(mocks.requirePermission).toHaveBeenCalledWith(request, "weekly-items:view");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.weeklyItemFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        projectId: "p1",
        OR: [
          { dueDate: "" },
          { dueDate: { gte: "2026-07-10", lte: "2026-07-15" } },
        ],
      },
    }));
    // P0.3 红线：GET 严格只读，不得调用任何 update / 事务
    expect(mocks.weeklyItemUpdate).toHaveBeenCalledTimes(0);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-member requesting another project's weekly items", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());

    const { GET } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items?projectId=other-project");
    const response = await GET(request);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({ success: false, error: "权限不足" });
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "other-project");
    expect(mocks.weeklyItemFindMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the user lacks weekly-items:view permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/weekly-items?projectId=p1"));

    expect(response.status).toBe(403);
    expect(mocks.requireProjectAccess).not.toHaveBeenCalled();
    expect(mocks.weeklyItemFindMany).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.requirePermission.mockResolvedValue(unauthorized());

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/weekly-items?projectId=p1"));

    expect(response.status).toBe(401);
    expect(mocks.weeklyItemFindMany).not.toHaveBeenCalled();
  });

  it("scopes cross-project queries by accessibleProjectWhere when projectId is absent", async () => {
    mocks.weeklyItemFindMany.mockResolvedValue([]);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/weekly-items"));

    expect(response.status).toBe(200);
    expect(mocks.requireProjectAccess).not.toHaveBeenCalled();
    expect(mocks.accessibleProjectWhere).toHaveBeenCalledWith(viewer);
    expect(mocks.weeklyItemFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { project: { projectMembers: { some: { accountId: "u1" } } } },
    }));
  });
});

describe("POST /api/weekly-items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(viewer);
    mocks.requireProjectAccess.mockResolvedValue(null);
    mocks.projectFindUnique.mockResolvedValue({ id: "p1", status: "IN_PROGRESS" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.weeklyItem.findMany.mockResolvedValue([
      { id: "i1", matterCode: "Matter001", sortOrder: 1, createdAt: "2026-07-01T00:00:00.000Z" },
    ]);
    mocks.tx.weeklyItem.findFirst.mockResolvedValue({ sortOrder: 1 });
    mocks.tx.weeklyItem.update.mockResolvedValue({});
    mocks.tx.weeklyItemGanttTask.deleteMany.mockResolvedValue({ count: 0 });
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("acquires the project write lock before computing the next matter code", async () => {
    const created = makeWeeklyItem({ id: "i2", matterCode: "Matter002", sortOrder: 2, title: "新事项" });
    mocks.tx.weeklyItem.create.mockResolvedValue(created);
    mocks.tx.weeklyItem.findUniqueOrThrow.mockResolvedValue(created);

    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "p1", title: "新事项", owner: "张三" }),
    });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.data.matterCode).toBe("Matter002");
    expect(mocks.requirePermission).toHaveBeenCalledWith(request, "weekly-items:create");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.acquireProjectWriteLock).toHaveBeenCalledWith(mocks.tx, "p1", "weekly-item");
    // 锁必须在读取既有编号（用于计算 nextWeeklyMatterCode）之前获得
    expect(mocks.acquireProjectWriteLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.weeklyItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "p1", matterCode: "Matter002" }),
    }));
  });

  it("returns 403 for a non-member trying to create an item in another project", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());

    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "other-project", title: "越权事项", owner: "张三" }),
    });
    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});
