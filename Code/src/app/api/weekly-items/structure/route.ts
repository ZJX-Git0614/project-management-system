import { NextRequest } from "next/server";

import { ensureMutableProject, err, forbidden, ok } from "@/lib/api-utils";
import { placeRowsAroundAnchor, normalizeStructureCount, type FlatRowPosition } from "@/lib/flat-row-structure";
import { prisma } from "@/lib/prisma";
import { requireProjectAccess } from "@/lib/project-access";
import { acquireProjectWriteLock } from "@/lib/pg-project-lock";
import { isAuthFailure, requireUser, userHasPermission } from "@/lib/server-auth";
import { renumberProjectWeeklyItemsInTx } from "@/lib/weekly-matter-codes";

type StructureOperation = "INSERT" | "COPY" | "MOVE";

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (isAuthFailure(user)) return user;

  const body = await req.json();
  const projectId = String(body.projectId ?? "").trim();
  const anchorItemId = String(body.anchorItemId ?? "").trim();
  const operation = body.operation as StructureOperation;
  const position = body.position as FlatRowPosition;
  if (!projectId || !anchorItemId) return err("项目和目标事项不能为空");

  const accessError = await requireProjectAccess(user, projectId);
  if (accessError) return accessError;

  if (!["INSERT", "COPY", "MOVE"].includes(operation)) return err("不支持的事项结构操作");
  if (position !== "BEFORE" && position !== "AFTER") return err("事项插入位置无效");
  const permission = operation === "MOVE" ? "weekly-items:edit" : "weekly-items:create";
  if (!(await userHasPermission(user, permission))) return forbidden();

  const mutableError = await ensureMutableProject(projectId);
  if (mutableError) return mutableError;

  const sourceItemIds = Array.isArray(body.sourceItemIds)
    ? [...new Set(body.sourceItemIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0))]
    : [];
  if (operation !== "INSERT" && sourceItemIds.length === 0) return err("请选择要复制或剪切的事项");

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 写事务首行加项目级咨询锁，串行化同一项目的事项结构变更与重编号
      await acquireProjectWriteLock(tx, projectId, "weekly-item");
      const currentItems = await tx.weeklyItem.findMany({
        where: { projectId },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: { ganttTaskLinks: { select: { ganttTaskId: true } } },
      });
      if (!currentItems.some((item) => item.id === anchorItemId)) throw new Error("目标事项不存在");

      const sourceItemIdSet = new Set(sourceItemIds);
      const sourceItems = currentItems.filter((item) => sourceItemIdSet.has(item.id));
      if (operation !== "INSERT" && sourceItems.length !== sourceItemIds.length) {
        throw new Error("复制或剪切的事项不存在或不属于当前项目");
      }

      const createdItems: typeof currentItems = [];
      if (operation === "INSERT") {
        const count = normalizeStructureCount(body.count);
        for (let index = 0; index < count; index += 1) {
          createdItems.push(await tx.weeklyItem.create({
            data: {
              projectId,
              matterCode: "",
              sortOrder: currentItems.length + index + 1,
              title: "新事项",
              owner: user.displayName,
              priority: "NORMAL",
            },
            include: { ganttTaskLinks: { select: { ganttTaskId: true } } },
          }));
        }
      } else if (operation === "COPY") {
        for (const source of sourceItems) {
          const created = await tx.weeklyItem.create({
            data: {
              projectId,
              matterCode: "",
              sortOrder: currentItems.length + createdItems.length + 1,
              title: source.title,
              ganttTaskId: source.ganttTaskId,
              taskName: source.taskName,
              description: source.description,
              dueDate: source.dueDate,
              status: source.status,
              owner: source.owner,
              priority: source.priority,
              plannedStartDate: source.plannedStartDate,
              actualStartDate: source.actualStartDate,
              plannedEndDate: source.plannedEndDate,
              actualEndDate: source.actualEndDate,
              progress: source.progress,
              health: source.health,
              issueAndAction: source.issueAndAction,
              dependency: source.dependency,
              risk: source.risk,
              riskStatus: source.riskStatus,
              remark: source.remark,
            },
            include: { ganttTaskLinks: { select: { ganttTaskId: true } } },
          });
          const sourceTaskIds = source.ganttTaskLinks.length > 0
            ? source.ganttTaskLinks.map((link) => link.ganttTaskId)
            : source.ganttTaskId ? [source.ganttTaskId] : [];
          if (sourceTaskIds.length > 0) {
            await tx.weeklyItemGanttTask.createMany({
              data: sourceTaskIds.map((ganttTaskId) => ({ weeklyItemId: created.id, ganttTaskId })),
              skipDuplicates: true,
            });
          }
          createdItems.push({
            ...created,
            ganttTaskLinks: sourceTaskIds.map((ganttTaskId) => ({ ganttTaskId })),
          });
        }
      }

      const rowsToPlace = operation === "MOVE" ? sourceItems : createdItems;
      const allItems = operation === "MOVE" ? currentItems : [...currentItems, ...createdItems];
      const orderedItems = placeRowsAroundAnchor(allItems, rowsToPlace, anchorItemId, position);
      for (let index = 0; index < orderedItems.length; index += 1) {
        const item = orderedItems[index];
        if (item.sortOrder === index + 1) continue;
        await tx.weeklyItem.update({
          where: { id: item.id },
          data: { sortOrder: index + 1 },
        });
      }

      const label = operation === "INSERT" ? "插入事项" : operation === "COPY" ? "复制粘贴事项" : "剪切移动事项";
      await tx.operationHistory.create({
        data: {
          projectId,
          entityType: "WEEKLY_ITEM",
          entityId: anchorItemId,
          actionType: "UPDATE",
          operator: user.displayName,
          detail: label,
        },
      });

      // 结构变更完成后在事务末尾对全项目事项统一重编号
      await renumberProjectWeeklyItemsInTx(tx, projectId);

      return {
        createdItemIds: createdItems.map((item) => item.id),
        movedItemIds: operation === "MOVE" ? sourceItems.map((item) => item.id) : [],
      };
    });

    return ok(result);
  } catch (error) {
    return err(error instanceof Error ? error.message : "事项结构操作失败");
  }
}
