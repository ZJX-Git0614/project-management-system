import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    weeklyItem: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), update: vi.fn() },
    riskRegisterItem: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), update: vi.fn() },
    riskRegisterItemWeeklyItem: { findMany: vi.fn(), createMany: vi.fn() },
    weeklyItemGanttTask: { createMany: vi.fn() },
    projectGanttTask: { findMany: vi.fn(), updateMany: vi.fn() },
    projectBudgetCategory: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    projectBudgetItem: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    operationHistory: { create: vi.fn() },
  };
  const prisma = {
    project: { findUnique: vi.fn() },
    weeklyItem: { findMany: vi.fn() },
    weeklyItemGanttTask: { findMany: vi.fn() },
    riskRegisterItem: { findMany: vi.fn() },
    riskRegisterItemWeeklyItem: { findMany: vi.fn() },
    projectGanttTask: { findMany: vi.fn() },
    projectBudgetCategory: { findMany: vi.fn() },
    projectBudgetItem: { findMany: vi.fn() },
    projectModuleHistorySnapshot: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return { tx, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  captureProjectModuleHistorySnapshot,
  computeModuleFingerprintFromRecords,
  computeModuleStateFingerprint,
  ModuleSnapshotConflictError,
  MODULE_SNAPSHOT_CONFLICT_CODE,
  MODULE_SNAPSHOT_CONFLICT_MESSAGE,
  restoreProjectModuleHistorySnapshot,
} from "@/lib/project-module-history";

const at = (iso: string) => new Date(iso);

const weeklyRecord = (id: string, updatedAtIso: string) => ({
  id,
  createdAt: updatedAtIso,
  updatedAt: updatedAtIso,
  matterCode: "Matter001",
  sortOrder: 1,
  title: `事项-${id}`,
  owner: "张三",
});

const weeklySnapshotJson = (items: Array<Record<string, unknown>>) => JSON.stringify({
  version: 1,
  module: "WEEKLY_ITEMS",
  items,
  riskLinks: [],
  taskLinks: [],
  riskMatterLinks: [],
});

const restoreBaseParams = {
  projectId: "project-1",
  module: "WEEKLY_ITEMS" as const,
  snapshotId: "snapshot-1",
  operator: "张三",
  actionLabel: "撤销：新增事项",
};

describe("module state fingerprint", () => {
  it("is deterministic, order independent and a 16-char hex digest", () => {
    const records = [
      { id: "w-b", updatedAt: at("2026-01-01T00:00:02.000Z") },
      { id: "w-a", updatedAt: at("2026-01-01T00:00:01.000Z") },
    ];
    const fingerprint = computeModuleFingerprintFromRecords(records);
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(computeModuleFingerprintFromRecords([...records].reverse())).toBe(fingerprint);
    // Date 与 ISO 字符串归一化后结果一致，保证快照 payload 与实时库记录可比较
    expect(computeModuleFingerprintFromRecords([
      { id: "w-b", updatedAt: "2026-01-01T00:00:02.000Z" },
      { id: "w-a", updatedAt: "2026-01-01T00:00:01.000Z" },
    ])).toBe(fingerprint);
  });

  it("changes when records are added, removed or updated", () => {
    const base = [
      { id: "w-a", updatedAt: at("2026-01-01T00:00:01.000Z") },
      { id: "w-b", updatedAt: at("2026-01-01T00:00:02.000Z") },
    ];
    const baseFingerprint = computeModuleFingerprintFromRecords(base);

    expect(computeModuleFingerprintFromRecords([
      ...base,
      { id: "w-c", updatedAt: at("2026-01-01T00:00:03.000Z") },
    ])).not.toBe(baseFingerprint);
    expect(computeModuleFingerprintFromRecords(base.slice(0, 1))).not.toBe(baseFingerprint);
    expect(computeModuleFingerprintFromRecords([
      base[0],
      { id: "w-b", updatedAt: at("2026-01-01T00:00:09.000Z") },
    ])).not.toBe(baseFingerprint);
    expect(computeModuleFingerprintFromRecords([
      { id: "w-x", updatedAt: at("2026-01-01T00:00:01.000Z") },
      base[1],
    ])).not.toBe(baseFingerprint);
  });

  it("reads weekly module records through the transaction client", async () => {
    const records = [{ id: "w-1", updatedAt: at("2026-01-01T00:00:01.000Z") }];
    mocks.tx.weeklyItem.findMany.mockResolvedValue(records);

    const fingerprint = await computeModuleStateFingerprint(mocks.tx as never, "project-1", "WEEKLY_ITEMS");

    expect(fingerprint).toBe(computeModuleFingerprintFromRecords(records));
    expect(mocks.tx.weeklyItem.findMany).toHaveBeenCalledWith({
      where: { projectId: "project-1" },
      select: { id: true, updatedAt: true },
    });
  });

  it("covers both budget categories and budget items", async () => {
    const categories = [{ id: "c-1", updatedAt: at("2026-01-01T00:00:01.000Z") }];
    const items = [{ id: "i-1", updatedAt: at("2026-01-01T00:00:02.000Z") }];
    mocks.tx.projectBudgetCategory.findMany.mockResolvedValue(categories);
    mocks.tx.projectBudgetItem.findMany.mockResolvedValue(items);

    const fingerprint = await computeModuleStateFingerprint(mocks.tx as never, "project-1", "PROJECT_BUDGET");

    expect(fingerprint).toBe(computeModuleFingerprintFromRecords([...categories, ...items]));
  });
});

describe("captureProjectModuleHistorySnapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.project.findUnique.mockResolvedValue({ id: "project-1" });
    mocks.prisma.projectModuleHistorySnapshot.findMany.mockResolvedValue([]);
    mocks.prisma.projectModuleHistorySnapshot.create.mockResolvedValue({
      id: "snapshot-1",
      createdAt: at("2026-01-02T00:00:00.000Z"),
    });
  });

  it("returns stateFingerprint derived from the captured snapshot payload", async () => {
    const items = [weeklyRecord("w-1", "2026-01-01T00:00:01.000Z")];
    mocks.prisma.weeklyItem.findMany.mockResolvedValue(items);
    mocks.prisma.riskRegisterItem.findMany.mockResolvedValue([]);
    mocks.prisma.weeklyItemGanttTask.findMany.mockResolvedValue([]);
    mocks.prisma.riskRegisterItemWeeklyItem.findMany.mockResolvedValue([]);

    const result = await captureProjectModuleHistorySnapshot({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      sessionId: "session-1",
      label: "新增事项",
      operator: "张三",
    });

    expect(result).toEqual({
      snapshotId: "snapshot-1",
      createdAt: "2026-01-02T00:00:00.000Z",
      stateFingerprint: computeModuleFingerprintFromRecords(items),
    });
    const created = mocks.prisma.projectModuleHistorySnapshot.create.mock.calls[0][0];
    expect(JSON.parse(created.data.snapshotJson).items).toHaveLength(1);
  });

  it("returns a different fingerprint after the module data changes", async () => {
    mocks.prisma.weeklyItem.findMany.mockResolvedValueOnce([weeklyRecord("w-1", "2026-01-01T00:00:01.000Z")]);
    mocks.prisma.riskRegisterItem.findMany.mockResolvedValue([]);
    mocks.prisma.weeklyItemGanttTask.findMany.mockResolvedValue([]);
    mocks.prisma.riskRegisterItemWeeklyItem.findMany.mockResolvedValue([]);
    const first = await captureProjectModuleHistorySnapshot({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      sessionId: "session-1",
      label: "新增事项",
      operator: "张三",
    });

    mocks.prisma.weeklyItem.findMany.mockResolvedValueOnce([
      weeklyRecord("w-1", "2026-01-01T00:00:01.000Z"),
      weeklyRecord("w-2", "2026-01-01T00:00:05.000Z"),
    ]);
    const second = await captureProjectModuleHistorySnapshot({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      sessionId: "session-1",
      label: "再次新增事项",
      operator: "张三",
    });

    expect(first.stateFingerprint).not.toBe(second.stateFingerprint);
  });
});

