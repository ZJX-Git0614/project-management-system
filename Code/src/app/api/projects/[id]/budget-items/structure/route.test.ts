import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    projectBudgetItem: {
      findFirst: vi.fn(),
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
const url = "http://localhost/api/projects/project-1/budget-items/structure";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("POST /api/projects/:id/budget-items/structure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.projectBudgetItem.findFirst.mockResolvedValue({
      id: "item-1",
      projectId: "project-1",
      categoryId: "cat-1",
      sortOrder: 1,
      title: "差旅",
      category: { id: "cat-1", name: "差旅", kind: "OTHER" },
    });
    mocks.tx.projectBudgetItem.findMany.mockResolvedValue([
      { id: "item-1", projectId: "project-1", categoryId: "cat-1", sortOrder: 1 },
    ]);
    mocks.tx.projectBudgetItem.create.mockResolvedValue({
      id: "item-new",
      projectId: "project-1",
      categoryId: "cat-1",
      sortOrder: 2,
      title: "新预算事项",
    });
    mocks.tx.projectBudgetItem.update.mockResolvedValue({});
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("requires project-budget:create for INSERT and reorders the category rows", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anchorItemId: "item-1", operation: "INSERT", position: "AFTER", count: 1 }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.anything(), "project-budget:create");
    expect(mocks.tx.projectBudgetItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", categoryId: "cat-1", title: "新预算事项" }),
    }));
    expect(mocks.tx.projectBudgetItem.update).toHaveBeenCalledWith({
      where: { id: "item-1" },
      data: { sortOrder: 1 },
    });
    expect(mocks.tx.projectBudgetItem.update).toHaveBeenCalledWith({
      where: { id: "item-new" },
      data: { sortOrder: 2 },
    });
    expect(payload.data.createdItemIds).toEqual(["item-new"]);
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", detail: expect.stringContaining("插入预算条目") }),
    }));
  });

  it("uses project-budget:edit for MOVE operations", async () => {
    mocks.userHasPermission.mockResolvedValue(false);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anchorItemId: "item-1",
        operation: "MOVE",
        position: "AFTER",
        sourceItemIds: ["item-2"],
      }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.anything(), "project-budget:edit");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before parsing the payload", async () => {
    mocks.requireUser.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anchorItemId: "item-1", operation: "INSERT", position: "AFTER", count: 1 }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
