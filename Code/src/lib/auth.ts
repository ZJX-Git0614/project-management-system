import jwt from "jsonwebtoken"
import bcrypt from "bcryptjs"
import { NextRequest } from "next/server"

const JWT_SECRET = process.env.JWT_SECRET || "pms-dev-jwt-secret-change-in-production"
const JWT_EXPIRES_IN = "24h"

export type TokenErrorCode = "TOKEN_EXPIRED" | "TOKEN_INVALID" | "TOKEN_MISSING"

export interface JwtPayload {
  userId: string
  username: string
  displayName: string
  /** 标准 JWT 签发时间（秒），用于改密后旧 Token 失效判定 */
  iat?: number
  /** 标准 JWT 过期时间（秒） */
  exp?: number
}

const DEFAULT_MAX_REFRESH_AGE_DAYS = 7

const parseMaxRefreshAgeDays = () => {
  const raw = process.env.JWT_MAX_REFRESH_AGE_DAYS
  const parsed = raw === undefined || raw === "" ? DEFAULT_MAX_REFRESH_AGE_DAYS : Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(1, parsed) : DEFAULT_MAX_REFRESH_AGE_DAYS
}

// 允许 Token 过期后最多 N 天内静默换新，避免泄露的旧 Token 被无限期刷新
const MAX_REFRESH_GRACE_SECONDS = parseMaxRefreshAgeDays() * 24 * 60 * 60

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 10)
}

export function verifyPassword(password: string, hash: string): boolean {
  return bcrypt.compareSync(password, hash)
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN })
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as JwtPayload
  } catch {
    return null
  }
}

export function verifyTokenWithReason(token: string): { payload: JwtPayload; error: null } | { payload: null; error: TokenErrorCode } {
  if (!token) return { payload: null, error: "TOKEN_MISSING" }
  try {
    return { payload: jwt.verify(token, JWT_SECRET) as JwtPayload, error: null }
  } catch (e) {
    if (e instanceof jwt.TokenExpiredError) {
      return { payload: null, error: "TOKEN_EXPIRED" }
    }
    return { payload: null, error: "TOKEN_INVALID" }
  }
}

export function verifyTokenForRefresh(token: string): JwtPayload | null {
  if (!token) return null
  const result = verifyTokenWithReason(token)
  if (result.payload) return result.payload
  if (result.error !== "TOKEN_EXPIRED") return null

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }) as JwtPayload
    const nowSeconds = Math.floor(Date.now() / 1000)
    // 过期 Token 必须带有 exp 且超出宽限期后不可再刷新
    if (typeof decoded.exp !== "number") return null
    if (nowSeconds - decoded.exp > MAX_REFRESH_GRACE_SECONDS) return null
    return decoded
  } catch {
    return null
  }
}

/**
 * 判断 Token 签发时间是否早于最后一次改密时间（预留 2 秒同秒签发容差）。
 * 预留容差用于保证本人改密成功后同一次请求内新签发的 Token 不会被误判失效。
 */
export function isTokenRevokedByPasswordChange(
  payload: Pick<JwtPayload, "iat">,
  passwordUpdatedAt?: Date | null,
): boolean {
  if (!passwordUpdatedAt) return false
  if (typeof payload.iat !== "number") return true
  const updatedSeconds = Math.floor(passwordUpdatedAt.getTime() / 1000)
  return payload.iat + 2 < updatedSeconds
}

export function getTokenFromRequest(req: NextRequest): string | null {
  const header = req.headers.get("authorization")
  if (!header?.startsWith("Bearer ")) return null
  return header.slice(7)
}

export function getUserFromRequest(req: NextRequest): JwtPayload | null {
  const token = getTokenFromRequest(req)
  if (!token) return null
  return verifyToken(token)
}

export function getAuthErrorFromRequest(req: NextRequest): TokenErrorCode | null {
  const token = getTokenFromRequest(req)
  if (!token) return "TOKEN_MISSING"
  const result = verifyTokenWithReason(token)
  return result.error
}

export function requireAuth(req: NextRequest): JwtPayload {
  const user = getUserFromRequest(req)
  if (!user) {
    throw new Error("UNAUTHORIZED")
  }
  return user
}
