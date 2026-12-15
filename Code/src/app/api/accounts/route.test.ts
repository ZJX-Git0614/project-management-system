import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  userHasPermission: vi.fn(),
  userAccountFindMany: vi.fn(),
  userAccountFindUnique: vi.fn(),
  userAccountCreate: vi.fn(),
  roleConfigFindMany: vi.fn(),
  roleConfigCount: vi.fn(),
  syncRoleConfigPersonsFromAccounts: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  hashPassword: vi.fn(() => "hashed-password"),
}));
vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  userHasPermission: mocks.userHasPermission,
  isAuthFailure: (value: unknown) => value instanceof Response,
}));
vi.mock("@/lib/role-persons", () => ({
  syncRoleConfigPersonsFromAccounts: mocks.syncRoleConfigPersonsFromAccounts,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    userAccount: {
      findMany: mocks.userAccountFindMany,
      findUnique: mocks.userAccountFindUnique,
      create: mocks.userAccountCreate,
    },
    roleConfig: {
      findMany: mocks.roleConfigFindMany,
      count: mocks.roleConfigCount,
    },
  },
}));

const adminUser = {
  userId: "user-admin",
  username: "admin",
  displayName: "管理员",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "REQUEST_APPROVAL",
};
const nonAdminEditor = {
  userId: "user-editor",
  username: "editor",
  displayName: "账号管理员",
  assignedRoleNames: ["项目经理"],
  assistantAccessMode: "REQUEST_APPROVAL",
};

describe("POST /api/accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
  });

  it("rejects account creation without account-management edit permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "tester", password: "secret", displayName: "测试员" }),
    });

    const response = await POST(request as never);

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "account-management:edit");
    expect(mocks.userAccountCreate).not.toHaveBeenCalled();
  });

  it("rejects creating an administrator account when the operator is not a system administrator", async () => {
    mocks.requirePermission.mockResolvedValue(nonAdminEditor);
    mocks.userAccountFindUnique.mockResolvedValue(null);
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "evil-admin",
        password: "secret",
        displayName: "越权管理员",
        assignedRoleNames: ["管理员"],
      }),
    });

    const response = await POST(request as never);

    expect(response.status).toBe(403);
    expect(mocks.roleConfigCount).not.toHaveBeenCalled();
    expect(mocks.userAccountCreate).not.toHaveBeenCalled();
  });

  it("allows a system administrator to create another administrator account", async () => {
    mocks.userAccountFindUnique.mockResolvedValue(null);
    mocks.roleConfigCount.mockResolvedValue(1);
    mocks.userAccountCreate.mockResolvedValue({
      id: "account-new",
      username: "admin2",
      displayName: "第二管理员",
      enabled: true,
      assignedRoleNames: JSON.stringify(["管理员"]),
      passwordResetRequired: true,
      createdAt: new Date("2026-12-15T00:00:00.000Z"),
    });
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin2",
        password: "secret",
        displayName: "第二管理员",
        assignedRoleNames: ["管理员"],
      }),
    });

    const response = await POST(request as never);
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload.data.assignedRoleNames).toEqual(["管理员"]);
    expect(mocks.userAccountCreate.mock.calls[0][0].data.passwordUpdatedAt).toBeInstanceOf(Date);
  });
});

describe("GET /api/accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.roleConfigFindMany.mockResolvedValue([{ roleName: "管理员" }, { roleName: "项目成员" }]);
  });

  it("requires project-members create or account-management view permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/accounts") as never);

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(
      expect.anything(),
      ["account-management:view", "project-members:create"],
    );
    expect(mocks.userAccountFindMany).not.toHaveBeenCalled();
  });

  it("returns only enabled accounts with minimal picker fields for project-members:create users", async () => {
    mocks.requirePermission.mockResolvedValue({
      userId: "user-pm",
      username: "pm",
      displayName: "项目经理",
      assignedRoleNames: ["项目成员"],
      assistantAccessMode: "REQUEST_APPROVAL",
    });
    mocks.userHasPermission.mockResolvedValue(false);
    mocks.userAccountFindMany.mockResolvedValue([
      { id: "account-1", username: "zhangsan", displayName: "张三", assignedRoleNames: JSON.stringify(["项目成员", "已删除角色"]) },
    ]);
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/accounts") as never);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.userAccountFindMany).toHaveBeenCalledWith({
      where: { enabled: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, username: true, displayName: true, assignedRoleNames: true },
    });
    expect(payload.data).toEqual([
      { id: "account-1", username: "zhangsan", displayName: "张三", enabled: true, assignedRoleNames: ["项目成员"] },
    ]);
  });

  it("returns full account management fields when the user can view account management", async () => {
    mocks.userAccountFindMany.mockResolvedValue([
      {
        id: "account-1",
        username: "zhangsan",
        displayName: "张三",
        enabled: true,
        assignedRoleNames: JSON.stringify(["项目成员"]),
        passwordResetRequired: false,
        passwordUpdatedAt: new Date("2026-12-01T00:00:00.000Z"),
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        projectMemberships: [
          {
            id: "member-1",
            projectId: "project-1",
            roleName: "项目成员",
            project: { name: "示例项目" },
          },
        ],
      },
    ]);
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/accounts") as never);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.data[0]).toMatchObject({
      id: "account-1",
      enabled: true,
      passwordResetRequired: false,
      passwordUpdatedAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-11-01T00:00:00.000Z",
      assignedRoleNames: ["项目成员"],
    });
    expect(payload.data[0].projectMemberships[0]).toMatchObject({
      id: "member-1",
      projectId: "project-1",
      roleNames: ["项目成员"],
    });
  });
});
