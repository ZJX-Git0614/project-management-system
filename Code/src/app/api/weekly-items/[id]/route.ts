import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok, err, ensureMutableProject, notFound } from "@/lib/api-utils"
import { isValidItemProgress, itemProgressFields } from "@/lib/item-progress"
import {
  findProjectTasks,
  relationIdsFromBody,
  replaceWeeklyItemTaskLinks,
  serializeWeeklyItem,
  WEEKLY_ITEM_RELATION_INCLUDE,
} from "@/lib/project-associations"
import { requireProjectAccess } from "@/lib/project-access"
import { acquireProjectWriteLock } from "@/lib/pg-project-lock"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"
import { renumberProjectWeeklyItemsInTx } from "@/lib/weekly-matter-codes"

const PUTTABLE_FIELDS: readonly string[] = [
  "title", "description", "dueDate", "owner", "priority",
  "plannedStartDate", "actualStartDate", "plannedEndDate", "actualEndDate",
  "progress", "health", "issueAndAction", "dependency", "remark",
]

// PUT /api/weekly-items/[id]
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const user = await requirePermission(req, "weekly-items:edit")
  if (isAuthFailure(user)) return user

  const existing = await prisma.weeklyItem.findUnique({ where: { id } })
  if (!existing) return notFound("项目事项")

  const accessError = await requireProjectAccess(user, existing.projectId)
  if (accessError) return accessError
  const mutableError = await ensureMutableProject(existing.projectId)
  if (mutableError) return mutableError

  const body = await req.json()
  const progress = body.progress === undefined ? existing.progress : body.progress
  if (!isValidItemProgress(progress)) return err("事项进度应为 0-100 的整数")
  const progressData = itemProgressFields(
    progress,
    body.actualEndDate === undefined
      ? existing.actualEndDate
      : typeof body.actualEndDate === "string" ? body.actualEndDate : "",
    undefined,
    existing.progress,
  )
  const updateData: Record<string, unknown> = {}
  for (const k of PUTTABLE_FIELDS) {
    if (body[k] !== undefined) updateData[k] = body[k]
  }
  Object.assign(updateData, progressData)

  const taskIds = relationIdsFromBody(body, "ganttTaskIds", "ganttTaskId")
  try {
    const item = await prisma.$transaction(async (tx) => {
      const tasks = taskIds === undefined ? undefined : await findProjectTasks(tx, existing.projectId, taskIds)
      await tx.weeklyItem.update({ where: { id }, data: updateData })
      if (tasks) await replaceWeeklyItemTaskLinks(tx, id, tasks)
      const updated = await tx.weeklyItem.findUniqueOrThrow({
        where: { id },
        include: WEEKLY_ITEM_RELATION_INCLUDE,
      })
      await tx.operationHistory.create({
        data: {
          projectId: updated.projectId,
          entityType: "WEEKLY_ITEM",
          entityId: updated.id,
          actionType: progressData.status !== existing.status ? "STATUS_CHANGED" : "UPDATE",
          operator: user.displayName,
          detail: progressData.status !== existing.status
            ? `项目事项「${updated.title}」状态随进度变更为 ${progressData.status}`
            : `更新项目事项「${updated.title}」`,
        },
      })
      return updated
    })
    return ok(serializeWeeklyItem(item))
  } catch (error) {
    return err(error instanceof Error ? error.message : "更新项目事项失败")
  }
}

// DELETE /api/weekly-items/[id]
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const user = await requirePermission(req, "weekly-items:delete")
  if (isAuthFailure(user)) return user

  const existing = await prisma.weeklyItem.findUnique({ where: { id } })
  if (!existing) return notFound("项目事项")

  const accessError = await requireProjectAccess(user, existing.projectId)
  if (accessError) return accessError
  const mutableError = await ensureMutableProject(existing.projectId)
  if (mutableError) return mutableError

  await prisma.$transaction(async (tx) => {
    await acquireProjectWriteLock(tx, existing.projectId, "weekly-item")
    await tx.weeklyItem.delete({ where: { id } })
    await tx.operationHistory.create({
      data: {
        projectId: existing.projectId,
        entityType: "WEEKLY_ITEM",
        entityId: id,
        actionType: "DELETE",
        operator: user.displayName,
        detail: `删除项目事项「${existing.title}」`,
      },
    })
    // 删除后对全项目剩余事项统一重编号（写事务末尾，仅更新变化的记录）
    await renumberProjectWeeklyItemsInTx(tx, existing.projectId)
  })

  return ok({ message: "已删除" })
}
