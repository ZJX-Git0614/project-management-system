import type { Prisma } from "@prisma/client";

/**
 * 协同 SSE 事件流的纯函数工具：
 * - (createdAt, id) 复合游标，避免同一毫秒多条消息被 `createdAt > cursor` 漏推；
 * - 空闲自适应轮询间隔：有消息 2s，连续 5 次空轮询 4s，连续 15 次空轮询 8s；
 * - 可中断 sleep：客户端关闭标签页（abort）时立即解除等待并清理 timer。
 */

export const COLLABORATION_SSE_BASE_INTERVAL_MS = 2_000;
export const COLLABORATION_SSE_DEGRADED_INTERVAL_MS = 4_000;
export const COLLABORATION_SSE_MAX_INTERVAL_MS = 8_000;
export const COLLABORATION_SSE_EMPTY_POLLS_BEFORE_DEGRADE = 5;
export const COLLABORATION_SSE_EMPTY_POLLS_BEFORE_MAX = 15;
export const COLLABORATION_SSE_PAGE_SIZE = 100;
export const COLLABORATION_SSE_DEFAULT_LOOKBACK_MS = 60_000;

export interface CollaborationCursor {
  cursorTime: Date;
  cursorId: string;
}

export interface CollaborationMessageLike {
  id: string;
  createdAt: Date | string;
}

export interface CollaborationPollState {
  consecutiveEmptyPolls: number;
  intervalMs: number;
}

/**
 * 解析 `?since=<ISO>&lastId=<cuid>` 复合游标。
 * - `since` 合法时使用该时间，`lastId` 作为同一毫秒内的次级游标（缺省为空字符串）；
 * - `since` 缺失或非法时回退到最近 60 秒，并忽略 `lastId`，保持旧客户端行为。
 */
export const parseCollaborationCursor = (
  since: string | null | undefined,
  lastId: string | null | undefined,
  now: Date = new Date(),
): CollaborationCursor => {
  const rawSince = typeof since === "string" ? since.trim() : "";
  const parsedSince = rawSince ? new Date(rawSince) : null;
  if (!parsedSince || Number.isNaN(parsedSince.getTime())) {
    return {
      cursorTime: new Date(now.getTime() - COLLABORATION_SSE_DEFAULT_LOOKBACK_MS),
      cursorId: "",
    };
  }
  const normalizedLastId = typeof lastId === "string" ? lastId.trim().slice(0, 120) : "";
  return { cursorTime: parsedSince, cursorId: normalizedLastId };
};

/** 按说明书构造复合游标查询条件：`createdAt > cursorTime OR (createdAt = cursorTime AND id > cursorId)`。 */
export const buildCollaborationMessageWhere = (
  accountId: string,
  cursor: CollaborationCursor,
): Prisma.CollaborationMessageWhereInput => ({
  thread: { participants: { some: { accountId } } },
  OR: [
    { createdAt: { gt: cursor.cursorTime } },
    ...(cursor.cursorId
      ? [{ createdAt: cursor.cursorTime, id: { gt: cursor.cursorId } }]
      : []),
  ],
});

/**
 * 每推送一条消息后推进复合游标：`cursorTime = message.createdAt`、`cursorId = message.id`。
 * 消息按 (createdAt, id) 升序返回，同一毫秒内的多条消息会依次推进 id；
 * 若遇到时间早于当前游标的异常记录则忽略，避免游标回退。
 */
export const advanceCollaborationCursor = (
  cursor: CollaborationCursor,
  message: CollaborationMessageLike,
): CollaborationCursor => {
  const createdAt = message.createdAt instanceof Date
    ? message.createdAt
    : new Date(message.createdAt);
  if (Number.isNaN(createdAt.getTime())) return cursor;
  const delta = createdAt.getTime() - cursor.cursorTime.getTime();
  if (delta < 0) return cursor;
  return { cursorTime: createdAt, cursorId: message.id };
};

/** 连续空轮询次数 -> 下一轮轮询间隔（ms）。 */
export const nextCollaborationPollInterval = (consecutiveEmptyPolls: number): number => {
  if (consecutiveEmptyPolls >= COLLABORATION_SSE_EMPTY_POLLS_BEFORE_MAX) {
    return COLLABORATION_SSE_MAX_INTERVAL_MS;
  }
  if (consecutiveEmptyPolls >= COLLABORATION_SSE_EMPTY_POLLS_BEFORE_DEGRADE) {
    return COLLABORATION_SSE_DEGRADED_INTERVAL_MS;
  }
  return COLLABORATION_SSE_BASE_INTERVAL_MS;
};

/**
 * 根据本轮收到的消息数更新空闲轮询状态：
 * - 有消息：重置连续空轮询计数，间隔恢复 2000ms；
 * - 无消息：连续空轮询 +1，达到阈值后退避到 4000ms / 8000ms。
 */
export const advanceCollaborationPollState = (
  receivedCount: number,
  consecutiveEmptyPolls: number,
): CollaborationPollState => {
  const nextEmptyPolls = receivedCount > 0
    ? 0
    : Math.max(0, consecutiveEmptyPolls) + 1;
  return {
    consecutiveEmptyPolls: nextEmptyPolls,
    intervalMs: nextCollaborationPollInterval(nextEmptyPolls),
  };
};

/**
 * 可中断 sleep：监听 AbortSignal 的 abort 事件，触发时立即 resolve 并清理 timer 与监听器。
 * 若传入的 signal 已 abort，则立即 resolve，不创建任何 timer。
 */
export const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => settle();
    const onTimeout = () => settle();
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(onTimeout, ms);
  });
};
