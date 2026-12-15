import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  itemFindUnique: vi.fn(),
  itemUpdate: vi.fn(),
  itemDelete: vi.fn(),
  categoryFindUnique: vi.fn(),
  operationHistoryCreate: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    $executeRaw: vi.fn(async () => 1),
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    projectBudgetItem: {
      findUnique: mocks.itemFindUnique,
      update: mocks.itemUpdate,
      delete: mocks.itemDelete,
    },
    projectBudgetCategory: { findUnique: mocks.categoryFindUnique },
    operationHistory: { create: mocks.operationHistoryCreate },
  };
  return {
    prisma: {
      ...prisma,
      $transaction: async (callback: (tx: typeof prisma) => unknown) => callback(prisma),
    },
  };
});

const params = { params: Promise.resolve({ id: "project-1", itemId: "item-1" }) };
const url = "http://localhost/api/projects/project-1/budget-items/item-1";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

const itemRow = (overrides: Record<string, unknown> = {}) => ({
  id: "item-1",
  projectId: "project-1",
  categoryId: "cat-1",
  sortOrder: 1,
  title: "差旅",
  groupName: "",
  person: "",
  personMonths: 0,
  monthlyCostPerPerson: 0,
  unitPrice: 0,
  sampleQuantity: 0,
  productionQuantity: 0,
  amount: 1200,
  minRate: 0,
  maxRate: 0,
  defaultRate: 0,
  currentRate: 0,
  remark: "",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

describe("PUT /api/projects/:id/budget-items/:itemId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.itemFindUnique.mockResolvedValue(itemRow());
    mocks.categoryFindUnique.mockResolvedValue({ id: "cat-1", projectId: "project-1", kind: "OTHER", name: "差旅" });
    mocks.itemUpdate.mockResolvedValue(itemRow({ title: "差旅（更新）", amount: 2000 }));
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:edit and updates an item of the target project", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "差旅（更新）", amount: 2000 }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:edit");
    expect(mocks.itemFindUnique).toHaveBeenCalledWith({ where: { id: "item-1" } });
    expect(mocks.itemUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "item-1" },
      data: expect.objectContaining({ title: "差旅（更新）", amount: 2000, categoryId: "cat-1" }),
    }));
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "UPDATE" }),
    }));
  });

  it("returns 404 when the item belongs to another project", async () => {
    mocks.itemFindUnique.mockResolvedValue(itemRow({ projectId: "project-2" }));

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "越权修改", amount: 1 }),
    }), params);

    expect(response.status).toBe(404);
    expect(mocks.itemUpdate).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before reading the item", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "越权修改", amount: 1 }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.itemFindUnique).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id/budget-items/:itemId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.itemFindUnique.mockResolvedValue({ ...itemRow(), category: { name: "差旅" } });
    mocks.itemDelete.mockResolvedValue({});
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:delete and deletes an item of the target project", async () => {
    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:delete");
    expect(mocks.itemDelete).toHaveBeenCalledWith({ where: { id: "item-1" } });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "DELETE" }),
    }));
  });

  it("returns 404 for an item from another project and 403 without permission", async () => {
    mocks.itemFindUnique.mockResolvedValue({ ...itemRow({ projectId: "project-2" }), category: null });
    const { DELETE } = await import("./route");
    const crossProjectResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(crossProjectResponse.status).toBe(404);
    expect(mocks.itemDelete).not.toHaveBeenCalled();

    mocks.itemFindUnique.mockResolvedValue({ ...itemRow(), category: { name: "差旅" } });
    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.itemDelete).not.toHaveBeenCalled();
  });
});
