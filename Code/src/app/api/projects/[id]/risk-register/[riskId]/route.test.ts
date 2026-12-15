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
  riskName: "风险一",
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
      delete: vi.fn(),
      findMany: vi.fn(),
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
    riskFindFirst: vi.fn(),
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
    riskRegisterItem: { findFirst: mocks.riskFindFirst },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1", riskId: "risk-1" }) };
const url = "http://localhost/api/projects/project-1/risk-register/risk-1";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("PUT /api/projects/:id/risk-register/:riskId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.riskFindFirst.mockResolvedValue({ id: "risk-1", projectId: "project-1" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.riskRegisterItem.update.mockResolvedValue({});
    mocks.tx.riskRegisterItem.findUniqueOrThrow.mockResolvedValue(riskRow({ riskName: "更新后的风险" }));
  });

  it("updates only a risk that belongs to the target project", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "更新后的风险" }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "risk-register:edit");
    expect(mocks.riskFindFirst).toHaveBeenCalledWith({
      where: { id: "risk-1", projectId: "project-1" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-1" },
      data: { riskName: "更新后的风险" },
    });
    expect(payload.data.riskName).toBe("更新后的风险");
  });

  it("returns 404 for a risk id that belongs to another project", async () => {
    mocks.riskFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "越权修改" }),
    }), params);

    expect(response.status).toBe(404);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before reading the risk", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskName: "越权修改" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.riskFindFirst).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id/risk-register/:riskId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.riskFindFirst.mockResolvedValue({ id: "risk-1", projectId: "project-1" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.riskRegisterItem.delete.mockResolvedValue({});
    mocks.tx.riskRegisterItem.update.mockResolvedValue({});
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "risk-3", riskCode: "Risk003", sortOrder: 1, createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "risk-2", riskCode: "Risk002", sortOrder: 2, createdAt: new Date("2026-01-02T00:00:00.000Z") },
    ]);
  });

  it("deletes inside a locked transaction and renumbers every remaining risk of the project", async () => {
    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "risk-register:delete");
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    // 锁必须是事务内第一步，早于删除与重编号查询。
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.delete.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.delete).toHaveBeenCalledWith({ where: { id: "risk-1" } });
    expect(mocks.tx.riskRegisterItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-3" },
      data: { sortOrder: 1, riskCode: "Risk001" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-2" },
      data: { sortOrder: 2, riskCode: "Risk002" },
    });
  });

  it("returns 404 for a risk id that belongs to another project", async () => {
    mocks.riskFindFirst.mockResolvedValue(null);

    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(404);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members and for callers without risk-register:delete", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { DELETE } = await import("./route");
    const nonMemberResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(nonMemberResponse.status).toBe(403);

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects deletes on completed projects before touching risks", async () => {
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "COMPLETED" });

    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(403);
    expect(mocks.riskFindFirst).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
