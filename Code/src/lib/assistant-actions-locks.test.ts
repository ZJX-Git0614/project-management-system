import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    weeklyItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    riskRegisterItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    operationHistory: { create: vi.fn(), createMany: vi.fn() },
  };
  const prisma = {
    projectMember: { findFirst: vi.fn() },
    assistantActionRun: {
      updateMany: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    weeklyItem: { findFirst: vi.fn(), findMany: vi.fn() },
    riskRegisterItem: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  };
  return { tx, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/server-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server-auth")>();
  return { ...actual, userHasPermission: vi.fn(async () => true) };
});
vi.mock("@/lib/project-associations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/project-associations")>();
  return {
    ...actual,
    findProjectMatters: vi.fn(async () => []),
    replaceRiskMatterLinks: vi.fn(async () => undefined),
  };
});

import { executeAssistantAction } from "@/lib/assistant-actions";

const user = {
  userId: "user-1",
  username: "zhangsan",
  displayName: "张三",
  assignedRoleNames: ["管理员"],
  assistantAccessMode: "CONFIRM",
} as never;

const makeAction = (toolId: string, args: Record<string, unknown>) => ({
  id: "action-1",
  userId: "user-1",
  projectId: "project-1",
  toolId,
  status: "PROPOSED",
  expiresAt: new Date(Date.now() + 60_000),
  argsJson: JSON.stringify(args),
}) as never;

const createdAt = new Date("2026-01-01T00:00:00.000Z");

describe("executeAssistantAction project write locks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.prisma.assistantActionRun.updateMany.mockResolvedValue({ count: 1 });
    mocks.prisma.assistantActionRun.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "action-1",
      ...data,
    }));
    mocks.prisma.projectMember.findFirst.mockResolvedValue({ id: "member-1" });
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.tx.operationHistory.create.mockResolvedValue({ id: "history-1" });
    mocks.tx.operationHistory.createMany.mockResolvedValue({ count: 1 });
  });

  it("locks weekly-item namespace before re-computing Matter code for weekly.item.create", async () => {
    mocks.tx.weeklyItem.findMany.mockResolvedValue([
      { id: "w-1", matterCode: "Matter001", sortOrder: 1, createdAt },
    ]);
    mocks.tx.weeklyItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "w-2",
      ...data,
    }));

    await executeAssistantAction(
      makeAction("weekly.item.create", { title: "新增验收事项", owner: "张三" }),
      user,
    );

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("weekly-item:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.weeklyItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        matterCode: "Matter002",
        sortOrder: 2,
        title: "新增验收事项",
      }),
    });
  });

  it("locks weekly-item namespace for weekly.item.delete before deleting and renumbering", async () => {
    mocks.prisma.weeklyItem.findFirst.mockResolvedValue({
      id: "w-2",
      title: "待删除事项",
      projectId: "project-1",
    });
    mocks.tx.riskRegisterItem.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.weeklyItem.delete.mockResolvedValue({ id: "w-2" });
    mocks.tx.weeklyItem.findMany.mockResolvedValue([
      { id: "w-1", matterCode: "Matter001", sortOrder: 1, createdAt },
    ]);
    mocks.tx.weeklyItem.update.mockResolvedValue({ id: "w-1" });

    await executeAssistantAction(makeAction("weekly.item.delete", { weeklyItemId: "w-2" }), user);

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("weekly-item:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.delete.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.weeklyItem.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: { sortOrder: 1, matterCode: "Matter001" },
    });
  });

  it("locks risk-register namespace before re-computing Risk code for risk.create", async () => {
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "r-1", riskCode: "Risk001", sortOrder: 1, createdAt },
    ]);
    mocks.tx.riskRegisterItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "r-2",
      ...data,
    }));

    await executeAssistantAction(makeAction("risk.create", { riskName: "供应商交付延期" }), user);

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        riskCode: "Risk002",
        sortOrder: 2,
        riskName: "供应商交付延期",
      }),
    });
  });

  it("locks risk-register namespace before batch creating risks", async () => {
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([]);
    mocks.tx.riskRegisterItem.createMany.mockResolvedValue({ count: 2 });

    await executeAssistantAction(makeAction("risk.create.batch", {
      risks: [{ riskName: "风险A" }, { riskName: "风险B" }],
    }), user);

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.findMany.mock.invocationCallOrder[0],
    );
    const createdData = mocks.tx.riskRegisterItem.createMany.mock.calls[0][0].data as Array<Record<string, unknown>>;
    expect(createdData).toHaveLength(2);
    expect(createdData.map((row) => row.riskCode)).toEqual(["Risk001", "Risk002"]);
    expect(createdData.map((row) => row.sortOrder)).toEqual([1, 2]);
  });

  it("locks risk-register namespace for risk.create.from-analysis", async () => {
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "r-1", riskCode: "Risk001", sortOrder: 1, createdAt },
    ]);
    mocks.tx.riskRegisterItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "r-2",
      ...data,
    }));

    await executeAssistantAction(makeAction("risk.create.from-analysis", {
      analysisRunId: "run-1",
      issue: { severity: "ERROR", message: "资源冲突", taskIds: [] },
    }), user);

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.findMany.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        riskCode: "Risk002",
        riskName: "资源冲突",
      }),
    });
  });

  it("locks risk-register namespace for risk.delete before deleting and renumbering", async () => {
    mocks.prisma.riskRegisterItem.findFirst.mockResolvedValue({
      id: "r-2",
      riskName: "待删除风险",
      projectId: "project-1",
    });
    mocks.tx.riskRegisterItem.delete.mockResolvedValue({ id: "r-2" });
    mocks.tx.riskRegisterItem.findMany.mockResolvedValue([
      { id: "r-1", riskCode: "Risk001", sortOrder: 1, createdAt },
    ]);
    mocks.tx.riskRegisterItem.update.mockResolvedValue({ id: "r-1" });

    await executeAssistantAction(makeAction("risk.delete", { riskId: "r-2" }), user);

    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.tx.$executeRaw.mock.calls[0][1]).toBe("risk-register:project-1");
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.riskRegisterItem.delete.mock.invocationCallOrder[0],
    );
    expect(mocks.tx.riskRegisterItem.update).toHaveBeenCalledWith({
      where: { id: "r-1" },
      data: { sortOrder: 1, riskCode: "Risk001" },
    });
  });
});
