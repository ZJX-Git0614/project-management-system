import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  userHasPermission: vi.fn(),
  requireProjectAccess: vi.fn(),
  ensureMutableProject: vi.fn(),
  restore: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/server-auth", () => ({
  requireUser: mocks.requireUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/project-access", () => ({
  requireProjectAccess: mocks.requireProjectAccess,
}));
vi.mock("@/lib/api-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-utils")>();
  return { ...actual, ensureMutableProject: mocks.ensureMutableProject };
});
vi.mock("@/lib/project-module-history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/project-module-history")>();
  return { ...actual, restoreProjectModuleHistorySnapshot: mocks.restore };
});

import {
  ModuleSnapshotConflictError,
  MODULE_SNAPSHOT_CONFLICT_CODE,
  MODULE_SNAPSHOT_CONFLICT_MESSAGE,
} from "@/lib/project-module-history";

const user = { userId: "user-1", displayName: "张三", assignedRoleNames: ["项目成员"] };
const validBody = {
  module: "WEEKLY_ITEMS",
  snapshotId: "snapshot-1",
  actionLabel: "撤销：新增事项",
};

const makeRequest = (body: unknown) => new NextRequest(
  "http://localhost/api/projects/project-1/module-history/restore",
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  },
);
const context = { params: Promise.resolve({ id: "project-1" }) };

describe("POST /api/projects/:id/module-history/restore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(user);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.requireProjectAccess.mockResolvedValue(null);
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.restore.mockResolvedValue({
      message: "撤销：新增事项",
      restoredCount: 1,
      warnings: [],
      stateFingerprint: "0123456789abcdef",
    });
  });

  it("maps snapshot conflict errors to HTTP 409 with SNAPSHOT_CONFLICT code and exact message", async () => {
    mocks.restore.mockRejectedValue(new ModuleSnapshotConflictError());
    const { POST } = await import("./route");

    const response = await POST(makeRequest({
      ...validBody,
      expectedFingerprint: "after-fingerprint",
    }), context);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false,
      error: MODULE_SNAPSHOT_CONFLICT_MESSAGE,
      code: MODULE_SNAPSHOT_CONFLICT_CODE,
    });
  });

  it("forwards expectedFingerprint and forceOverwrite and returns the new stateFingerprint", async () => {
    const { POST } = await import("./route");

    const response = await POST(makeRequest({
      ...validBody,
      expectedFingerprint: " after-fingerprint ",
      forceOverwrite: true,
    }), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: {
        message: "撤销：新增事项",
        restoredCount: 1,
        warnings: [],
        stateFingerprint: "0123456789abcdef",
      },
    });
    expect(mocks.restore).toHaveBeenCalledWith({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      snapshotId: "snapshot-1",
      operator: "张三",
      actionLabel: "撤销：新增事项",
      expectedFingerprint: "after-fingerprint",
      forceOverwrite: true,
    });
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(user, "project-1");
    expect(mocks.ensureMutableProject).toHaveBeenCalledWith("project-1");
  });

  it("rejects non-members with 403 before touching restore", async () => {
    mocks.requireProjectAccess.mockResolvedValue(
      NextResponse.json({ success: false, error: "权限不足" }, { status: 403 }),
    );
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(403);
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
  });

  it("keeps the all-module-permissions requirement", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: "恢复整个模块需要该模块全部增删改权限",
    });
    expect(mocks.requireProjectAccess).not.toHaveBeenCalled();
    expect(mocks.restore).not.toHaveBeenCalled();
  });
});
