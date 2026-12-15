import { prisma } from "@/lib/prisma";

/**
 * P2.1：智能助手过期数据后台清理。
 *
 * 旧实现把全表 `deleteMany`（无 userId 过滤）放在 `GET /api/assistant/chat` 里，
 * 每次打开/切换助手面板都会触发长事务与锁争用。现在改为由主 Worker 每 6 小时
 * 执行一次分批清理：
 * - 清理对象：过期的 AssistantChatMessage、AssistantActionRun、AssistantPlanRun；
 * - 保留天数沿用 AssistantSettings.historyRetentionDays（默认 90 天）；
 * - 每批只取有限 id 再按 id 删除，避免一次性长事务/锁争用；
 * - 先清 ActionRun 再清 PlanRun，避免计划步骤与动作之间的外键约束冲突。
 *
 * 调度器仿 `approval-scheduler.ts`：使用 globalThis 标记防止重复启动，
 * 计时器调用 `unref()`，不阻止进程退出。
 */

export const ASSISTANT_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const ASSISTANT_CLEANUP_INITIAL_DELAY_MS = 60_000;
export const ASSISTANT_CLEANUP_BATCH_SIZE = 500;
export const ASSISTANT_CLEANUP_MAX_BATCHES_PER_MODEL = 20;
export const ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS = 90;

const globalScheduler = globalThis as typeof globalThis & {
  ceastarAssistantCleanupSchedulerStarted?: boolean;
};

type CleanupModel = {
  findMany: (args: {
    where: { createdAt: { lt: Date } };
    select: { id: true };
    orderBy: { createdAt: "asc" };
    take: number;
  }) => Promise<Array<{ id: string }>>;
  deleteMany: (args: { where: { id: { in: string[] } } }) => Promise<{ count: number }>;
};

export type AssistantCleanupOptions = {
  /** 历史保留天数；省略时读取 AssistantSettings.historyRetentionDays（默认 90 天）。 */
  retentionDays?: number;
  /** 单批删除条数上限，默认 500。 */
  batchSize?: number;
  /** 单次运行中单个模型最多清理的批次数，默认 20，防止一次运行占用过久。 */
  maxBatchesPerModel?: number;
};

export type AssistantCleanupModelResult = {
  deleted: number;
  batches: number;
};

export type AssistantCleanupResult = {
  now: string;
  cutoff: string;
  retentionDays: number;
  batchSize: number;
  deleted: {
    assistantChatMessage: number;
    assistantActionRun: number;
    assistantPlanRun: number;
  };
  batches: {
    assistantChatMessage: number;
    assistantActionRun: number;
    assistantPlanRun: number;
  };
};

const clamps = (value: number | undefined, fallback: number, minimum: number, maximum: number) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
};

const resolveRetentionDays = async (override?: number) => {
  if (typeof override === "number" && Number.isFinite(override)) {
    return clamps(override, ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS, 1, 3650);
  }
  try {
    const settings = await prisma.assistantSettings.findUnique({
      where: { id: "default" },
      select: { historyRetentionDays: true },
    });
    return clamps(settings?.historyRetentionDays, ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS, 1, 3650);
  } catch {
    // 数据库尚未完成初始化时，回退默认保留策略，等下一次定时清理重试。
    return ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS;
  }
};

const deleteExpiredInBatches = async (
  model: CleanupModel,
  cutoff: Date,
  batchSize: number,
  maxBatches: number,
): Promise<AssistantCleanupModelResult> => {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const expired = await model.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: batchSize,
    });
    if (expired.length === 0) break;
    const result = await model.deleteMany({ where: { id: { in: expired.map((item) => item.id) } } });
    deleted += result.count;
    batches += 1;
    if (expired.length < batchSize) break;
  }
  return { deleted, batches };
};

/**
 * 执行一次过期数据清理。`now` 可注入以便测试；`options` 可覆盖保留天数/批量参数。
 * 返回各模型的删除条数与批次数，便于可观测性与测试断言。
 */
export const runAssistantCleanup = async (
  now = new Date(),
  options: AssistantCleanupOptions = {},
): Promise<AssistantCleanupResult> => {
  const retentionDays = await resolveRetentionDays(options.retentionDays);
  const batchSize = clamps(options.batchSize, ASSISTANT_CLEANUP_BATCH_SIZE, 1, 5000);
  const maxBatches = clamps(
    options.maxBatchesPerModel,
    ASSISTANT_CLEANUP_MAX_BATCHES_PER_MODEL,
    1,
    1000,
  );
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);

  // 顺序与旧 GET 清理保持一致：消息 -> 动作 -> 计划；Association 关系为 SetNull / Cascade，
  // 先删动作可避免计划步骤仍被动作引用时的约束问题。
  const chatMessages = await deleteExpiredInBatches(
    prisma.assistantChatMessage as unknown as CleanupModel,
    cutoff,
    batchSize,
    maxBatches,
  );
  const actionRuns = await deleteExpiredInBatches(
    prisma.assistantActionRun as unknown as CleanupModel,
    cutoff,
    batchSize,
    maxBatches,
  );
  const planRuns = await deleteExpiredInBatches(
    prisma.assistantPlanRun as unknown as CleanupModel,
    cutoff,
    batchSize,
    maxBatches,
  );

  return {
    now: now.toISOString(),
    cutoff: cutoff.toISOString(),
    retentionDays,
    batchSize,
    deleted: {
      assistantChatMessage: chatMessages.deleted,
      assistantActionRun: actionRuns.deleted,
      assistantPlanRun: planRuns.deleted,
    },
    batches: {
      assistantChatMessage: chatMessages.batches,
      assistantActionRun: actionRuns.batches,
      assistantPlanRun: planRuns.batches,
    },
  };
};

const checkAndRun = async () => {
  try {
    await runAssistantCleanup();
  } catch (error) {
    console.error("[assistant-cleanup] scheduled cleanup failed", error);
  }
};

const unrefTimer = (timer: unknown) => {
  const candidate = timer as { unref?: () => void } | null;
  if (candidate && typeof candidate.unref === "function") candidate.unref();
};

export const startAssistantCleanupScheduler = () => {
  if (globalScheduler.ceastarAssistantCleanupSchedulerStarted) return;
  globalScheduler.ceastarAssistantCleanupSchedulerStarted = true;
  const initialTimer = setTimeout(() => void checkAndRun(), ASSISTANT_CLEANUP_INITIAL_DELAY_MS);
  const interval = setInterval(() => void checkAndRun(), ASSISTANT_CLEANUP_INTERVAL_MS);
  unrefTimer(initialTimer);
  unrefTimer(interval);
};
