import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  buildPersonsByRoleFromAccounts: vi.fn(),
  roleConfigFindMany: vi.fn(),
  roleConfigFindUnique: vi.fn(),
  roleConfigCreate: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof Response,
}));
vi.mock("@/lib/role-persons", () => ({ buildPersonsByRoleFromAccounts: mocks.buildPersonsByRoleFromAccounts }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    roleConfig: {
      findMany: mocks.roleConfigFindMany,
      findUnique: mocks.roleConfigFindUnique,
      create: mocks.roleConfigCreate,
    },
  },
}));

describe("POST /api/role-config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({ displayName: "管理员", assignedRoleNames: ["管理员"] });
  });

  it("rejects role creation without role-config edit permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/role-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roleName: "测试角色" }),
    });

    const response = await POST(request as never);

    expect(response.status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "role-config:edit");
    expect(mocks.roleConfigCreate).not.toHaveBeenCalled();
  });

  it("never allows callers to create a system preset role", async () => {
    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/role-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roleName: "伪预置角色", systemPreset: true }),
    });

    const response = await POST(request as never);

    expect(response.status).toBe(403);
    expect(mocks.roleConfigCreate).not.toHaveBeenCalled();
  });
});

describe("GET /api/role-config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue({ displayName: "项目经理", assignedRoleNames: ["项目经理"] });
    mocks.roleConfigFindMany.mockResolvedValue([
      {
        id: "role-1",
        roleName: "开发",
        allowMultiple: true,
        systemPreset: false,
        persons: "[]",
        createdAt: new Date("2026-08-04T00:00:00.000Z"),
        updatedAt: new Date("2026-08-04T01:00:00.000Z"),
      },
    ]);
    mocks.buildPersonsByRoleFromAccounts.mockResolvedValue(() => []);
  });

  it("allows project member pickers through the project-members create permission", async () => {
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/role-config") as never);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(
      expect.anything(),
      ["role-config:view", "project-members:view", "project-members:create"],
    );
    expect(payload.data[0]).toMatchObject({
      id: "role-1",
      roleName: "开发",
      createdAt: "2026-08-04T00:00:00.000Z",
    });
  });

  it("returns 403 when the caller has none of the read permission keys", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { GET } = await import("./route");

    const response = await GET(new Request("http://localhost/api/role-config") as never);

    expect(response.status).toBe(403);
    expect(mocks.roleConfigFindMany).not.toHaveBeenCalled();
  });
});
