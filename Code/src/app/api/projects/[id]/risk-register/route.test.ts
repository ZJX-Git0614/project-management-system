import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const riskRow = (overrides: Record<string, unknown> = {}) => ({
  id: "risk-1",
  projectId: "project-1",
  sortOrder: 1,
  riskCode: "Risk001",
  ganttTaskId: null,
  weeklyItemId: null,
  riskName: "风险",
  linkedItemName: "",
  category: "",
  trigger: "",
  probability: "中",
  impact: "中",
  level: "中",
  response: "",
  owner: "",
  status: "识别中",
  targetDate: "",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  weeklyItem: null,
  weeklyItemLinks: [],
  ...overrides,
});

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    riskRegisterItem: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    riskRegisterItemWeeklyItem: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  };
  return {
    requirePermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    riskFindMany: vi.fn(),
    riskUpdate: vi.fn(),
    transaction: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    riskRegisterItem: {
      findMany: mocks.riskFindMany,
      update: mocks.riskUpdate,
    },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/risk-register";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("GET /api/projects/:id/risk-register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.riskFindMany.mockResolvedValue([]);
  });

  it("stays read-only and returns persisted risk codes without renumbering or writing", async () => {
    mocks.riskFindMany.mockResolvedValue([
      riskRow({ id: "risk-2", riskCode: "Risk003", sortOrder: 1 }),
      riskRow({ id: "risk-1", riskCode: "Risk001", sortOrder: 2 }),
      riskRow({ id: "risk-3", riskCode: "Risk002", sortOrder: 3 }),
    ]);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "risk-register:view");
    expect(mocks.riskFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }));
    // GET 不得触发任何写库：返回持久化原编号，顺序仍按 sortOrder。
    expect(payload.data.map((item: { riskCode: string }) => item.riskCode)).toEqual([
      "Risk003",
      "Risk001",
      "Risk002",
    ]);
    expect(mocks.riskUpdate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members without reading the project risks", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);

    expect(response.status).toBe(403);
    expect(mocks.riskFindMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller lacks risk-register:view", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.riskFindMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/:id/risk-register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.riskRegisterItem.findFirst.mockResolvedValue({ sortOrder: 2 });
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "risk-old-2", riskCode: "Risk002", sortOrder: 1, createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "risk-old-1", riskCode: "Risk001", sortOrder: 2, createdAt: new Date("2026-01-02T00:00:00.000Z") },
    ]);
    mocks.tx.riskRegisterItem.update.mockResolvedValue({});
    mocks.tx.riskRegisterItemWeeklyItem.deleteMany.mockResolvedValue({ count: 0 });
    const created = riskRow({ id: "risk-new", riskCode: "Risk003", sortOrder: 3, riskName: "新风险" });
    mocks.tx.riskRegisterItem.create.mockResolvedValue(created);
    mocks.tx.riskRegisterItem.findUniqueOrThrow.mockResolvedValue(created);
  });

  it("acquires the project write lock first and creates the next risk code inside the transaction", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "新风险" }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "risk-register:create");
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    // 锁必须是事务内第一步，早于任何风险查询。
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.findFirst.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ riskCode: "Risk003", riskName: "新风险", sortOrder: 3 }),
    }));
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-old-2" },
      data: { riskCode: "Risk001" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-old-1" },
      data: { riskCode: "Risk002" },
    });
    expect(payload.data.riskCode).toBe("Risk003");
  });

  it("rejects writes to completed projects before opening a transaction", async () => {
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "COMPLETED" });

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "新风险" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "新风险" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
