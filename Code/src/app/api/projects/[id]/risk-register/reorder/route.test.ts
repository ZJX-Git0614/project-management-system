import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    riskRegisterItem: {
      update: vi.fn(),
      findMany: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    requirePermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    riskFindMany: vi.fn(),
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
    riskRegisterItem: { findMany: mocks.riskFindMany },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/risk-register/reorder";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("POST /api/projects/:id/risk-register/reorder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.riskFindMany.mockResolvedValue([{ id: "risk-2" }, { id: "risk-1" }]);
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.riskRegisterItem.update.mockResolvedValue({});
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "risk-2", riskCode: "Risk002", sortOrder: 1, createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "risk-1", riskCode: "Risk001", sortOrder: 2, createdAt: new Date("2026-01-02T00:00:00.000Z") },
    ]);
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("saves the order and renumbers every risk of the project inside a locked transaction", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskIds: ["risk-2", "risk-1"] }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "risk-register:edit");
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.update.mock.invocationCallOrder[0],
    );
    // 重编号覆盖全项目风险，而不是只处理请求里传入的子集。
    expect(mocks.tx.riskRegisterItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-2" },
      data: { sortOrder: 1, riskCode: "Risk001" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-1" },
      data: { sortOrder: 2, riskCode: "Risk002" },
    });
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", detail: "调整风险登记册排序" }),
    }));
  });

  it("keeps risks that were not submitted in their previous relative order while renumbering the project", async () => {
    mocks.riskFindMany.mockResolvedValue([{ id: "risk-2" }]);
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "risk-1", riskCode: "Risk001", sortOrder: 1, createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "risk-2", riskCode: "Risk002", sortOrder: 2, createdAt: new Date("2026-01-02T00:00:00.000Z") },
      { id: "risk-3", riskCode: "Risk003", sortOrder: 3, createdAt: new Date("2026-01-03T00:00:00.000Z") },
    ]);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskIds: ["risk-2"] }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-2" },
      data: { sortOrder: 1, riskCode: "Risk001" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-1" },
      data: { sortOrder: 2, riskCode: "Risk002" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-3" },
      data: { sortOrder: 3, riskCode: "Risk003" },
    });
  });

  it("returns 403 for non-members before validating the risk ids", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskIds: ["risk-2", "risk-1"] }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.riskFindMany).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller lacks risk-register:edit", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskIds: ["risk-2", "risk-1"] }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects reordering on completed projects", async () => {
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "COMPLETED" });

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ riskIds: ["risk-2", "risk-1"] }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toBe("项目已作废或已完成，不允许调整风险排序");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