describe("restoreProjectModuleHistorySnapshot optimistic lock", () => {
  const currentRecord = weeklyRecord("w-1", "2026-01-03T00:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.operationHistory.create.mockResolvedValue({ id: "history-1" });
    mocks.tx.weeklyItem.findMany.mockResolvedValue([currentRecord]);
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([]);
    mocks.tx.riskRegisterItemWeeklyItem.findMany.mockResolvedValue([]);
    mocks.tx.projectGanttTask.findMany.mockResolvedValue([]);
    mocks.tx.weeklyItem.deleteMany.mockResolvedValue({ count: 1 });
    mocks.tx.weeklyItem.createMany.mockResolvedValue({ count: 1 });
    mocks.prisma.projectModuleHistorySnapshot.findFirst.mockResolvedValue({
      id: "snapshot-1",
      snapshotJson: weeklySnapshotJson([weeklyRecord("w-1", currentRecord.updatedAt)]),
    });
  });

  it("returns SNAPSHOT_CONFLICT without deleting data when expectedFingerprint mismatches", async () => {
    const error = await restoreProjectModuleHistorySnapshot({
      ...restoreBaseParams,
      expectedFingerprint: "0000000000000000",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ModuleSnapshotConflictError);
    expect((error as ModuleSnapshotConflictError).message).toBe(MODULE_SNAPSHOT_CONFLICT_MESSAGE);
    expect((error as ModuleSnapshotConflictError).code).toBe(MODULE_SNAPSHOT_CONFLICT_CODE);
    expect((error as ModuleSnapshotConflictError).status).toBe(409);
    // 先获取与事项/风险写接口共用的项目级事务锁，再计算当前指纹
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("weekly-item:project-1");
    expect(mocks.tx.$executeRaw.mock.calls[1][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.weeklyItem.deleteMany).not.toHaveBeenCalled();
    expect(mocks.tx.weeklyItem.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.operationHistory.create).not.toHaveBeenCalled();
  });

  it("restores when expectedFingerprint matches the live state and returns the new fingerprint", async () => {
    const currentFingerprint = computeModuleFingerprintFromRecords([currentRecord]);

    const result = await restoreProjectModuleHistorySnapshot({
      ...restoreBaseParams,
      expectedFingerprint: currentFingerprint,
    });

    expect(result.restoredCount).toBe(1);
    expect(result.message).toBe("撤销：新增事项");
    expect(result.stateFingerprint).toBe(currentFingerprint);
    expect(mocks.tx.weeklyItem.deleteMany).toHaveBeenCalledWith({ where: { projectId: "project-1" } });
    expect(mocks.tx.weeklyItem.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledTimes(1);
  });

  it("allows forceOverwrite to restore despite a stale expectedFingerprint", async () => {
    const result = await restoreProjectModuleHistorySnapshot({
      ...restoreBaseParams,
      expectedFingerprint: "stale-fingerprint",
      forceOverwrite: true,
    });

    expect(result.restoredCount).toBe(1);
    expect(result.stateFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(mocks.tx.weeklyItem.deleteMany).toHaveBeenCalledWith({ where: { projectId: "project-1" } });
    expect(mocks.tx.weeklyItem.createMany).toHaveBeenCalledTimes(1);
  });

  it("keeps backward compatibility when old entries have no expectedFingerprint", async () => {
    const result = await restoreProjectModuleHistorySnapshot({ ...restoreBaseParams });

    expect(result.restoredCount).toBe(1);
    expect(mocks.tx.weeklyItem.deleteMany).toHaveBeenCalledWith({ where: { projectId: "project-1" } });
  });
});
