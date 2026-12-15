import { NextRequest } from "next/server";

import { ensureMutableProject, err, notFound, ok } from "@/lib/api-utils";
import { requireProjectAccess } from "@/lib/project-access";
import { isAuthFailure, requirePermission } from "@/lib/server-auth";
import { prisma } from "@/lib/prisma";
import {
  normalizeExecutionStatus,
  normalizeExecutionType,
  normalizeTaskIds,
  projectExecutionInclude,
  serializeProjectExecution,
} from "@/lib/project-execution";

type RouteContext = { params: Promise<{ id: string }> };

const validateTaskIds = async (projectId: string, taskIds: string[]) => {
  if (!taskIds.length) return [];
  const tasks = await prisma.projectGanttTask.findMany({
    where: { projectId, id: { in: taskIds } },
    select: { id: true },
  });
  if (tasks.length !== taskIds.length) return null;
  return taskIds;
};

export async function GET(req: NextRequest, { params }: RouteContext) {
  const user = await requirePermission(req, "project-gantt:view");
  if (isAuthFailure(user)) return user;

  const { id: projectId } = await params;
  const accessError = await requireProjectAccess(user, projectId);
  if (accessError) return accessError;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return notFound("项目");

  const executions = await prisma.projectExecution.findMany({
    where: { projectId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: projectExecutionInclude,
  });
  return ok(executions.map(serializeProjectExecution));
}

export async function POST(req: NextRequest, { params }: RouteContext) {
  const user = await requirePermission(req, "project-gantt:create");
  if (isAuthFailure(user)) return user;

  const { id: projectId } = await params;
  const accessError = await requireProjectAccess(user, projectId);
  if (accessError) return accessError;
  const readOnly = await ensureMutableProject(projectId);
  if (readOnly) return readOnly;

  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return notFound("项目");

  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return err("阶段名称不能为空");
  if (name.length > 200) return err("阶段名称不能超过 200 个字符");

  const ownerMemberId = typeof body.ownerMemberId === "string" && body.ownerMemberId.trim()
    ? body.ownerMemberId
    : null;
  if (ownerMemberId) {
    const owner = await prisma.projectMember.findFirst({ where: { id: ownerMemberId, projectId }, select: { id: true } });
    if (!owner) return err("负责人不属于当前项目");
  }

  const taskIds = normalizeTaskIds(body.taskIds);
  if (await validateTaskIds(projectId, taskIds) === null) return err("关联任务必须属于当前项目");

  const latest = await prisma.projectExecution.findFirst({
    where: { projectId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });

  const execution = await prisma.$transaction(async (tx) => {
    const created = await tx.projectExecution.create({
      data: {
        projectId,
        name,
        type: normalizeExecutionType(body.type),
        ownerMemberId,
        status: normalizeExecutionStatus(body.status),
        description: typeof body.description === "string" ? body.description.trim() : "",
        sortOrder: (latest?.sortOrder ?? -1) + 1,
        taskLinks: taskIds.length
          ? { createMany: { data: taskIds.map((ganttTaskId) => ({ ganttTaskId })) } }
          : undefined,
      },
      include: projectExecutionInclude,
    });
    await tx.operationHistory.create({
      data: {
        projectId,
        entityType: "PROJECT_EXECUTION",
        entityId: created.id,
        actionType: "CREATE",
        operator: user.displayName,
        detail: `创建执行阶段：${created.name}`,
      },
    });
    return created;
  });

  return ok(serializeProjectExecution(execution), 201);
}
