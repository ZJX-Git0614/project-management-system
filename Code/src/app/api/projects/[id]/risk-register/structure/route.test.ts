import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    riskRegisterItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    requireUser: vi.fn(),
    userHasPermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    transaction: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/server-auth", () => ({
  requireUser: mocks.requireUser,
  userHasPermission: mocks.userHasPermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/risk-register/structure";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("POST /api/projects/:id/risk-register/structure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      {
        id: "risk-1",
        projectId: "project-1",
        riskCode: "Risk009",
        sortOrder: 1,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        weeklyItemLinks: [],
      },
    ]);
    mocks.tx.riskRegisterItem.create.mockResolvedValue({
      id: "risk-new",
      projectId: "project-1",
      riskCode: "",
      sortOrder: 2,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
      weeklyItemLinks: [],
    });
    mocks.tx.riskRegisterItem.update.mockResolvedValue({});
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("acquires the write lock first and renumbers the project risks after insert", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anchorRiskId: "risk-1", operation: "INSERT", position: "AFTER", count: 1 }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.anything(), "risk-register:create");
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", riskCode: "" }),
    }));
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-1" },
      data: { sortOrder: 1, riskCode: "Risk001" },
    });
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "risk-new" },
      data: { sortOrder: 2, riskCode: "Risk002" },
    });
    expect(payload.data.createdRiskIds).toEqual(["risk-new"]);
  });

  it("uses the existing risk-register:edit key for MOVE operations", async () => {
    mocks.userHasPermission.mockResolvedValue(false);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anchorRiskId: "risk-1",
        operation: "MOVE",
        position: "AFTER",
        sourceRiskIds: ["risk-2"],
      }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.anything(), "risk-register:edit");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before parsing the structure payload", async () => {
    mocks.requireUser.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anchorRiskId: "risk-1", operation: "INSERT", position: "AFTER", count: 1 }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
