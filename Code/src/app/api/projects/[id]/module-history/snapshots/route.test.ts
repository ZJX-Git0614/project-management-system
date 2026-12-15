import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  userHasPermission: vi.fn(),
  requireProjectAccess: vi.fn(),
  ensureMutableProject: vi.fn(),
  capture: vi.fn(),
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
  return { ...actual, captureProjectModuleHistorySnapshot: mocks.capture };
});

const user = { userId: "user-1", displayName: "张三", assignedRoleNames: ["项目成员"] };
const validBody = {
  module: "WEEKLY_ITEMS",
  sessionId: "session-1",
  label: "新增事项",
};

const makeRequest = (body: unknown) => new NextRequest(
  "http://localhost/api/projects/project-1/module-history/snapshots",
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  },
);
const context = { params: Promise.resolve({ id: "project-1" }) };

describe("POST /api/projects/:id/module-history/snapshots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(user);
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.requireProjectAccess.mockResolvedValue(null);
    mocks.ensureMutableProject.mockResolvedValue(null);
    mocks.capture.mockResolvedValue({
      snapshotId: "snapshot-1",
      createdAt: "2026-01-02T00:00:00.000Z",
      stateFingerprint: "0123456789abcdef",
    });
  });

  it("returns stateFingerprint and enforces project access", async () => {
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      success: true,
      data: {
        snapshotId: "snapshot-1",
        createdAt: "2026-01-02T00:00:00.000Z",
        stateFingerprint: "0123456789abcdef",
      },
    });
    expect(mocks.capture).toHaveBeenCalledWith({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      sessionId: "session-1",
      label: "新增事项",
      operator: "张三",
    });
    expect(mocks.requireProjectAccess).toHaveBeenCalledWith(user, "project-1");
    expect(mocks.ensureMutableProject).toHaveBeenCalledWith("project-1");
  });

  it("accepts any of the module's write permissions (existing any-of semantics)", async () => {
    mocks.userHasPermission.mockImplementation(async (_user: unknown, key: string) => key === "weekly-items:edit");
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(201);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });

  it("rejects non-members with 403 before capturing a snapshot", async () => {
    mocks.requireProjectAccess.mockResolvedValue(
      NextResponse.json({ success: false, error: "权限不足" }, { status: 403 }),
    );
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(403);
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.ensureMutableProject).not.toHaveBeenCalled();
  });

  it("rejects users without any module write permission", async () => {
    mocks.userHasPermission.mockResolvedValue(false);
    const { POST } = await import("./route");

    const response = await POST(makeRequest(validBody), context);

    expect(response.status).toBe(403);
    expect(mocks.requireProjectAccess).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("rejects invalid modules with 400", async () => {
    const { POST } = await import("./route");

    const response = await POST(makeRequest({ ...validBody, module: "UNKNOWN" }), context);

    expect(response.status).toBe(400);
    expect(mocks.capture).not.toHaveBeenCalled();
  });
});
