import type { Prisma } from "@prisma/client";

export type ProjectLockNamespace = "weekly-item" | "risk-register" | "project-budget" | "module-history" | "gantt";

/**
 * 获取项目级事务咨询锁（PostgreSQL pg_advisory_xact_lock）。
 * 事务提交或回滚后自动释放，同一命名空间 + 项目 ID 的写事务串行执行，
 * 用于消除自动编号、快照恢复等先查后写的并发竞态。
 */
export async function acquireProjectWriteLock(
  tx: Prisma.TransactionClient,
  projectId: string,
  namespace: ProjectLockNamespace = "module-history",
): Promise<void> {
  const lockKey = `${namespace}:${projectId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
}
