import { describe, expect, it } from "vitest";

import { buildAssistantSuggestions } from "@/lib/assistant-suggestions";
import type {
  ProjectAssistantContext,
  ProjectAssistantSummaryContext,
} from "@/lib/project-assistant";

const context = {
  project: { id: "project-1" },
  progress: { total: 3 },
  weeklyItems: [{ id: "item-1" }],
  risks: [{ id: "risk-1" }],
  budget: { contractAmount: 100, categories: [] },
  documents: [],
} as unknown as ProjectAssistantContext;

describe("assistant suggestions", () => {
  it("adapts next-step suggestions to recent usage", () => {
    const suggestions = buildAssistantSuggestions({
      context,
      history: [
        { role: "user", content: "分析当前甘特进度" },
        { role: "assistant", content: "已完成分析" },
        { role: "user", content: "哪些任务延期了" },
      ],
    });
    expect(suggestions).toHaveLength(4);
    expect(suggestions[0]).toMatch(/任务|计划|关键路径/);
  });

  it("uses portfolio prompts without a current project", () => {
    expect(buildAssistantSuggestions({ context: null, history: [] }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/项目|待办/)]));
  });

  it("accepts the lightweight summary context and mirrors full-context domain selection", () => {
    const summary = {
      generatedAt: "2026-12-15T08:00:00.000Z",
      project: { id: "project-1", name: "示例项目", code: "P001", clientName: "客户A", status: "IN_PROGRESS", statusLabel: "进行中", startDate: "2026-01-01", expectedEndDate: "2026-12-31", deviceCount: 1 },
      counts: {
        members: 2,
        tasks: 3,
        overdueTasks: 1,
        incompleteMatters: 1,
        matters: 1,
        highRisks: 1,
        risks: 1,
        documents: 0,
        openTodos: 1,
        pendingApprovals: 0,
      },
      modules: { budget: true },
    } satisfies ProjectAssistantSummaryContext;

    const suggestions = buildAssistantSuggestions({
      context: summary,
      history: [
        { role: "user", content: "分析当前甘特进度" },
        { role: "assistant", content: "已完成分析" },
        { role: "user", content: "哪些任务延期了" },
      ],
    });

    expect(suggestions).toHaveLength(4);
    expect(suggestions[0]).toMatch(/任务|计划|关键路径/);
    expect(suggestions.join("\n")).not.toContain("查看我的未完成待办");
  });

  it("only offers domains supported by the lightweight summary counts", () => {
    const emptySummary = {
      generatedAt: "2026-12-15T08:00:00.000Z",
      project: { id: "project-1", name: "空项目", code: "P002", clientName: "", status: "DRAFT", statusLabel: "草稿", startDate: "", expectedEndDate: "", deviceCount: 0 },
      counts: {
        members: 0,
        tasks: 0,
        overdueTasks: 0,
        incompleteMatters: 0,
        matters: 0,
        highRisks: 0,
        risks: 0,
        documents: 0,
        openTodos: 0,
        pendingApprovals: 0,
      },
      modules: { budget: false },
    } satisfies ProjectAssistantSummaryContext;

    const suggestions = buildAssistantSuggestions({
      context: emptySummary,
      history: [{ role: "user", content: "分析当前甘特进度" }],
    });

    // 仅 TODO 域可用时，退化为 TODO 域提供的 3 条建议。
    expect(suggestions).toHaveLength(3);
    expect(suggestions.join("\n")).not.toMatch(/任务|甘特|延期|关键路径/);
    expect(suggestions.join("\n")).toMatch(/待办|下一步|工作/);
  });

  it("falls back to portfolio prompts when the lightweight summary has no project", () => {
    const summary = {
      generatedAt: "2026-12-15T08:00:00.000Z",
      project: null,
      counts: {
        members: 0,
        tasks: 0,
        overdueTasks: 0,
        incompleteMatters: 0,
        matters: 0,
        highRisks: 0,
        risks: 0,
        documents: 0,
        openTodos: 0,
        pendingApprovals: 0,
      },
      modules: { budget: false },
    } satisfies ProjectAssistantSummaryContext;

    expect(buildAssistantSuggestions({ context: summary, history: [] }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/项目|待办/)]));
  });
});
