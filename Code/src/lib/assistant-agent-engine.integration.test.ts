import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userHasPermission: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
}));

vi.mock("@/lib/server-auth", () => ({ userHasPermission: mocks.userHasPermission }));

import {
  createDefaultAssistantAgentLoopDeps,
  listReadToolDescriptors,
  listWriteToolDescriptors,
} from "@/lib/assistant-agent-engine";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

const user = {
  userId: "user-1",
  username: "tester",
  displayName: "测试员",
  assignedRoleNames: ["项目经理"],
  assistantAccessMode: "AUTO_APPROVE",
} as unknown as AuthenticatedUser;

const runtime = {
  agentEnabled: true,
  agentEnabledToolIds: ["weekly.item.create", "risk.create", "gantt.task.delete", "project.export"],
  agentActionExpiryMinutes: 15,
  temperature: 0.2,
  maxTokens: 1024,
  llmProvider: null,
} as unknown as AssistantRuntimeConfig;

describe("assistant agent engine real-module wiring", () => {
  it("exposes exactly the 8 read tools from assistant-read-tools as OpenAI tool descriptors", async () => {
    const descriptors = await listReadToolDescriptors();

    expect(descriptors.map((tool) => tool.name)).toEqual([
      "read.project.summary",
      "read.gantt.tasks",
      "read.schedule.analysis",
      "read.earned_value.summary",
      "read.matters.query",
      "read.risks.query",
      "read.budget.summary",
      "read.members.and_docs",
    ]);
    expect(descriptors.every((tool) => tool.kind === "READ")).toBe(true);
    expect(descriptors.every((tool) => tool.description.length > 0)).toBe(true);
    expect(descriptors.every((tool) => (tool.parameters as { type?: string }).type === "object")).toBe(true);
    expect(descriptors[0].parameters).toHaveProperty("properties");
  });

  it("filters real write tool schemas by runtime whitelist and user permission keys", async () => {
    mocks.userHasPermission.mockClear();
    mocks.userHasPermission.mockImplementation(async (...args: unknown[]) => args[1] !== "project-gantt:delete");

    const descriptors = await listWriteToolDescriptors({ user, projectId: "project-1", runtime });

    expect(descriptors.map((tool) => tool.name)).toEqual(["weekly.item.create", "risk.create", "project.export"]);
    expect(descriptors[0]).toMatchObject({
      name: "weekly.item.create",
      kind: "WRITE",
      label: "新增项目事项",
      riskLevel: "MEDIUM",
    });
    expect(descriptors[1]).toMatchObject({ name: "risk.create", label: "登记单条项目风险", riskLevel: "MEDIUM" });
    expect(descriptors[2]).toMatchObject({ name: "project.export", riskLevel: "LOW" });
    // 所有工具的参数 Schema 均按标准 JSON Schema 下发
    expect(descriptors.every((tool) => (tool.parameters as { type?: string }).type === "object")).toBe(true);
    // gantt.task.delete 需要 project-gantt:delete，被权限校验过滤
    expect(mocks.userHasPermission.mock.calls.map((call) => call[1])).toContain("project-gantt:delete");
    expect(descriptors.some((tool) => tool.name === "gantt.task.delete")).toBe(false);
  });

  it("wires read/write tool lists through createDefaultAssistantAgentLoopDeps", async () => {
    const deps = createDefaultAssistantAgentLoopDeps();

    const reads = await deps.listReadTools();
    const writes = await deps.listWriteTools({ user, projectId: "project-1", runtime });

    expect(reads).toHaveLength(8);
    expect(writes.map((tool) => tool.name)).toEqual(["weekly.item.create", "risk.create", "project.export"]);
    expect(typeof deps.callProvider).toBe("function");
    expect(typeof deps.executeReadTool).toBe("function");
    expect(typeof deps.proposeActionFromArgs).toBe("function");
    expect(typeof deps.executeAction).toBe("function");
    expect(typeof deps.createPlan).toBe("function");
    expect(typeof deps.loadHistory).toBe("function");
  });
});
