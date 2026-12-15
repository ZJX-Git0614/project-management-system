import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userAccountFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userAccount: { findUnique: mocks.userAccountFindUnique },
  },
}));

const secret = process.env.JWT_SECRET || "pms-dev-jwt-secret-change-in-production";
const basePayload = { userId: "user-1", username: "zhangsan", displayName: "张三" };
const baseUser = {
  id: "user-1",
  username: "zhangsan",
  displayName: "张三",
  enabled: true,
  assignedRoleNames: JSON.stringify(["项目成员"]),
  passwordResetRequired: false,
  passwordUpdatedAt: null as Date | null,
};

const postRefresh = async (token: string) => {
  const { POST } = await import("./route");
  return POST(new Request("http://localhost/api/auth/refresh", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }) as never);
};

describe("POST /api/auth/refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userAccountFindUnique.mockResolvedValue(baseUser);
  });

  it("refreshes a token that expired one hour ago", async () => {
    const token = jwt.sign(basePayload, secret, { expiresIn: "-1h" });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.success).toBe(true);
    expect(typeof payload.data.token).toBe("string");
    expect(payload.data.user).toMatchObject({ id: "user-1", displayName: "张三" });
  });

  it("rejects a token that expired eight days ago", async () => {
    const token = jwt.sign(basePayload, secret, { expiresIn: "-8d" });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.code).toBe("TOKEN_INVALID");
    expect(mocks.userAccountFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a still-valid token issued before the last password change", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = jwt.sign({ ...basePayload, iat: nowSeconds - 10, exp: nowSeconds + 3600 }, secret);
    mocks.userAccountFindUnique.mockResolvedValue({
      ...baseUser,
      passwordUpdatedAt: new Date(nowSeconds * 1000),
    });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.code).toBe("TOKEN_INVALID");
  });

  it("accepts a token issued after the last password change", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = jwt.sign({ ...basePayload, iat: nowSeconds, exp: nowSeconds + 3600 }, secret);
    mocks.userAccountFindUnique.mockResolvedValue({
      ...baseUser,
      passwordUpdatedAt: new Date((nowSeconds - 60) * 1000),
    });

    const response = await postRefresh(token);

    expect(response.status).toBe(200);
  });

  it("rejects disabled accounts with TOKEN_INVALID", async () => {
    const token = jwt.sign(basePayload, secret, { expiresIn: "1h" });
    mocks.userAccountFindUnique.mockResolvedValue({ ...baseUser, enabled: false });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.code).toBe("TOKEN_INVALID");
  });

  it("keeps FORCED_RESET for accounts that must reset their password on a fresh token", async () => {
    const token = jwt.sign(basePayload, secret, { expiresIn: "1h" });
    mocks.userAccountFindUnique.mockResolvedValue({ ...baseUser, passwordResetRequired: true });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.code).toBe("FORCED_RESET");
  });

  it("returns TOKEN_INVALID for a revoked token even when a password reset is pending", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = jwt.sign({ ...basePayload, iat: nowSeconds - 30, exp: nowSeconds + 3600 }, secret);
    mocks.userAccountFindUnique.mockResolvedValue({
      ...baseUser,
      passwordResetRequired: true,
      passwordUpdatedAt: new Date(nowSeconds * 1000),
    });

    const response = await postRefresh(token);
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.code).toBe("TOKEN_INVALID");
  });
});
