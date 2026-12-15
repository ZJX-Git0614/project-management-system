import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  projectMemberFindMany: vi.fn(),
  projectMemberCreate: vi.fn(),
  roleConfigFindMany: vi.fn(),
  userAccountFindFirst: vi.fn(),
  operationHistoryCreate: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: {
      findFirst: mocks.projectMemberFindFirst,
      findMany: mocks.projectMemberFindMany,
      create: mocks.projectMemberCreate,
    },
    roleConfig: { findMany: mocks.roleConfigFindMany },
    userAccount: { findFirst: mocks.userAccountFindFirst },
    operationHistory: { create: mocks.operationHistoryCreate },
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/members";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("GET /api/projects/:id/members", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.roleConfigFindMany.mockResolvedValue([{ roleName: "项目成员" }]);
    mocks.projectMemberFindMany.mockResolvedValue([
      {
        id: "member-1",
        projectId: "project-1",
        accountId: "account-1",
        roleName: "项目成员",
        personName: "张三",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        account: { displayName: "张三", assignedRoleNames: JSON.stringify(["项目成员"]) },
      },
    ]);
  });

  it("returns project members for callers with project access", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-members:view");
    expect(mocks.projectMemberFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(payload.data[0].personName).toBe("张三");
  });

  it("returns 403 for non-members and callers without project-members:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.projectMemberFindMany).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.projectMemberFindMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/:id/members", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.roleConfigFindMany.mockResolvedValue([{ roleName: "项目成员" }]);
    mocks.userAccountFindFirst.mockResolvedValue({
      id: "account-2",
      displayName: "李四",
      assignedRoleNames: JSON.stringify(["项目成员"]),
    });
    mocks.projectMemberFindFirst.mockResolvedValue(null);
    mocks.projectMemberCreate.mockResolvedValue({
      id: "member-2",
      projectId: "project-1",
      accountId: "account-2",
      roleName: "项目成员",
      personName: "李四",
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-members:create and adds the member to the target project", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "account-2" }),
    }), params);
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-members:create");
    expect(mocks.projectMemberCreate).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        accountId: "account-2",
        roleName: "项目成员",
        personName: "李四",
      },
    });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "CREATE" }),
    }));
    expect(payload.data.personName).toBe("李四");
  });

  it("returns 403 for non-members before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "account-2" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.projectMemberCreate).not.toHaveBeenCalled();
  });
});
