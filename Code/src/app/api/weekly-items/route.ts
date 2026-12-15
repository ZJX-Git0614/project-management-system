import { NextRequest } from "next/server"
import type { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { ok, err, ensureMutableProject } from "@/lib/api-utils"
import { isValidItemProgress, itemProgressFields } from "@/lib/item-progress"
import {
  findProjectTasks,
  relationIdsFromBody,
  replaceWeeklyItemTaskLinks,
  serializeWeeklyItem,
  WEEKLY_ITEM_RELATION_INCLUDE,
} from "@/lib/project-associations"
import { accessibleProjectWhere, requireProjectAccess } from "@/lib/project-access"
import { acquireProjectWriteLock } from "@/lib/pg-project-lock"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"
import { nextWeeklyMatterCode } from "@/lib/weekly-matter-codes"

const EXTRA_FIELDS: readonly string[] = [
  "plannedStartDate", "actualStartDate", "plannedEndDate", "actualEndDate",
  "progress", "health", "issueAndAction", "dependency", "remark",
]

function buildExtraData(body: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const k of EXTRA_FIELDS) {
    if (body[k] !== undefined) data[k] = body[k]
  }
  return data
}

// GET /api/weekly-items?projectId=&startDate=&endDate=
export async function GET(req: NextRequest) {
  const user = await requirePermission(req, "weekly-items:view")
  if (isAuthFailure(user)) return user

  const { searchParams } = new URL(req.url)
  const projectId = searchParams.get("projectId")?.trim() || null
  const startDate = searchParams.get("startDate")
  const endDate = searchParams.get("endDate")

  const where: Prisma.WeeklyItemWhereInput = {}
  if (projectId) {
    const accessError = await requireProjectAccess(user, projectId)
    if (accessError) return accessError
    where.projectId = projectId
  } else {
    // 跨项目周报视图：仅返回当前用户有权访问的项目事项
    where.project = accessibleProjectWhere(user)
  }
  if (startDate || endDate) {
    const dueDateRange: Prisma.StringFilter = {}
    if (startDate) dueDateRange.gte = startDate
    if (endDate) dueDateRange.lte = endDate
    where.OR = [
      { dueDate: "" },
      { dueDate: dueDateRange },
    ]
  }

  const items = await prisma.weeklyItem.findMany({
    where,
    orderBy: [{ sortOrder: "asc" }, { dueDate: "asc" }, { createdAt: "asc" }],
    include: WEEKLY_ITEM_RELATION_INCLUDE,
  })

  // 只读查询：严禁在此处重编号或更新任何事项编号
  return ok(items.map(serializeWeeklyItem))
}

export async function POST(req: NextRequest) {
  const user = await requirePermission(req, "weekly-items:create")
  if (isAuthFailure(user)) return user

  const body = await req.json()
  if (!body.projectId) return err("项目 ID 不能为空")
  if (!body.title) return err("事项名称不能为空")
  if (!body.owner) return err("负责人不能为空")
  const progress = body.progress ?? 0
  if (!isValidItemProgress(progress)) return err("事项进度应为 0-100 的整数")
  const progressData = itemProgressFields(
    progress,
    typeof body.actualEndDate === "string" ? body.actualEndDate : "",
  )

  const accessError = await requireProjectAccess(user, body.projectId)
  if (accessError) return accessError
  const mutableError = await ensureMutableProject(body.projectId)
  if (mutableError) return mutableError

  const taskIds = relationIdsFromBody(body, "ganttTaskIds", "ganttTaskId") ?? []
  try {
    const item = await prisma.$transaction(async (tx) => {
      // 写事务首行加项目级咨询锁，保证事项自动编号在并发下不重复
      await acquireProjectWriteLock(tx, body.projectId, "weekly-item")
      const tasks = await findProjectTasks(tx, body.projectId, taskIds)
      const existingItems = await tx.weeklyItem.findMany({
        where: { projectId: body.projectId },
        select: { id: true, matterCode: true, sortOrder: true, createdAt: true },
      })
      const lastItem = await tx.weeklyItem.findFirst({
        where: { projectId: body.projectId },
        orderBy: [{ sortOrder: "desc" }, { createdAt: "desc" }],
        select: { sortOrder: true },
      })
      const created = await tx.weeklyItem.create({
        data: {
          projectId: body.projectId,
          matterCode: nextWeeklyMatterCode(existingItems),
          sortOrder: (lastItem?.sortOrder ?? 0) + 1,
          title: body.title,
          description: body.description || "",
          dueDate: typeof body.dueDate === "string" ? body.dueDate : "",
          owner: body.owner,
          priority: body.priority || "NORMAL",
          ...buildExtraData(body),
          ...progressData,
        },
      })
      await replaceWeeklyItemTaskLinks(tx, created.id, tasks)
      await tx.operationHistory.create({
        data: {
          projectId: body.projectId,
          entityType: "WEEKLY_ITEM",
          entityId: created.id,
          actionType: "CREATE",
          operator: user.displayName,
          detail: `新增项目事项「${created.title}」`,
        },
      })
      return tx.weeklyItem.findUniqueOrThrow({
        where: { id: created.id },
        include: WEEKLY_ITEM_RELATION_INCLUDE,
      })
    })
    return ok(serializeWeeklyItem(item), 201)
  } catch (error) {
    return err(error instanceof Error ? error.message : "新增项目事项失败")
  }
}
