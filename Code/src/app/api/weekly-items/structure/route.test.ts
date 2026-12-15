import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

type StateItem = Record<string, unknown> & {
  id: string;
  projectId: string;
  matterCode: string;
  sortOrder: number;
  createdAt: Date;
  ganttTaskLinks: Array<{ ganttTaskId: string }>;
};

const mocks = vi.hoisted(() => {
  const state = { items: [] as StateItem[], createdCount: 0 };
  const tx = {
    weeklyItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    weeklyItemGanttTask: { createMany: vi.fn() },
    operationHistory: { create: vi.fn() },
  };
  return {
    state,
    tx,
    requireUser: vi.fn(),
    userHasPermission: vi.fn(),
    requireProjectAccess: vi.fn(),
    acquireProjectWriteLock: vi.fn(),
    projectFindUnique: vi.fn(),
    transaction: vi.fn(),
  };
});

vi.mock("@/lib/server-auth", () => ({
  requireUser: mocks.requireUser,
  userHasPermission: mocks.userHasPermission,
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
    $transaction: mocks.transaction,
  },
}));

const makeStateItem = (id: string, matterCode: string, sortOrder: number, title = `事项${sortOrder}`): StateItem => ({
  id,
  projectId: "p1",
  matterCode,
  sortOrder,
  createdAt: new Date(`2026-07-0${sortOrder}T00:00:00.000Z`),
  updatedAt: new Date(`2026-07-0${sortOrder}T00:00:00.000Z`),
  title,
  ganttTaskId: null,
  taskName: "",
  description: "",
  dueDate: "2026-07-10",
  status: "PENDING",
  owner: "张三",
  priority: "NORMAL",
  plannedStartDate: "",
  actualStartDate: "",
  plannedEndDate: "",
  actualEndDate: "",
  progress: 0,
  health: "UNKNOWN",
  issueAndAction: "",
  dependency: "",
  risk: "",
  riskStatus: "NONE",
  remark: "",
  ganttTaskLinks: [],
});

const viewer = { userId: "u1", displayName: "成员", assignedRoleNames: ["普通成员"] };

const snapshot = () => [...mocks.state.items]
  .sort((a, b) => a.sortOrder - b.sortOrder)
  .map((item) => [item.id, item.matterCode, item.sortOrder]);

const installStatefulTx = () => {
  mocks.tx.weeklyItem.findMany.mockImplementation(async () => (
    [...mocks.state.items]
      .sort((a, b) => (
        a.sortOrder - b.sortOrder
        || a.createdAt.getTime() - b.createdAt.getTime()
        || a.id.localeCompare(b.id)
      ))
      .map((item) => ({ ...item, ganttTaskLinks: [...item.ganttTaskLinks] }))
  ));
  mocks.tx.weeklyItem.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    mocks.state.createdCount += 1;
    const created: StateItem = {
      ...makeStateItem(`new-${mocks.state.createdCount}`, "", Number(args.data.sortOrder ?? 0), String(args.data.title ?? "")),
      ...args.data,
      id: `new-${mocks.state.createdCount}`,
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      ganttTaskLinks: [],
    };
    mocks.state.items.push(created);
    return { ...created };
  });
  mocks.tx.weeklyItem.update.mockImplementation(async (args: { where: { id: string }; data: Partial<StateItem> }) => {
    const item = mocks.state.items.find((entry) => entry.id === args.where.id);
    if (!item) throw new Error("weekly item not found");
    Object.assign(item, args.data);
    return { ...item };
  });
  mocks.tx.weeklyItemGanttTask.createMany.mockResolvedValue({ count: 0 });
  mocks.tx.operationHistory.create.mockResolvedValue({});
  mocks.projectFindUnique.mockImplementation(async (args: { where: { id: string } }) => ({
    id: args.where.id,
    status: "IN_PROGRESS",
  }));
  mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
};

describe("POST /api/weekly-items/structure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.items = [
      makeStateItem("i1", "Matter001", 1),
      makeStateItem("i2", "Matter002", 2),
      makeStateItem("i3", "Matter003", 3),
    ];
    mocks.state.createdCount = 0;
    mocks.requireUser.mockResolvedValue(viewer);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.requireProjectAccess.mockResolvedValue(null);
    installStatefulTx();
  });

  it("locks the project and assigns sequential codes after inserting a row", async () => {
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        anchorItemId: "i1",
        operation: "INSERT",
        position: "AFTER",
        count: 1,
      }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ createdItemIds: ["new-1"], movedItemIds: [] });
    expect(mocks.requireUser).toHaveBeenCalledWith(request);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(viewer, "weekly-items:create");
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(viewer, "p1");
    expect(mocks.acquireProjectWriteLock).toHaveBeenCalledWith(mocks.tx, "p1", "weekly-item");
    expect(mocks.acquireProjectWriteLock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.weeklyItem.findMany.mock.invocationCallOrder[0],
    );
    expect(snapshot()).toEqual([
      ["i1", "Matter001", 1],
      ["new-1", "Matter002", 2],
      ["i2", "Matter003", 3],
      ["i3", "Matter004", 4],
    ]);
  });

  it("moves rows with weekly-items:edit and renumbers in the locked transaction", async () => {
    mocks.userHasPermission.mockImplementation(async (_user, permission) => permission === "weekly-items:edit");
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        anchorItemId: "i1",
        operation: "MOVE",
        position: "BEFORE",
        sourceItemIds: ["i3"],
      }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(viewer, "weekly-items:edit");
    expect(body.data).toEqual({ createdItemIds: [], movedItemIds: ["i3"] });
    expect(mocks.acquireProjectWriteLock).toHaveBeenCalledWith(mocks.tx, "p1", "weekly-item");
    expect(snapshot()).toEqual([
      ["i3", "Matter001", 1],
      ["i1", "Matter002", 2],
      ["i2", "Matter003", 3],
    ]);
  });

  it("returns 403 for a non-member before touching the transaction", async () => {
    mocks.requireProjectAccess.mockResolvedValue(forbidden());
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        anchorItemId: "i1",
        operation: "INSERT",
        position: "AFTER",
      }),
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

  it("returns 403 when the user lacks the structure permission for the operation", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        anchorItemId: "i1",
        operation: "MOVE",
        position: "BEFORE",
        sourceItemIds: ["i3"],
      }),
    });

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.userHasPermission).toHaveBeenCalledWith(viewer, "weekly-items:edit");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects structural changes on a completed project", async () => {
    mocks.projectFindUnique.mockImplementation(async (args: { where: { id: string } }) => ({
      id: args.where.id,
      status: "COMPLETED",
    }));
    const { POST } = await import("./route");
    const request = new NextRequest("http://localhost/api/weekly-items/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        anchorItemId: "i1",
        operation: "INSERT",
        position: "AFTER",
      }),
    });

    const response = await POST(request);

    expect(response.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
