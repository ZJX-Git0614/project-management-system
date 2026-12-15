import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settingsFindUnique: vi.fn(),
  chatFindMany: vi.fn(),
  chatDeleteMany: vi.fn(),
  actionFindMany: vi.fn(),
  actionDeleteMany: vi.fn(),
  planFindMany: vi.fn(),
  planDeleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    assistantSettings: { findUnique: mocks.settingsFindUnique },
    assistantChatMessage: { findMany: mocks.chatFindMany, deleteMany: mocks.chatDeleteMany },
    assistantActionRun: { findMany: mocks.actionFindMany, deleteMany: mocks.actionDeleteMany },
    assistantPlanRun: { findMany: mocks.planFindMany, deleteMany: mocks.planDeleteMany },
  },
}));

import {
  ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS,
  ASSISTANT_CLEANUP_INITIAL_DELAY_MS,
  ASSISTANT_CLEANUP_INTERVAL_MS,
  runAssistantCleanup,
  startAssistantCleanupScheduler,
} from "@/lib/assistant-cleanup-scheduler";

const globalScheduler = globalThis as typeof globalThis & {
  ceastarAssistantCleanupSchedulerStarted?: boolean;
};

describe("assistant cleanup scheduler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settingsFindUnique.mockResolvedValue({ historyRetentionDays: 90 });
    mocks.chatFindMany.mockResolvedValue([]);
    mocks.chatDeleteMany.mockResolvedValue({ count: 0 });
    mocks.actionFindMany.mockResolvedValue([]);
    mocks.actionDeleteMany.mockResolvedValue({ count: 0 });
    mocks.planFindMany.mockResolvedValue([]);
    mocks.planDeleteMany.mockResolvedValue({ count: 0 });
  });

  afterEach(() => {
    delete globalScheduler.ceastarAssistantCleanupSchedulerStarted;
    vi.restoreAllMocks();
  });

  it("deletes expired messages, action runs and plan runs in bounded batches", async () => {
    const now = new Date("2026-12-15T00:00:00.000Z");
    mocks.chatFindMany
      .mockResolvedValueOnce([{ id: "chat-1" }, { id: "chat-2" }])
      .mockResolvedValueOnce([]);
    mocks.chatDeleteMany.mockResolvedValue({ count: 2 });
    mocks.actionFindMany.mockResolvedValueOnce([{ id: "action-1" }]);
    mocks.actionDeleteMany.mockResolvedValue({ count: 1 });
    mocks.planFindMany.mockResolvedValueOnce([{ id: "plan-1" }]);
    mocks.planDeleteMany.mockResolvedValue({ count: 1 });

    const result = await runAssistantCleanup(now, { batchSize: 2 });

    const expectedCutoff = new Date(now.getTime() - 90 * 86_400_000);
    expect(mocks.settingsFindUnique).toHaveBeenCalledWith({
      where: { id: "default" },
      select: { historyRetentionDays: true },
    });
    expect(mocks.chatFindMany).toHaveBeenNthCalledWith(1, {
      where: { createdAt: { lt: expectedCutoff } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: 2,
    });
    expect(mocks.chatFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.chatDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["chat-1", "chat-2"] } } });
    expect(mocks.actionDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["action-1"] } } });
    expect(mocks.planDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["plan-1"] } } });
    expect(mocks.chatDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.actionDeleteMany.mock.invocationCallOrder[0],
    );
    expect(mocks.actionDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.planDeleteMany.mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({
      now: now.toISOString(),
      cutoff: expectedCutoff.toISOString(),
      retentionDays: 90,
      batchSize: 2,
      deleted: { assistantChatMessage: 2, assistantActionRun: 1, assistantPlanRun: 1 },
      batches: { assistantChatMessage: 1, assistantActionRun: 1, assistantPlanRun: 1 },
    });
  });

  it("honors configured retention days and stops after the per-model batch cap", async () => {
    const now = new Date("2026-12-15T00:00:00.000Z");
    mocks.settingsFindUnique.mockResolvedValue({ historyRetentionDays: 30 });
    mocks.chatFindMany.mockResolvedValue([{ id: "chat-1" }, { id: "chat-2" }]);
    mocks.chatDeleteMany.mockResolvedValue({ count: 2 });

    const result = await runAssistantCleanup(now, { batchSize: 2, maxBatchesPerModel: 2 });

    expect(result.retentionDays).toBe(30);
    expect(result.cutoff).toBe(new Date(now.getTime() - 30 * 86_400_000).toISOString());
    expect(mocks.chatFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.chatDeleteMany).toHaveBeenCalledTimes(2);
    expect(result.deleted.assistantChatMessage).toBe(4);
    expect(result.batches.assistantChatMessage).toBe(2);
    // 即使达到批次数上限也不会继续扫描其他批次。
    expect(mocks.chatFindMany.mock.calls[0][0].where.createdAt.lt).toEqual(
      new Date(now.getTime() - 30 * 86_400_000),
    );
  });

  it("falls back to the default retention window when settings cannot be read", async () => {
    const now = new Date("2026-12-15T00:00:00.000Z");
    mocks.settingsFindUnique.mockRejectedValue(new Error("database not ready"));

    const result = await runAssistantCleanup(now);

    expect(result.retentionDays).toBe(ASSISTANT_CLEANUP_DEFAULT_RETENTION_DAYS);
    expect(result.cutoff).toBe(new Date(now.getTime() - 90 * 86_400_000).toISOString());
    expect(result.deleted).toEqual({ assistantChatMessage: 0, assistantActionRun: 0, assistantPlanRun: 0 });
  });

  it("starts once per process, runs every 6 hours, and unrefs its timers", () => {
    const timer = { unref: vi.fn() };
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockReturnValue(timer as unknown as ReturnType<typeof setTimeout>);
    const intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(timer as unknown as ReturnType<typeof setInterval>);

    startAssistantCleanupScheduler();
    startAssistantCleanupScheduler();

    expect(globalScheduler.ceastarAssistantCleanupSchedulerStarted).toBe(true);
    expect(ASSISTANT_CLEANUP_INTERVAL_MS).toBe(6 * 60 * 60 * 1000);
    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), ASSISTANT_CLEANUP_INITIAL_DELAY_MS);
    expect(intervalSpy).toHaveBeenCalledTimes(1);
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), ASSISTANT_CLEANUP_INTERVAL_MS);
    expect(timer.unref).toHaveBeenCalledTimes(2);
  });
});
