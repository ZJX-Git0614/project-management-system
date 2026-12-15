import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  categoryFindMany: vi.fn(),
  categoryCreate: vi.fn(),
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
      findMany: mocks.categoryFindMany,
      create: mocks.categoryCreate,
    },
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
const url = "http://localhost/api/projects/project-1/budget-categories";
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

describe("GET /api/projects/:id/budget-categories", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.categoryFindMany.mockResolvedValue([categoryRow()]);
  });

  it("returns the project's budget categories", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:view");
    expect(mocks.categoryFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(payload.data[0].name).toBe("人力");
  });

  it("returns 403 for non-members and for callers without project-budget:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.categoryFindMany).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/:id/budget-categories", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.categoryCreate.mockResolvedValue(categoryRow());
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:category-manage and records operation history", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "人力", kind: "MANPOWER", description: "", sortOrder: 1 }),
    }), params);

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:category-manage");
    expect(mocks.categoryCreate).toHaveBeenCalledWith({
      data: { projectId: "project-1", name: "人力", kind: "MANPOWER", description: "", sortOrder: 1 },
    });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "CREATE" }),
    }));
  });

  it("returns 403 for non-members before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "人力", kind: "MANPOWER" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.categoryCreate).not.toHaveBeenCalled();
  });

  it("rejects writes on completed projects", async () => {
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "COMPLETED" });

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "人力", kind: "MANPOWER" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.categoryCreate).not.toHaveBeenCalled();
  });
});
