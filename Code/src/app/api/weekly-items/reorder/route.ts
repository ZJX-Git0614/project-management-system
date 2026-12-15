import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { err, ensureMutableProject, ok } from "@/lib/api-utils"
import { requireProjectAccess } from "@/lib/project-access"
import { acquireProjectWriteLock } from "@/lib/pg-project-lock"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"
import { renumberProjectWeeklyItemsInTx } from "@/lib/weekly-matter-codes"

export async function POST(req: NextRequest) {
  const user = await requirePermission(req, "weekly-items:edit")
  if (isAuthFailure(user)) return user

  const body = await req.json()
  const itemIds: string[] = Array.isArray(body.itemIds)
    ? body.itemIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
    : []
  if (itemIds.length === 0) return err("事项排序不能为空")

  const uniqueIds = [...new Set(itemIds)]
  if (uniqueIds.length !== itemIds.length) return err("事项排序存在重复项")

  const items = await prisma.weeklyItem.findMany({
    where: { id: { in: itemIds } },
    select: { id: true, projectId: true },
  })
  if (items.length !== itemIds.length) return err("事项排序数据不完整")

  const projectIds = [...new Set(items.map((item) => item.projectId))].sort()
  for (const projectId of projectIds) {
    const accessError = await requireProjectAccess(user, projectId)
    if (accessError) return accessError
  }
  for (const projectId of projectIds) {
    const mutableError = await ensureMutableProject(projectId)
    if (mutableError) return mutableError
  }

  const projectIdByItemId = new Map(items.map((item) => [item.id, item.projectId]))
  const submittedIdsByProject = new Map<string, string[]>()
  itemIds.forEach((itemId) => {
    const projectId = projectIdByItemId.get(itemId)!
    const projectItemIds = submittedIdsByProject.get(projectId) ?? []
    projectItemIds.push(itemId)
    submittedIdsByProject.set(projectId, projectItemIds)
  })

  try {
    await prisma.$transaction(async (tx) => {
      // 按 projectId 升序依次加项目级咨询锁，避免多项目交叉重排时死锁
      for (const projectId of projectIds) {
        await acquireProjectWriteLock(tx, projectId, "weekly-item")
      }

      const allProjectItems = await tx.weeklyItem.findMany({
        where: { projectId: { in: projectIds } },
        select: { id: true, projectId: true, matterCode: true, sortOrder: true, createdAt: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      })
      const existingItemIds = new Set(allProjectItems.map((item) => item.id))
      if (itemIds.some((itemId) => !existingItemIds.has(itemId))) {
        throw new Error("事项排序数据不完整")
      }

      for (const projectId of projectIds) {
        const projectItems = allProjectItems.filter((item) => item.projectId === projectId)
        const submittedIds = submittedIdsByProject.get(projectId) ?? []
        const submittedIdSet = new Set(submittedIds)
        let submittedIndex = 0
        const reorderedItems = projectItems.map((item) => {
          if (!submittedIdSet.has(item.id)) return item
          const nextId = submittedIds[submittedIndex]
          submittedIndex += 1
          return projectItems.find((candidate) => candidate.id === nextId)!
        })

        for (let index = 0; index < reorderedItems.length; index += 1) {
          const item = reorderedItems[index]
          if (item.sortOrder === index + 1) continue
          await tx.weeklyItem.update({
            where: { id: item.id },
            data: { sortOrder: index + 1 },
          })
        }
      }

      await Promise.all(
        projectIds.map((projectId) => (
          tx.operationHistory.create({
            data: {
              projectId,
              entityType: "WEEKLY_ITEM",
              entityId: projectId,
              actionType: "UPDATE",
              operator: user.displayName,
              detail: "调整项目事项排序",
            },
          })
        )),
      )

      // 事务末尾按最新 sortOrder 对每个受影响项目全量重编号
      for (const projectId of projectIds) {
        await renumberProjectWeeklyItemsInTx(tx, projectId)
      }
    })
  } catch (error) {
    return err(error instanceof Error ? error.message : "调整事项排序失败")
  }

  return ok({ message: "事项排序已保存" })
}
