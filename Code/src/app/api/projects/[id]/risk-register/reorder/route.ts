import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok, err, notFound } from "@/lib/api-utils"
import { acquireProjectWriteLock } from "@/lib/pg-project-lock"
import { requireProjectAccess } from "@/lib/project-access"
import { renumberRiskCodes } from "@/lib/risk-register-codes"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const user = await requirePermission(req, "risk-register:edit")
  if (isAuthFailure(user)) return user
  const accessError = await requireProjectAccess(user, id)
  if (accessError) return accessError

  const project = await prisma.project.findUnique({ where: { id } })
  if (!project) return notFound("项目")
  if (project.status === "COMPLETED" || project.status === "VOIDED") {
    return err("项目已作废或已完成，不允许调整风险排序")
  }

  const body = await req.json()
  const riskIds: string[] = Array.isArray(body.riskIds)
    ? body.riskIds.filter((riskId: unknown): riskId is string => typeof riskId === "string" && riskId.length > 0)
    : []
  if (riskIds.length === 0) return err("风险排序不能为空")

  const uniqueIds = [...new Set(riskIds)]
  if (uniqueIds.length !== riskIds.length) return err("风险排序存在重复项")

  const items = await prisma.riskRegisterItem.findMany({
    where: { projectId: id, id: { in: riskIds } },
    select: { id: true },
  })
  if (items.length !== riskIds.length) return err("风险排序数据不完整")

  try {
    await prisma.$transaction(async (tx) => {
      await acquireProjectWriteLock(tx, id, "risk-register")

      // 在锁内读取全项目风险：未出现在请求里的风险保持原相对顺序排在后面，
      // 并对全项目统一重编号，避免局部子集重编号造成同项目编码重复。
      const allItems = await tx.riskRegisterItem.findMany({
        where: { projectId: id },
        select: { id: true, riskCode: true, sortOrder: true, createdAt: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      })
      const itemById = new Map(allItems.map((item) => [item.id, item]))
      if (riskIds.some((riskId) => !itemById.has(riskId))) {
        throw new Error("风险排序数据不完整")
      }
      const submittedIdSet = new Set(riskIds)
      const orderedItems = [
        ...riskIds.map((riskId) => itemById.get(riskId)!),
        ...allItems.filter((item) => !submittedIdSet.has(item.id)),
      ]
      const renumbered = renumberRiskCodes(
        orderedItems.map((item, index) => ({ ...item, sortOrder: index + 1 })),
      )
      await Promise.all(renumbered.map((item) => tx.riskRegisterItem.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder, riskCode: item.riskCode },
      })))

      await tx.operationHistory.create({
        data: {
          projectId: id,
          entityType: "PROJECT",
          entityId: id,
          actionType: "UPDATE",
          operator: user.displayName,
          detail: "调整风险登记册排序",
        },
      })
    })
  } catch (error) {
    return err(error instanceof Error ? error.message : "调整风险排序失败")
  }

  return ok({ message: "风险排序已保存" })
}
