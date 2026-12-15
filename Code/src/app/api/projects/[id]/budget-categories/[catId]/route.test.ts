import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  categoryFindUnique: vi.fn(),
  categoryUpdate: vi.fn(),
  categoryDelete: vi.fn(),
  itemCount: vi.fn(),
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
    projectBudgetCategory: {
      findUnique: mocks.categoryFindUnique,
      update: mocks.categoryUpdate,
      delete: mocks.categoryDelete,
    },
    projectBudgetItem: { count: mocks.itemCount },
    operationHistory: { create: mocks.operationHistoryCreate },
  };
  return {
    prisma: {
      ...prisma,
      $transaction: async (callback: (tx: typeof prisma) => unknown) => callback(prisma),
    },
  };
});

const params = { params: Promise.resolve({ id: "project-1", catId: "cat-1" }) };
const url = "http://localhost/api/projects/project-1/budget-categories/cat-1";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

const categoryRow = (overrides: Record<string, unknown> = {}) => ({
  id: "cat-1",
  projectId: "project-1",
  name: "人力",
  kind: "MANPOWER",
  description: "",
  sortOrder: 1,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

describe("PUT /api/projects/:id/budget-categories/:catId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.categoryFindUnique.mockResolvedValue(categoryRow());
    mocks.categoryUpdate.mockResolvedValue(categoryRow({ name: "人力（更新）" }));
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:category-manage and updates a category of the target project", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "人力（更新）", kind: "MANPOWER", description: "", sortOrder: 2 }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:category-manage");
    expect(mocks.categoryFindUnique).toHaveBeenCalledWith({ where: { id: "cat-1" } });
    expect(mocks.categoryUpdate).toHaveBeenCalledWith({
      where: { id: "cat-1" },
      data: { name: "人力（更新）", kind: "MANPOWER", description: "", sortOrder: 2 },
    });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "UPDATE" }),
    }));
  });

  it("returns 404 when the category belongs to another project", async () => {
    mocks.categoryFindUnique.mockResolvedValue(categoryRow({ projectId: "project-2" }));

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "越权修改", kind: "MANPOWER" }),
    }), params);

    expect(response.status).toBe(404);
    expect(mocks.categoryUpdate).not.toHaveBeenCalled();
    expect(mocks.operationHistoryCreate).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before reading the category", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "越权修改", kind: "MANPOWER" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.categoryFindUnique).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id/budget-categories/:catId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.categoryFindUnique.mockResolvedValue(categoryRow());
    mocks.itemCount.mockResolvedValue(0);
    mocks.categoryDelete.mockResolvedValue({});
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("deletes an empty category and records operation history", async () => {
    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:category-manage");
    expect(mocks.itemCount).toHaveBeenCalledWith({ where: { categoryId: "cat-1" } });
    expect(mocks.categoryDelete).toHaveBeenCalledWith({ where: { id: "cat-1" } });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "DELETE" }),
    }));
  });

  it("returns 404 for a category from another project and 403 without permission", async () => {
    mocks.categoryFindUnique.mockResolvedValue(categoryRow({ projectId: "project-2" }));
    const { DELETE } = await import("./route");
    const crossProjectResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(crossProjectResponse.status).toBe(404);
    expect(mocks.categoryDelete).not.toHaveBeenCalled();

    mocks.categoryFindUnique.mockResolvedValue(categoryRow());
    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.categoryDelete).not.toHaveBeenCalled();
  });
});
