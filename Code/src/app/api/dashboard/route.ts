import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok } from "@/lib/api-utils"
import { accessibleProjectWhere } from "@/lib/project-access"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"
import { ProjectStatus } from "@/domain/enums"

// GET /api/dashboard
export async function GET(req: NextRequest) {
  const user = await requirePermission(req, "project-list:view")
  if (isAuthFailure(user)) return user

  // 统计口径限定在当前用户可访问的项目范围内，避免向非管理员泄露全公司数据
  const projectWhere = accessibleProjectWhere(user)

  const projects = await prisma.project.findMany({
    where: projectWhere,
    select: { status: true },
  })
  const projectsByStatus: Record<string, number> = {}
  for (const p of projects) {
    projectsByStatus[p.status] = (projectsByStatus[p.status] || 0) + 1
  }

  const totalMembers = await prisma.projectMember.count({ where: { project: projectWhere } })
  const totalWeeklyItems = await prisma.weeklyItem.count({ where: { project: projectWhere } })

  const weeklyItemsByStatus = await prisma.weeklyItem.groupBy({
    by: ["status"],
    where: { project: projectWhere },
    _count: true,
  })

  const todosByStatus = await prisma.todoItem.groupBy({
    by: ["status"],
    where: { project: projectWhere },
    _count: true,
  })

  const recentHistory = await prisma.operationHistory.findMany({
    where: { project: projectWhere },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: {
      project: { select: { id: true, name: true } },
    },
  })

  return ok({
    totalProjects: projects.length,
    projectsByStatus: {
      [ProjectStatus.DRAFT]: projectsByStatus[ProjectStatus.DRAFT] ?? 0,
      [ProjectStatus.IN_PROGRESS]: projectsByStatus[ProjectStatus.IN_PROGRESS] ?? 0,
      [ProjectStatus.COMPLETED]: projectsByStatus[ProjectStatus.COMPLETED] ?? 0,
      [ProjectStatus.VOIDED]: projectsByStatus[ProjectStatus.VOIDED] ?? 0,
    },
    totalMembers,
    totalWeeklyItems,
    weeklyItemsByStatus: Object.fromEntries(
      weeklyItemsByStatus.map((r) => [r.status, r._count])
    ),
    todoCounts: Object.fromEntries(
      todosByStatus.map((t) => [t.status, t._count])
    ),
    recentHistory: recentHistory.map((h) => ({
      id: h.id,
      projectId: h.projectId,
      projectName: h.project.name,
      entityType: h.entityType,
      entityId: h.entityId,
      actionType: h.actionType,
      operator: h.operator,
      detail: h.detail,
      createdAt: h.createdAt.toISOString(),
    })),
  })
}
