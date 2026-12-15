import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { err, ok } from "@/lib/api-utils"
import { buildPersonsByRoleFromAccounts } from "@/lib/role-persons"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"

const parsePersons = (value: string) => {
  try {
    const parsed = JSON.parse(value || "[]")
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

// GET /api/role-config
export async function GET(req: NextRequest) {
  const user = await requirePermission(req, ["role-config:view", "project-members:view", "project-members:create"])
  if (isAuthFailure(user)) return user

  const configs = await prisma.roleConfig.findMany({
    orderBy: { createdAt: "asc" },
  })

  const getPersonsForRole = await buildPersonsByRoleFromAccounts()

  return ok(
    configs.map((c) => ({
      ...c,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      persons: (() => {
        const syncedPersons = getPersonsForRole(c.roleName)
        return syncedPersons.length > 0 ? syncedPersons : parsePersons(c.persons)
      })(),
    }))
  )
}

// POST /api/role-config
export async function POST(req: NextRequest) {
  const user = await requirePermission(req, "role-config:edit")
  if (isAuthFailure(user)) return user

  const body = await req.json()
  if (body.systemPreset !== undefined) return err("系统预置标记不可修改", 403)
  const roleName = typeof body.roleName === "string" ? body.roleName.trim() : ""
  if (!roleName) return err("角色名称不能为空")

  const existing = await prisma.roleConfig.findUnique({
    where: { roleName },
  })
  if (existing) return err("角色名称已存在")

  const config = await prisma.roleConfig.create({
    data: {
      roleName,
      allowMultiple: Boolean(body.allowMultiple),
      systemPreset: false,
      persons: JSON.stringify(body.persons || []),
    },
  })

  return ok(
    {
      ...config,
      createdAt: config.createdAt.toISOString(),
      updatedAt: config.updatedAt.toISOString(),
    },
    201
  )
}
