import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

type StateItem = {
  id: string;
  projectId: string;
  matterCode: string;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  title: string;
  description: string;
  dueDate: string;
  owner: string;
  priority: string;
  actualEndDate: string;
  progress: number;
  status: string;
};

const mocks = vi.hoisted(() => {
  const state = { items: [] as StateItem[] };
  const tx = {
    weeklyItem: {
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    state,
    tx,
    requirePermission: vi.fn(),
    requireProjectAccess: vi.fn(),
    acquireProjectWriteLock: vi.fn(),
    weeklyItemFindUnique: vi.fn(),
    weeklyItemUpdate: vi.fn(),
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
    weeklyItem: {
      findUnique: mocks.weeklyItemFindUnique,
      update: mocks.weeklyItemUpdate,
    },
    $transaction: mocks.transaction,
  },
}));

const makeStateItem = (id: string, matterCode: string, sortOrder: number): StateItem => ({
  id,
  projectId: "p1",
  matterCode,
  sortOrder,
  createdAt: new Date(`2026-07-0${sortOrder}T00:00:00.000Z`),
  updatedAt: new Date(`2026-07-0${sortOrder}T00:00:00.000Z`),
  title: `事项${sortOrder}`,
  description: "",
  dueDate: "2026-07-10",
  owner: "张三",
  priority: "NORMAL",
  actualEndDate: "",
  progress: 0,
  status: "PENDING",
});

const toApiItem = (item: StateItem) => ({
  ...item,
  ganttTaskId: null,
  taskName: "",
  plannedStartDate: "",
  actualStartDate: "",
  plannedEndDate: "",
  health: "UNKNOWN",
  issueAndAction: "",
  dependency: "",
  risk: "",
  riskStatus: "NONE",
  remark: "",
  project: { id: "p1", name: "项目一", code: "P1", status: "IN_PROGRESS" },
  ganttTask: null,
  ganttTaskLinks: [],
  riskItems: [],
  riskLinks: [],
});

const viewer = { userId: "u1", displayName: "成员", assignedRoleNames: ["普通成员"] };

const installStatefulTx = () => {
  mocks.tx.weeklyItem.findMany.mockImplementation(async (args: { where?: { projectId?: string } }) => {
    const projectId = args?.where?.projectId;
    return mocks.state.items
      .filter((item) => !projectId || item.projectId === projectId)
      .sort((a, b) => (
        a.sortOrder - b.sortOrder
        || a.createdAt.getTime() - b.createdAt.getTime()
        || a.id.localeCompare(b.id)
      ))
      .map((item) => ({ ...item }));
  });
  mocks.tx.weeklyItem.update.mockImplementation(async (args: { where: { id: string }; data: Partial<StateItem> }) => {
    const item = mocks.state.items.find((entry) => entry.id === args.where.id);
    if (!item) throw new Error("weekly item not found");
    Object.assign(item, args.data);
    return { ...item };
  });
  mocks.tx.weeklyItem.delete.mockImplementation(async (args: { where: { id: string } }) => {
    const index = mocks.state.items.findIndex((entry) => entry.id === args.where.id);
    if (index < 0) throw new Error("weekly item not found");
    return mocks.state.items.splice(index, 1)[0];
  });
  mocks.tx.weeklyItem.findUniqueOrThrow.mockImplementation(async (args: { where: { id: string } }) => {
    const item = mocks.state.items.find((entry) => entry.id === args.where.id);
    if (!item) throw new Error("weekly item not found");
    return toApiItem(item);
  });
  mocks.tx.operationHistory.create.mockResolvedValue({});
  mocks.weeklyItemFindUnique.mockImplementation(async (args: { where: { id: string } }) => {
    const item = mocks.state.items.find((entry) => entry.id === args.where.id);
    return item ? { ...item } : null;
  });
  mocks.projectFindUnique.mockImplementation(async (args: { where: { id: string } }) => ({
    id: args.where.id,
    status: "IN_PROGRESS",
  }));
  mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
};

