import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { signToken } from "@/lib/auth";
import { requireSuperAdmin } from "@/lib/admin-auth";

const mocks = vi.hoisted(() => ({
  userAccountFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userAccount: { findUnique: mocks.userAccountFindUnique },
    permissionTree: { findUnique: vi.fn() },
  },
}));

const secret = process.env.JWT_SECRET || "pms-dev-jwt-secret-change-in-production";

type AccountState = {
  id: string;
  username: string;
  displayName: string;
  enabled: boolean;
  assignedRoleNames: string;
  assistantAccessMode: string;
  passwordUpdatedAt: Date | null;
};

let adminAccount: AccountState;

const requestWith = (token: string) => new Request("http://localhost/api/admin/data-cleanup", {
  headers: { authorization: `Bearer ${token}` },
}) as never;

const freshToken = (account: AccountState) => signToken({
  userId: account.id,
  username: account.username,
  displayName: account.displayName,
});

describe("requireSuperAdmin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminAccount = {
      id: "account-admin",
      username: "admin",
      displayName: "超级管理员",
      enabled: true,
      assignedRoleNames: JSON.stringify(["管理员"]),
      assistantAccessMode: "REQUEST_APPROVAL",
      passwordUpdatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    };
    mocks.userAccountFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (
      where.id === adminAccount.id ? { ...adminAccount } : null
    ));
  });

  it("returns the authenticated administrator for a fresh token", async () => {
    const auth = await requireSuperAdmin(requestWith(freshToken(adminAccount)));

    expect("response" in auth).toBe(false);
    if (!("response" in auth)) {
      expect(auth.user.userId).toBe("account-admin");
      expect(auth.user.displayName).toBe("超级管理员");
    }
  });

  it("rejects a valid but non-administrator token with 403", async () => {
    const memberToken = signToken({
      userId: "account-member",
      username: "member",
      displayName: "普通成员",
    });
    mocks.userAccountFindUnique.mockResolvedValue({
      id: "account-member",
      username: "member",
      displayName: "普通成员",
      enabled: true,
      assignedRoleNames: JSON.stringify(["项目成员"]),
      assistantAccessMode: "REQUEST_APPROVAL",
      passwordUpdatedAt: null,
    });

    const auth = await requireSuperAdmin(requestWith(memberToken));

    expect("response" in auth).toBe(true);
    expect("response" in auth ? auth.response?.status : null).toBe(403);
  });

  it("rejects a disabled administrator with 401", async () => {
    adminAccount.enabled = false;

    const auth = await requireSuperAdmin(requestWith(freshToken(adminAccount)));

    expect("response" in auth).toBe(true);
    expect("response" in auth ? auth.response?.status : null).toBe(401);
  });

  it("rejects an administrator token issued before the last password change", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const oldToken = jwt.sign(
      {
        userId: adminAccount.id,
        username: adminAccount.username,
        displayName: adminAccount.displayName,
        iat: nowSeconds - 10,
        exp: nowSeconds + 3600,
      },
      secret,
    );
    adminAccount.passwordUpdatedAt = new Date(nowSeconds * 1000);

    const auth = await requireSuperAdmin(requestWith(oldToken));

    expect("response" in auth).toBe(true);
    expect("response" in auth ? auth.response?.status : null).toBe(401);
  });

  it("rejects missing tokens with 401", async () => {
    const auth = await requireSuperAdmin(new Request("http://localhost/api/admin/data-cleanup") as never);

    expect("response" in auth).toBe(true);
    expect("response" in auth ? auth.response?.status : null).toBe(401);
  });
});
