import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden } from "@/lib/api-utils";

const mocks = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  projectFindUnique: vi.fn(),
  projectMemberFindFirst: vi.fn(),
  settingFindUnique: vi.fn(),
  settingUpsert: vi.fn(),
  operationHistoryCreate: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  requirePermission: mocks.requirePermission,
  isAuthFailure: (value: unknown) => value instanceof NextResponse,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    $executeRaw: vi.fn(async () => 1),
    project: { findUnique: mocks.projectFindUnique },
    projectMember: { findFirst: mocks.projectMemberFindFirst },
    projectBudgetSetting: {
      findUnique: mocks.settingFindUnique,
      upsert: mocks.settingUpsert,
    },
    operationHistory: { create: mocks.operationHistoryCreate },
  };
  return {
    prisma: {
      ...prisma,
      $transaction: async (callback: (tx: typeof prisma) => unknown) => callback(prisma),
    },
  };
});

const params = { params: Promise.resolve({ id: "project-1" }) };
const url = "http://localhost/api/projects/project-1/budget-setting";
const adminUser = { userId: "admin-1", displayName: "管理员", assignedRoleNames: ["管理员"] };
const memberUser = { userId: "user-1", displayName: "外部成员", assignedRoleNames: ["项目成员"] };

const settingRow = (overrides: Record<string, unknown> = {}) => ({
  id: "setting-1",
  projectId: "project-1",
  contractAmount: 1000000,
  profitTargetRate: 12.5,
  note: "目标",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

describe("GET /api/projects/:id/budget-setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS", amountWan: 100 });
    mocks.settingFindUnique.mockResolvedValue(settingRow());
  });

  it("returns the project budget setting for project viewers", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest(url), params);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:view");
    expect(mocks.settingFindUnique).toHaveBeenCalledWith({ where: { projectId: "project-1" } });
    expect(payload.data.contractAmount).toBe(1000000);
  });

  it("returns 403 for non-members and callers without project-budget:view", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { GET } = await import("./route");
    const nonMemberResponse = await GET(new NextRequest(url), params);
    expect(nonMemberResponse.status).toBe(403);
    expect(mocks.settingFindUnique).not.toHaveBeenCalled();

    mocks.requirePermission.mockResolvedValue(forbidden());
    const noPermissionResponse = await GET(new NextRequest(url), params);
    expect(noPermissionResponse.status).toBe(403);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
  });
});

describe("PUT /api/projects/:id/budget-setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePermission.mockResolvedValue(adminUser);
    mocks.projectFindUnique.mockResolvedValue({ id: "project-1", status: "IN_PROGRESS", amountWan: 100 });
    mocks.settingUpsert.mockResolvedValue(settingRow());
    mocks.operationHistoryCreate.mockResolvedValue({});
  });

  it("requires project-budget:settings-manage and syncs contract amount from the project", async () => {
    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profitTargetRate: 12.5, note: "目标" }),
    }), params);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "project-budget:settings-manage");
    expect(mocks.settingUpsert).toHaveBeenCalledWith({
      where: { projectId: "project-1" },
      create: { projectId: "project-1", contractAmount: 1000000, profitTargetRate: 12.5, note: "目标" },
      update: { contractAmount: 1000000, profitTargetRate: 12.5, note: "目标" },
    });
    expect(mocks.operationHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: "project-1", actionType: "UPDATE" }),
    }));
  });

  it("returns 403 for non-members before writing", async () => {
    mocks.requirePermission.mockResolvedValue(memberUser);
    mocks.projectMemberFindFirst.mockResolvedValue(null);

    const { PUT } = await import("./route");
    const response = await PUT(new NextRequest(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profitTargetRate: 12.5, note: "目标" }),
    }), params);

    expect(response.status).toBe(403);
    expect(mocks.settingUpsert).not.toHaveBeenCalled();
  });
});
