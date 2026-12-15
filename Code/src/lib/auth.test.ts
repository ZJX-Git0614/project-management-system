import jwt, { type SignOptions } from "jsonwebtoken";
import { describe, expect, it, vi } from "vitest";

import {
  isTokenRevokedByPasswordChange,
  verifyTokenForRefresh,
  verifyTokenWithReason,
} from "@/lib/auth";

const secret = process.env.JWT_SECRET || "pms-dev-jwt-secret-change-in-production";
const signWithExpiry = (expiresIn: NonNullable<SignOptions["expiresIn"]>) => jwt.sign(
  { userId: "user-1", username: "user", displayName: "User" },
  secret,
  { expiresIn },
);

describe("auth token verification", () => {
  it("keeps expired but signed tokens refreshable", () => {
    const token = jwt.sign(
      { userId: "user-1", username: "user", displayName: "User" },
      secret,
      { expiresIn: "-1s" },
    );

    const normalResult = verifyTokenWithReason(token);
    const refreshPayload = verifyTokenForRefresh(token);

    expect(normalResult).toEqual({ payload: null, error: "TOKEN_EXPIRED" });
    expect(refreshPayload?.userId).toBe("user-1");
  });

  it("rejects forged expired tokens during refresh", () => {
    const token = jwt.sign(
      { userId: "user-1", username: "user", displayName: "User" },
      "wrong-secret",
      { expiresIn: "-1s" },
    );

    expect(verifyTokenWithReason(token)).toEqual({ payload: null, error: "TOKEN_INVALID" });
    expect(verifyTokenForRefresh(token)).toBeNull();
  });

  it("allows refreshing a token that expired one hour ago", () => {
    const token = signWithExpiry("-1h");

    const refreshPayload = verifyTokenForRefresh(token);

    expect(refreshPayload?.userId).toBe("user-1");
    expect(typeof refreshPayload?.iat).toBe("number");
    expect(typeof refreshPayload?.exp).toBe("number");
  });

  it("rejects refreshing a token that expired eight days ago beyond the grace window", () => {
    const token = signWithExpiry("-8d");

    expect(verifyTokenWithReason(token)).toEqual({ payload: null, error: "TOKEN_EXPIRED" });
    expect(verifyTokenForRefresh(token)).toBeNull();
  });

  it("honors the JWT_MAX_REFRESH_AGE_DAYS override", async () => {
    vi.resetModules();
    vi.stubEnv("JWT_MAX_REFRESH_AGE_DAYS", "1");
    try {
      const freshAuth = await import("@/lib/auth");
      expect(freshAuth.verifyTokenForRefresh(signWithExpiry("-2d"))).toBeNull();
      expect(freshAuth.verifyTokenForRefresh(signWithExpiry("-1h"))?.userId).toBe("user-1");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("isTokenRevokedByPasswordChange", () => {
  const passwordUpdatedAt = new Date("2026-12-15T10:00:00.000Z");
  const updatedSeconds = Math.floor(passwordUpdatedAt.getTime() / 1000);

  it("revokes tokens issued ten seconds before the password change", () => {
    expect(isTokenRevokedByPasswordChange({ iat: updatedSeconds - 10 }, passwordUpdatedAt)).toBe(true);
  });

  it("keeps the two-second same-request signing tolerance", () => {
    expect(isTokenRevokedByPasswordChange({ iat: updatedSeconds }, passwordUpdatedAt)).toBe(false);
    expect(isTokenRevokedByPasswordChange({ iat: updatedSeconds - 2 }, passwordUpdatedAt)).toBe(false);
    expect(isTokenRevokedByPasswordChange({ iat: updatedSeconds - 3 }, passwordUpdatedAt)).toBe(true);
  });

  it("never revokes when the account has no password change timestamp", () => {
    expect(isTokenRevokedByPasswordChange({ iat: 1 }, null)).toBe(false);
    expect(isTokenRevokedByPasswordChange({ iat: 1 }, undefined)).toBe(false);
  });

  it("revokes legacy tokens without iat once a password change timestamp exists", () => {
    expect(isTokenRevokedByPasswordChange({}, passwordUpdatedAt)).toBe(true);
  });
});
