import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasProjectAccess: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/project-access", () => ({ hasProjectAccess: mocks.hasProjectAccess }));
vi.mock("@/lib/assistant-document-processing", () => ({
  ASSISTANT_ATTACHMENT_EXTENSIONS: [".txt", ".md"],
  MAX_ASSISTANT_ATTACHMENT_BYTES: 20 * 1024 * 1024,
  extractAssistantDocument: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    assistantAttachment: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

const fakeRequest = (projectId: string) => ({
  formData: async () => ({
    get: (key: string) => (key === "projectId" ? projectId : null),
  }),
}) as never;

const memberUser = {
  userId: "user-1",
  username: "zhangsan",
  displayName: "张三",
  assignedRoleNames: ["项目成员"],
  assistantAccessMode: "REQUEST_APPROVAL",
};

describe("POST /api/assistant/attachments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue(memberUser);
    mocks.hasProjectAccess.mockResolvedValue(true);
  });

  it("returns 403 before touching storage when the user cannot access the project", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false);
    const { POST } = await import("./route");

    const response = await POST(fakeRequest("project-other"));
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe("权限不足");
    expect(mocks.hasProjectAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "project-other",
    );
  });

  it("requires a projectId before checking project access", async () => {
    const { POST } = await import("./route");

    const response = await POST(fakeRequest(""));

    expect(response.status).toBe(400);
    expect(mocks.hasProjectAccess).not.toHaveBeenCalled();
  });
});
