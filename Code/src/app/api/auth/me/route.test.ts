import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userAccountFindUnique: vi.fn(),
  userAccountUpdate: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userAccount: {
      findUnique: mocks.userAccountFindUnique,
      update: mocks.userAccountUpdate,
    },
  },
}));

const secret = process.env.JWT_SECRET || "pms-dev-jwt-secret-change-in-production";

type AccountState = {
  id: string;
  username: string;
  displayName: string;
  enabled: boolean;
  assignedRoleNames: string;
  passwordHash: string;
  passwordResetRequired: boolean;
  passwordUpdatedAt: Date | null;
  assistantAccessMode: string;
};

let account: AccountState;

const tokenIssuedAt = (issuedAtSeconds: number) => jwt.sign(
  {
    userId: account.id,
    username: account.username,
    displayName: account.displayName,
    iat: issuedAtSeconds,
    exp: Math.floor(Date.now() / 1000) + 3600,
  },
  secret,
);

const getMe = async (token: string) => {
  const { GET } = await import("./route");
  return GET(new Request("http://localhost/api/auth/me", {
    headers: { authorization: `Bearer ${token}` },
  }) as never);
};

const changePassword = async (token: string, newPassword: string) => {
  const { PUT } = await import("./route");
  return PUT(new Request("http://localhost/api/auth/me", {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ newPassword }),
  }) as never);
};

describe("GET/PUT /api/auth/me password rotation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const oldPasswordUpdatedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    account = {
      id: "user-1",
      username: "zhangsan",
      displayName: "张三",
      enabled: true,
      assignedRoleNames: JSON.stringify(["项目成员"]),
      passwordHash: "old-hash",
      passwordResetRequired: true,
      passwordUpdatedAt: oldPasswordUpdatedAt,
      assistantAccessMode: "REQUEST_APPROVAL",
    };
    mocks.userAccountFindUnique.mockImplementation(async () => ({ ...account }));
    mocks.userAccountUpdate.mockImplementation(async ({ data }: { data: Partial<AccountState> }) => {
      account = { ...account, ...data };
      return { ...account };
    });
  });

  it("invalidates old tokens immediately after self-service password change while accepting the newly issued token", async () => {
    const oldToken = tokenIssuedAt(Math.floor(Date.now() / 1000) - 10);

    // 改密前旧 Token 正常可用
    expect((await getMe(oldToken)).status).toBe(200);

    const putResponse = await changePassword(oldToken, "new-password-123");
    const putPayload = await putResponse.json();

    expect(putResponse.status).toBe(200);
    expect(putPayload.data.token).toBeTypeOf("string");
    expect(mocks.userAccountUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.userAccountUpdate.mock.calls[0][0].data.passwordUpdatedAt).toBeInstanceOf(Date);
    expect(mocks.userAccountUpdate.mock.calls[0][0].data.passwordResetRequired).toBe(false);
    expect(mocks.userAccountUpdate.mock.calls[0][0].data.passwordHash).not.toBe("new-password-123");

    // 改密后旧 Token 立即失效
    expect((await getMe(oldToken)).status).toBe(401);
    expect((await changePassword(oldToken, "another-password")).status).toBe(401);

    // 同一次改密响应中新签发的 Token 依靠 2 秒容差立即可用
    expect((await getMe(putPayload.data.token)).status).toBe(200);
  });

  it("keeps a token revoked once passwordUpdatedAt is newer than iat by more than two seconds", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = tokenIssuedAt(nowSeconds - 30);
    account.passwordUpdatedAt = new Date(nowSeconds * 1000);

    const response = await getMe(token);

    expect(response.status).toBe(401);
  });

  it("rejects tokens for disabled accounts", async () => {
    const token = tokenIssuedAt(Math.floor(Date.now() / 1000));
    account.enabled = false;

    expect((await getMe(token)).status).toBe(401);
  });
});
