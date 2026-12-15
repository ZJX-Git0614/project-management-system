import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok, err } from "@/lib/api-utils"
import { accessibleProjectWhere } from "@/lib/project-access"
import { getAuthenticatedUser, userHasPermission } from "@/lib/server-auth"
import { ProjectStatus } from "@/domain/enums"

// GET /api/overview
// 全局聚合：项目总数/状态分布、当前周事项统计
export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser(req)
  if (!user) return err("未登录", 401)
  if (!await userHasPermission(user, "project-gantt:view")) return err("权限不足", 403)
  // P0.2：总览只聚合当前账号有项目访问权的项目，禁止向非管理员泄露全公司项目与任务。
  const projectWhere = accessibleProjectWhere(user)

  const today = new Date()
  const day = today.getDay() || 7
  const monday = new Date(today)
  monday.setDate(today.getDate() - (day - 1))
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  const weekStart = monday.toISOString().slice(0, 10)
  const weekEnd = sunday.toISOString().slice(0, 10)

  const [
    totalProjects,
    inProgressProjects,
    completedProjects,
    voidedProjects,
    weeklyAll,
    weeklyDone,
    ganttTasks,
  ] = await Promise.all([
    prisma.project.count({ where: projectWhere }),
    prisma.project.count({ where: { ...projectWhere, status: ProjectStatus.IN_PROGRESS } }),
    prisma.project.count({ where: { ...projectWhere, status: ProjectStatus.COMPLETED } }),
    prisma.project.count({ where: { ...projectWhere, status: ProjectStatus.VOIDED } }),
    prisma.weeklyItem.count({ where: { project: projectWhere, dueDate: { gte: weekStart, lte: weekEnd } } }),
    prisma.weeklyItem.count({ where: { project: projectWhere, dueDate: { gte: weekStart, lte: weekEnd }, status: "DONE" } }),
    prisma.projectGanttTask.findMany({
      where: { project: projectWhere },
      orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
      include: {
        project: {
          select: { id: true, name: true, code: true, status: true },
        },
      },
    }),
  ])

  return ok({
    projects: {
      total: totalProjects,
      inProgress: inProgressProjects,
      completed: completedProjects,
      voided: voidedProjects,
    },
    weeklyItems: {
      total: weeklyAll,
      done: weeklyDone,
      weekStart,
      weekEnd,
    },
    ganttTasks: ganttTasks.map((task) => ({
      ...task,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    })),
  })
}
