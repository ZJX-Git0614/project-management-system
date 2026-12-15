import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { hashPassword } from "@/lib/auth"
import { ok, err, forbidden, notFound } from "@/lib/api-utils"
import { ADMIN_ROLE_NAME } from "@/lib/permissions"
import { parseRoleNames } from "@/lib/role-assignments"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const user = await requirePermission(req, "account-management:edit")
  if (isAuthFailure(user)) return user

  const existing = await prisma.userAccount.findUnique({
    where: { id },
    select: { id: true, assignedRoleNames: true },
  })
  if (!existing) return notFound("账号")

  // 重置管理员账号密码必须由系统管理员本人操作，防止委托的账号编辑权限越权接管超管
  const targetIsAdmin = parseRoleNames(existing.assignedRoleNames).includes(ADMIN_ROLE_NAME)
  if (targetIsAdmin && !user.assignedRoleNames.includes(ADMIN_ROLE_NAME)) return forbidden()

  const body = await req.json()
  if (!body.password) return err("密码不能为空")

  await prisma.userAccount.update({
    where: { id },
    data: {
      passwordHash: hashPassword(body.password),
      passwordResetRequired: true,
      // 同步刷新改密时间，使该账号此前签发的所有旧 Token 立即失效
      passwordUpdatedAt: new Date(),
    },
  })

  return ok({ message: "密码已重置" })
}
