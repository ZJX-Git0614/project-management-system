import { beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "@/lib/auth";

const mocks = vi.hoisted(() => ({
  userAccountFindUnique: vi.fn(),
  userAccountUpdate: vi.fn(),
  permissionTreeFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userAccount: {
      findUnique: mocks.userAccountFindUnique,
      update: mocks.userAccountUpdate,
    },
    permissionTree: { findUnique: mocks.permissionTreeFindUnique },
  },
}));

type TestAccount = {
  id: string;
  username: string;
  displayName: string;
  enabled: boolean;
  assignedRoleNames: string;
  assistantAccessMode: string;
  passwordUpdatedAt: Date | null;
};

const accounts: Record<string, TestAccount> = {
  "account-admin": {
    id: "account-admin",
    username: "admin",
    displayName: "超级管理员",
    enabled: true,
    assignedRoleNames: JSON.stringify(["管理员"]),
    assistantAccessMode: "REQUEST_APPROVAL",
    passwordUpdatedAt: null,
  },
  "account-editor": {
    id: "account-editor",
    username: "account-editor",
    displayName: "账号管理员",
    enabled: true,
    assignedRoleNames: JSON.stringify(["账号管理员"]),
    assistantAccessMode: "REQUEST_APPROVAL",
    passwordUpdatedAt: null,
  },
  "account-member": {
    id: "account-member",
    username: "member",
    displayName: "普通成员",
    enabled: true,
    assignedRoleNames: JSON.stringify(["项目成员"]),
    assistantAccessMode: "REQUEST_APPROVAL",
    passwordUpdatedAt: null,
  },
  "account-target": {
    id: "account-target",
    username: "target",
    displayName: "目标账号",
    enabled: true,
    assignedRoleNames: JSON.stringify(["项目成员"]),
    assistantAccessMode: "REQUEST_APPROVAL",
    passwordUpdatedAt: null,
  },
};

const tokenFor = (account: TestAccount) => signToken({
  userId: account.id,
  username: account.username,
  displayName: account.displayName,
});

const putPassword = async (token: string, targetId: string, password = "new-password-123") => {
  const { PUT } = await import("./route");
  const request = new Request(`http://localhost/api/accounts/${targetId}/password`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ password }),
  });
  return PUT(request as never, { params: Promise.resolve({ id: targetId }) });
};

describe("PUT /api/accounts/:id/password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(accounts)) {
      accounts[key].enabled = true;
    }
    mocks.userAccountFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (
      accounts[where.id] ?? null
    ));
    mocks.userAccountUpdate.mockResolvedValue({ id: "account-target" });
    mocks.permissionTreeFindUnique.mockResolvedValue({
      data: JSON.stringify({ "账号管理员": ["account-management:edit"] }),
    });
  });

  it("returns 403 for a normal member without account-management edit permission", async () => {
    const response = await putPassword(tokenFor(accounts["account-member"]), "account-target");

    expect(response.status).toBe(403);
    expect(mocks.userAccountUpdate).not.toHaveBeenCalled();
  });

  it("returns 403 when a delegated account editor tries to reset an administrator password", async () => {
    const response = await putPassword(tokenFor(accounts["account-editor"]), "account-admin");

    expect(response.status).toBe(403);
    expect(mocks.userAccountUpdate).not.toHaveBeenCalled();
  });

  it("returns 401 when a disabled administrator calls the endpoint", async () => {
    accounts["account-admin"].enabled = false;

    const response = await putPassword(tokenFor(accounts["account-admin"]), "account-target");

    expect(response.status).toBe(401);
    expect(mocks.userAccountUpdate).not.toHaveBeenCalled();
  });

  it("allows an administrator to reset a password and writes passwordUpdatedAt", async () => {
    const response = await putPassword(tokenFor(accounts["account-admin"]), "account-target");

    expect(response.status).toBe(200);
    expect(mocks.userAccountUpdate).toHaveBeenCalledTimes(1);
    const updateArgs = mocks.userAccountUpdate.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: "account-target" });
    expect(updateArgs.data.passwordResetRequired).toBe(true);
    expect(updateArgs.data.passwordUpdatedAt).toBeInstanceOf(Date);
    expect(updateArgs.data.passwordHash).not.toBe("new-password-123");
    expect(updateArgs.data.passwordHash).not.toBe("");
  });

  it("allows an administrator to reset another administrator password", async () => {
    accounts["account-admin-2"] = {
      ...accounts["account-admin"],
      id: "account-admin-2",
      username: "admin2",
      displayName: "第二管理员",
    };
    try {
      const response = await putPassword(tokenFor(accounts["account-admin"]), "account-admin-2");
      expect(response.status).toBe(200);
      expect(mocks.userAccountUpdate).toHaveBeenCalledTimes(1);
    } finally {
      delete accounts["account-admin-2"];
    }
  });
});
