import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  itemFindMany: vi.fn(),
  itemCreate: vi.fn(),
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
      findMany: mocks.itemFindMany,
      create: mocks.itemCreate,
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

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/budget-items";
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

describe("GET /api/projects/:id/budget-items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.itemFindMany.mockResolvedValue([
      {
        ...itemRow(),
        category: { id: "cat-1", name: "差旅", kind: "OTHER" },
        ganttTasks: [{ id: "task-1", taskCode: "Task1", taskName: "设计" }],
      },
    ]);
  });

  it("returns budget items scoped to the project", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:view");
    expect(mocks.itemFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(payload.data[0].linkedTasks).toEqual([{ id: "task-1", taskCode: "Task1", taskName: "设计" }]);
  });

  it("returns 403 for non-members and callers without project-budget:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.itemFindMany).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/:id/budget-items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.categoryFindUnique.mockResolvedValue({ id: "cat-1", projectId: "project-1", kind: "OTHER", name: "差旅" });
    mocks.itemCreate.mockResolvedValue(itemRow());
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:create and creates the item under the project category", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "cat-1", title: "差旅", amount: 1200 }),
    }), params);

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:create");
    expect(mocks.itemCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", categoryId: "cat-1", title: "差旅", amount: 1200 }),
    }));
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "CREATE" }),
    }));
  });

  it("rejects a category that belongs to another project", async () => {
    mocks.categoryFindUnique.mockResolvedValue({ id: "cat-1", projectId: "project-2", kind: "OTHER", name: "差旅" });

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "cat-1", title: "差旅", amount: 1200 }),
    }), params);

    expect(response.status).toBe(404);
    expect(mocks.itemCreate).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "cat-1", title: "差旅", amount: 1200 }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.itemCreate).not.toHaveBeenCalled();
  });
});
