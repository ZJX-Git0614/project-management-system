import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => {
  const tx = {
    projectExecution: {
      update: vi.fn(),
      delete: vi.fn(),
    },
    operationHistory: { create: vi.fn() },
  };
  return {
    requirePermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    executionFindUnique: vi.fn(),
    memberFindFirst: vi.fn(),
    taskCount: vi.fn(),
    transaction: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    projectExecution: { findUnique: mocks.executionFindUnique },
    projectGanttTask: { count: mocks.taskCount },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1", executionId: "exec-1" }) };
const url = "http://localhost/api/projects/project-1/executions/exec-1";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

const executionRow = (overrides: Record<string, unknown> = {}) => ({
  id: "exec-1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  projectId: "project-1",
  name: "阶段一",
  type: "SHORT_TERM",
  ownerMemberId: null,
  status: "PLANNED",
  description: "",
  sortOrder: 0,
  ownerMember: null,
  taskLinks: [],
  ...overrides,
});

describe("GET /api/projects/:id/executions/:executionId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.executionFindUnique.mockResolvedValue(executionRow());
  });

  it("loads the execution with the project id in the where clause", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-gantt:view");
    expect(mocks.executionFindUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "exec-1", projectId: "project-1" },
    }));
    expect(payload.data.id).toBe("exec-1");
  });

  it("returns 404 when the execution belongs to another project", async () => {
    mocks.executionFindUnique.mockResolvedValue(null);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);

    expect(response.status).toBe(404);
  });

  it("returns 403 for non-members and callers without project-gantt:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.executionFindUnique).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.executionFindUnique).not.toHaveBeenCalled();
  });
});

describe("PUT /api/projects/:id/executions/:executionId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.executionFindUnique.mockResolvedValue(executionRow());
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.projectExecution.update.mockResolvedValue(executionRow({ name: "阶段二" }));
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("requires project-gantt:edit and scopes the update to the project", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "阶段二" }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-gantt:edit");
    expect(mocks.tx.projectExecution.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "exec-1", projectId: "project-1" },
      data: expect.objectContaining({ name: "阶段二" }),
    }));
  });

  it("returns 404 when the execution belongs to another project", async () => {
    mocks.executionFindUnique.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "阶段二" }),
    }), params);

    expect(response.status).toBe(404);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/projects/:id/executions/:executionId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.executionFindUnique.mockResolvedValue(executionRow());
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.tx.projectExecution.delete.mockResolvedValue({});
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("requires project-gantt:delete and deletes only the execution of the target project", async () => {
    const { DELETE } = await import("./route");
    const response = await DELETE(new NextRequest(url, { method: "DELETE" }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-gantt:delete");
    expect(mocks.tx.projectExecution.delete).toHaveBeenCalledWith({
      where: { id: "exec-1", projectId: "project-1" },
    });
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "DELETE" }),
    }));
  });

  it("returns 403 for non-members and 404 for a foreign execution", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { DELETE } = await import("./route");
    const nonMemberResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.executionFindUnique).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.executionFindUnique.mockResolvedValue(null);
    const missingResponse = await DELETE(new NextRequest(url, { method: "DELETE" }), params);
    expect(missingResponse.status).toBe(404);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