describe("DELETE /api/weekly-items/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.items = [
      makeStateItem("i1", "Matter001", 1),
      makeStateItem("i2", "Matter002", 2),
      makeStateItem("i3", "Matter003", 3),
    ];
    mocks.requirePermission.mockResolvedValue(viewer);
    mocks.requireProjectAccess.mockResolvedValue(null);
    installStatefulTx();
  });

  it("deletes the item and renumbers remaining items inside the locked transaction", async () => {
    const { DELETE } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i2", { method: "DELETE" });

    const response = await DELETE(request, { params: Promise.resolve({ id: "i2" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: { message: "已删除" } });
    expect(mocks.requirePermission).toHaveBeenCalledWith(request, "weekly-items:delete");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.acquireProjectWriteLock).toHaveBeenCalledWith(mocks.tx, "p1", "weekly-item");
    expect(mocks.acquireProjectWriteLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.delete.mock.invocationCallOrder[0],
    );
    // 仅 i3 的编号与排序发生变化；i1 保持 Matter001 / sortOrder 1 不被更新
    expect(mocks.tx.weeklyItem.update).toHaveBeenCalledTimes(1);
    expect(mocks.tx.weeklyItem.update).toHaveBeenCalledWith({
      where: { id: "i3" },
      data: { matterCode: "Matter002", sortOrder: 2 },
    });
    expect(mocks.state.items.map((item) => [item.id, item.matterCode, item.sortOrder])).toEqual([
      ["i1", "Matter001", 1],
      ["i3", "Matter002", 2],
    ]);
    expect(mocks.tx.operationHistory.create).toHaveBeenCalled();
    expect(mocks.weeklyItemUpdate).not.toHaveBeenCalled();
  });

  it("repairs duplicated or non-standard matter codes for the whole project at transaction end", async () => {
    mocks.state.items = [
      makeStateItem("i1", "Matter004", 1),
      makeStateItem("i2", "Matter001", 2),
      makeStateItem("i3", "Matter001", 3),
    ];
    const { DELETE } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i2", { method: "DELETE" });

    const response = await DELETE(request, { params: Promise.resolve({ id: "i2" }) });

    expect(response.status).toBe(200);
    expect(mocks.state.items.map((item) => [item.id, item.matterCode, item.sortOrder])).toEqual([
      ["i1", "Matter001", 1],
      ["i3", "Matter002", 2],
    ]);
  });

  it("returns 403 for a non-member and leaves data untouched", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());
    const { DELETE } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i2", { method: "DELETE" });

    const response = await DELETE(request, { params: Promise.resolve({ id: "i2" }) });

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.state.items).toHaveLength(3);
  });

  it("returns 404 for a missing item", async () => {
    const { DELETE } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/missing", { method: "DELETE" });

    const response = await DELETE(request, { params: Promise.resolve({ id: "missing" }) });

    expect(response.status).toBe(404);
    expect(mocks.requireProjectAccess).not.toHaveBeenCalled();
  });
});

describe("PUT /api/weekly-items/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.items = [makeStateItem("i1", "Matter001", 1)];
    mocks.requirePermission.mockResolvedValue(viewer);
    mocks.requireProjectAccess.mockResolvedValue(null);
    installStatefulTx();
  });

  it("checks project access from the stored record before updating", async () => {
    const { PUT } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "改名" }),
    });

    const response = await PUT(request, { params: Promise.resolve({ id: "i1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.title).toBe("改名");
    expect(mocks.requirePermission).toHaveBeenCalledWith(request, "weekly-items:edit");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.acquireProjectWriteLock).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-member updating another project's item", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());
    const { PUT } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "越权修改" }),
    });

    const response = await PUT(request, { params: Promise.resolve({ id: "i1" }) });

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.state.items[0].title).toBe("事项1");
  });

  it("returns 403 when the user lacks weekly-items:edit permission", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());
    const { PUT } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/i1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "无权限修改" }),
    });

    const response = await PUT(request, { params: Promise.resolve({ id: "i1" }) });

    expect(response.status).toBe(403);
    expect(mocks.weeklyItemFindUnique).not.toHaveBeenCalled();
  });
});
