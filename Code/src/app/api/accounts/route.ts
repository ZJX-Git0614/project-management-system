import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { hashPassword } from "@/lib/auth"
import { err, forbidden, ok } from "@/lib/api-utils"
import { ADMIN_ROLE_NAME } from "@/lib/permissions"
import { syncRoleConfigPersonsFromAccounts } from "@/lib/role-persons"
import { normalizeRoleNames, parseRoleNames } from "@/lib/role-assignments"
import { isAuthFailure, requirePermission, userHasPermission } from "@/lib/server-auth"

export async function GET(req: NextRequest) {
  const user = await requirePermission(req, ["account-management:view", "project-members:create"])
  if (isAuthFailure(user)) return user

  const canViewAccounts = user.assignedRoleNames.includes(ADMIN_ROLE_NAME)
    || await userHasPermission(user, "account-management:view")

  // 仅具备项目成员维护权限的用户只返回启用账号的最小选人字段，避免账号/角色信息被枚举
  if (!canViewAccounts) {
    const [enabledAccounts, roleConfigs] = await Promise.all([
      prisma.userAccount.findMany({
        where: { enabled: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, username: true, displayName: true, assignedRoleNames: true },
      }),
      prisma.roleConfig.findMany({ select: { roleName: true } }),
    ])
    const validRoleNames = new Set(roleConfigs.map((role) => role.roleName))
    return ok(
      enabledAccounts.map((account) => ({
        id: account.id,
        username: account.username,
        displayName: account.displayName,
        // 前端选人组件按 enabled 过滤候选人；此处仅返回启用账号，故恒为 true
        enabled: true,
        assignedRoleNames: parseRoleNames(account.assignedRoleNames).filter((roleName) => validRoleNames.has(roleName)),
      }))
    )
  }

  const [accounts, roleConfigs] = await Promise.all([
    prisma.userAccount.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        username: true,
        displayName: true,
        enabled: true,
        assignedRoleNames: true,
        passwordResetRequired: true,
        passwordUpdatedAt: true,
        createdAt: true,
        projectMemberships: {
          select: {
            id: true,
            projectId: true,
            roleName: true,
            project: { select: { name: true } },
          },
          orderBy: [{ projectId: "asc" }, { roleName: "asc" }],
        },
      },
    }),
    prisma.roleConfig.findMany({ select: { roleName: true } }),
  ])
  const validRoleNames = new Set(roleConfigs.map((role) => role.roleName))

  return ok(
    accounts.map((a) => {
      const assignedRoleNames = parseRoleNames(a.assignedRoleNames).filter((roleName) => validRoleNames.has(roleName));
      return {
        ...a,
        assignedRoleNames,
        projectMemberships: a.projectMemberships.map((membership) => ({
          ...membership,
          roleName: assignedRoleNames.join("、"),
          roleNames: assignedRoleNames,
        })),
        passwordUpdatedAt: a.passwordUpdatedAt?.toISOString() ?? null,
        createdAt: a.createdAt.toISOString(),
      };
    })
  )
}

export async function POST(req: NextRequest) {
  const authUser = await requirePermission(req, "account-management:edit")
  if (isAuthFailure(authUser)) return authUser

  const body = await req.json()
  if (!body.username || !body.password) return err("用户名和密码不能为空")
  if (!body.displayName) return err("显示名不能为空")

  const existing = await prisma.userAccount.findUnique({
    where: { username: body.username },
  })
  if (existing) return err("用户名已存在")

  const assignedRoleNames = normalizeRoleNames(body.assignedRoleNames)
  // 创建管理员账号属于超管专属操作，防止仅有账号编辑权限的用户越权创建超管
  if (assignedRoleNames.includes(ADMIN_ROLE_NAME) && !authUser.assignedRoleNames.includes(ADMIN_ROLE_NAME)) {
    return forbidden()
  }
  const validRoleCount = await prisma.roleConfig.count({
    where: { roleName: { in: assignedRoleNames } },
  })
  if (validRoleCount !== assignedRoleNames.length) return err("所选角色已发生变化，请刷新页面后重新选择")

  const account = await prisma.userAccount.create({
    data: {
      username: body.username,
      displayName: body.displayName,
      enabled: body.enabled ?? true,
      assignedRoleNames: JSON.stringify(assignedRoleNames),
      passwordHash: hashPassword(body.password),
      passwordResetRequired: true,
      passwordUpdatedAt: new Date(),
    },
    select: {
      id: true,
      username: true,
      displayName: true,
      enabled: true,
      assignedRoleNames: true,
      passwordResetRequired: true,
      createdAt: true,
    },
  })

  await syncRoleConfigPersonsFromAccounts()

  return ok(
    { ...account, assignedRoleNames: parseRoleNames(account.assignedRoleNames), createdAt: account.createdAt.toISOString() },
    201
  )
}
