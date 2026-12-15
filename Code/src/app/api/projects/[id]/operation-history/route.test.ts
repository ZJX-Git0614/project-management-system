import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  historyFindMany: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    operationHistory: { findMany: mocks.historyFindMany },
  },
}));

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/operation-history";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

describe("GET /api/projects/:id/operation-history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1" });
    mocks.historyFindMany.mockResolvedValue([
      {
        id: "history-1",
        projectId: "project-1",
        entityType: "PROJECT",
        entityId: "project-1",
        actionType: "UPDATE",
        operator: "管理员",
        detail: "更新项目",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);
  });

  it("returns project operation history for callers with project access", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-info:view");
    expect(mocks.historyFindMany).toHaveBeenCalledWith({
      where: { projectId: "project-1" },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    expect(payload.data[0].detail).toBe("更新项目");
  });

  it("returns 403 for non-members without reading the history", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);

    expect(response.status).toBe(403);
    expect(mocks.historyFindMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the caller lacks project-info:view", async () => {
    mocks.requirePermission.mockResolvedValue(forbidden());

    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);

    expect(response.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.historyFindMany).not.toHaveBeenCalled();
  });
});
