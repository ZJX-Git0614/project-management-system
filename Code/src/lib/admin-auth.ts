import type { NextRequest } from "next/server";

import { isAuthFailure, requireSystemAdmin } from "@/lib/server-auth";

/**
 * 超管守卫：统一复用 requireSystemAdmin，确保同时校验
 * 账号启用状态、管理员角色与改密后旧 Token 失效（passwordUpdatedAt）。
 * 返回形状保持 { response } | { user }，与既有调用方兼容。
 */
export const requireSuperAdmin = async (req: NextRequest) => {
  const user = await requireSystemAdmin(req);
  if (isAuthFailure(user)) return { response: user } as const;
  return { user } as const;
};
