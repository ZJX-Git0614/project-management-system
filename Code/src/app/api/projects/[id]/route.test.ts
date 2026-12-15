import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => {
  const tx = {
    projectMaterialRevision: { deleteMany: vi.fn() },
    project: { delete: vi.fn() },
  };
  return {
    getAuthenticatedUser: vi.fn(),
    requireSystemAdmin: vi.fn(),
    userHasPermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectUpdate: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    transaction: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  requireSystemAdmin: mocks.requireSystemAdmin,
  userHasPermission: mocks.userHasPermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: {
      findUnique: mocks.projectFindUnique,
      update: mocks.projectUpdate,
    },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const adminUser = {
  userId: "admin-1",
  displayName: "管理员",
  username: "admin",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "ASK",
};
const memberUser = {
  userId: "user-1",
  displayName: "外部成员",
  username: "outside",
  assignedRoleNames: ["项目成员"],
  assistantAccessMode: "ASK",
};

describe("GET /api/projects/:id (summary)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue({
      id: "project-1",
      name: "项目一",
      code: "P001",
      clientName: "客户",
      amountWan: 100,
      deviceCount: 2,
      repairCycleDays: 30,
      startDate: "2026-01-01",
      expectedEndDate: "2026-12-31",
      status: "IN_PROGRESS",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    });
  });

  it("returns the summary for project members with a detail permission", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1?summary=true"), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.projectMemberFindFirst).not.toHaveBeenCalled(); // 管理员直接放行
    expect(mocks.projectFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "project-1" } }));
    expect(payload.data.name).toBe("项目一");
  });

  it("returns 403 for non-members before reading the project", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1?summary=true"), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller has no project detail permission", async () => {
    mocks.userHasPermission.mockResolvedValue(false);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/projects/project-1?summary=true"), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("PUT /api/projects/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.projectFindUnique.mockResolvedValue({
      id: "project-1",
      status: "IN_PROGRESS",
      startDate: "2026-01-01",
      expectedEndDate: "2026-12-31",
    });
  });

  it("requires project-info:edit for ordinary updates", async () => {
    mocks.userHasPermission.mockResolvedValue(false);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest("http://localhost/api/projects/project-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "新名称" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(expect.anything(), "project-info:edit");
    expect(mocks.projectUpdate).not.toHaveBeenCalled();
  });

  it("returns 403 for non-members before reading or updating the project", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest("http://localhost/api/projects/project-1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "新名称" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id", () => {
  it("keeps the system-admin-only delete semantics", async () => {
    vi.clearAllMocks();
    mocks.requireSystemAdmin.mockResolvedValue(forbidden());

    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest("http://localhost/api/projects/project-1", {
      method: "DELETE",
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
