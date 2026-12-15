import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => {
  const tx = {
    projectExecution: { create: vi.fn() },
    operationHistory: { create: vi.fn() },
  };
  return {
    requirePermission: vi.fn(),
    projectFindUnique: vi.fn(),
    projectMemberFindFirst: vi.fn(),
    executionFindMany: vi.fn(),
    executionFindFirst: vi.fn(),
    memberFindFirst: vi.fn(),
    taskFindMany: vi.fn(),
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
    projectExecution: {
      findMany: mocks.executionFindMany,
      findFirst: mocks.executionFindFirst,
    },
    projectGanttTask: { findMany: mocks.taskFindMany },
    $transaction: mocks.transaction,
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/executions";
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

describe("GET /api/projects/:id/executions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.executionFindMany.mockResolvedValue([executionRow()]);
  });

  it("returns project executions for callers with project access", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-gantt:view");
    expect(mocks.executionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { projectId: "project-1" },
    }));
    expect(payload.data[0].name).toBe("阶段一");
  });

  it("returns 403 for non-members and callers without project-gantt:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.executionFindMany).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/projects/:id/executions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS" });
    mocks.transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.executionFindFirst.mockResolvedValue(null);
    mocks.tx.projectExecution.create.mockResolvedValue(executionRow());
    mocks.tx.operationHistory.create.mockResolvedValue({});
  });

  it("requires project-gantt:create and creates an execution inside the project", async () => {
    const { POST } = await import("./route");
    const response = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "阶段一" }),
    }), params);

    expect(response.status).toBe(201);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-gantt:create");
    expect(mocks.tx.projectExecution.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", name: "阶段一", sortOrder: 0 }),
    }));
    expect(mocks.tx.operationHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "CREATE" }),
    }));
  });

  it("returns 403 for non-members and for completed projects before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { POST } = await import("./route");
    const nonMemberResponse = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "阶段一" }),
    }), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "COMPLETED" });
    const completedResponse = await POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "阶段一" }),
    }), params);
    expect(completedResponse.status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
