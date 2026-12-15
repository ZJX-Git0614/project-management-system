import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

type StateItem = {
  id: string;
  projectId: string;
  matterCode: string;
  sortOrder: number;
  createdAt: Date;
};

const mocks = vi.hoisted(() => {
  const state = { items: [] as StateItem[] };
  const tx = {
    weeklyItem: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    state,
    tx,
    requirePermission: vi.fn(),
    requireProjectAccess: vi.fn(),
    acquireProjectWriteLock: vi.fn(),
    weeklyItemFindMany: vi.fn(),
    projectFindUnique: vi.fn(),
    transaction: vi.fn(),
  };
});

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => Boolean(value && typeof value === "object" && "status" in value),
}));

vi.mock("@/lib/project-access", () => ({
  requireProjectAccess: mocks.requireProjectAccess,
}));

vi.mock("@/lib/pg-project-lock", () => ({
  acquireProjectWriteLock: mocks.acquireProjectWriteLock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    weeklyItem: { findMany: mocks.weeklyItemFindMany },
    $transaction: mocks.transaction,
  },
}));

const makeStateItem = (id: string, projectId: string, matterCode: string, sortOrder: number): StateItem => ({
  id,
  projectId,
  matterCode,
  sortOrder,
  createdAt: new Date(`2026-07-0${sortOrder}T00:00:00.000Z`),
});

const viewer = { userId: "u1", displayName: "成员", assignedRoleNames: ["普通成员"] };

const sortItems = (items: StateItem[]) => [...items].sort((a, b) => (
  a.sortOrder - b.sortOrder
  || a.createdAt.getTime() - b.createdAt.getTime()
  || a.id.localeCompare(b.id)
));

const snapshot = () => [...mocks.state.items]
  .sort((a, b) => a.projectId.localeCompare(b.projectId) || a.sortOrder - b.sortOrder)
  .map((item) => [item.id, item.matterCode, item.sortOrder]);

const installStatefulTx = () => {
  mocks.weeklyItemFindMany.mockImplementation(async (args: { where?: { id?: { in?: string[] } } }) => {
    const ids = args?.where?.id?.in ?? [];
    return mocks.state.items
      .filter((item) => ids.includes(item.id))
      .map((item) => ({ id: item.id, projectId: item.projectId }));
  });
  mocks.tx.weeklyItem.findMany.mockImplementation(async (args: { where?: { projectId?: string | { in?: string[] } } }) => {
    const filter = args?.where?.projectId;
    const projectIds = typeof filter === "string" ? [filter] : filter?.in ?? [];
    return sortItems(mocks.state.items.filter((item) => projectIds.includes(item.projectId)))
      .map((item) => ({ ...item }));
  });
  mocks.tx.weeklyItem.update.mockImplementation(async (args: { where: { id: string }; data: Partial<StateItem> }) => {
    const item = mocks.state.items.find((entry) => entry.id === args.where.id);
    if (!item) throw new Error("weekly item not found");
    Object.assign(item, args.data);
    return { ...item };
  });
  mocks.tx.operationHistory.create.mockResolvedValue({});
  mocks.projectFindUnique.mockImplementation(async (args: { where: { id: string } }) => ({
    id: args.where.id,
    status: "IN_PROGRESS",
  }));
  mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
};

describe("POST /api/weekly-items/reorder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(viewer);
    mocks.requireProjectAccess.mockResolvedValue(null);
    mocks.state.items = [
      makeStateItem("i1", "p1", "Matter001", 1),
      makeStateItem("i2", "p1", "Matter002", 2),
      makeStateItem("i3", "p1", "Matter003", 3),
    ];
    installStatefulTx();
  });

  it("acquires the project lock and renumbers the affected project inside the transaction", async () => {
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/reorder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["i3", "i1"] }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: { message: "事项排序已保存" } });
    expect(mocks.requirePermission).toHaveBeenCalledWith(request, "weekly-items:edit");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.acquireProjectWriteLock).toHaveBeenCalledWith(mocks.tx, "p1", "weekly-item");
    expect(mocks.acquireProjectWriteLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.findMany.mock.invocationCallOrder[0],
    );
    // 既有语义：提交项按提交顺序填充它们原来占据的位置，未提交项位置不变
    // 提交 [i3, i1]，i1 与 i3 占据原位置 0、2 → 最终顺序 [i3, i2, i1]
    expect(snapshot()).toEqual([
      ["i3", "Matter001", 1],
      ["i2", "Matter002", 2],
      ["i1", "Matter003", 3],
    ]);
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "p1", detail: "调整项目事项排序" }),
    }));
  });

  it("checks access and locks every involved project in a deterministic order", async () => {
    mocks.state.items = [
      makeStateItem("i1", "p1", "Matter001", 1),
      makeStateItem("i2", "p1", "Matter002", 2),
      makeStateItem("i3", "p1", "Matter003", 3),
      makeStateItem("j1", "p2", "Matter001", 1),
      makeStateItem("j2", "p2", "Matter002", 2),
      makeStateItem("j3", "p2", "Matter003", 3),
    ];
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/reorder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["i3", "i1", "j2", "j1"] }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p2");
    expect(mocks.acquireProjectWriteLock.mock.calls.map((call) => call[1])).toEqual(["p1", "p2"]);
    expect(snapshot()).toEqual([
      ["i3", "Matter001", 1],
      ["i2", "Matter002", 2],
      ["i1", "Matter003", 3],
      ["j2", "Matter001", 1],
      ["j1", "Matter002", 2],
      ["j3", "Matter003", 3],
    ]);
  });

  it("returns 403 when the user cannot access any involved project", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/reorder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["i3", "i1"] }),
    });

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(snapshot()).toEqual([
      ["i1", "Matter001", 1],
      ["i2", "Matter002", 2],
      ["i3", "Matter003", 3],
    ]);
  });

  it("returns 403 when the user lacks weekly-items:edit permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/reorder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["i3", "i1"] }),
    });

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.weeklyItemFindMany).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects reordering when an involved project is completed or voided", async () => {
    mocks.projectFindUnique.mockImplementation(async (args: { where: { id: string } }) => ({
      id: args.where.id,
      status: "COMPLETED",
    }));
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/reorder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["i3", "i1"] }),
    });

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
