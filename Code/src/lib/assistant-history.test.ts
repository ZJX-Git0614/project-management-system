import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    assistantChatMessage: { findMany: vi.fn() },
    assistantActionRun: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  ASSISTANT_HISTORY_CHAR_LIMIT,
  ASSISTANT_HISTORY_KEEP_RECENT,
  ASSISTANT_HISTORY_MESSAGE_LIMIT,
  buildAssistantActionHistorySummary,
  buildRuleBasedHistorySummary,
  compactAssistantHistory,
  loadAssistantConversationHistory,
  type AssistantHistoryMessage,
} from "@/lib/assistant-history";

const at = (iso: string) => new Date(iso);

describe("assistant action history summaries", () => {
  it("summarizes an executed action with explicit entity code and title", () => {
    const summary = buildAssistantActionHistorySummary({
      id: "action-1",
      toolId: "matter.create",
      title: "新增项目事项",
      description: "创建事项「接口联调延期」，负责人 李工",
      riskLevel: "MEDIUM",
      status: "SUCCEEDED",
      result: { matterCode: "Matter018", title: "接口联调延期" },
    });

    expect(summary).toBe("[已执行工具 matter.create -> 成功，生成 Matter018「接口联调延期」]");
  });

  it("parses matterCode/title from execution message when result only has message and id", () => {
    const summary = buildAssistantActionHistorySummary({
      id: "action-2",
      toolId: "weekly.item.create",
      title: "新增项目事项",
      description: "创建事项「接口联调延期」，负责人 李工",
      riskLevel: "MEDIUM",
      status: "SUCCEEDED",
      result: { message: "已创建 Matter018 接口联调延期", weeklyItemId: "weekly-1" },
    });

    expect(summary).toBe("[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]");
  });

  it("summarizes risk creation using riskCode and quoted description", () => {
    const summary = buildAssistantActionHistorySummary({
      id: "action-3",
      toolId: "risk.create",
      title: "登记项目风险",
      description: "创建风险「接口联调延期」，其余字段保持系统默认并可在风险登记册继续完善",
      riskLevel: "MEDIUM",
      status: "SUCCEEDED",
      result: { message: "风险已创建", riskId: "risk-1", riskCode: "Risk005" },
    });

    expect(summary).toBe("[已执行工具 risk.create -> 成功，生成 Risk005「接口联调延期」]");
  });

  it("summarizes cancelled, proposed, failed and expired actions", () => {
    const base = {
      id: "action-4",
      toolId: "gantt.task.delete",
      title: "删除甘特任务",
      description: "删除任务「接口联调」及其子任务",
      riskLevel: "HIGH",
      result: {},
    };
    expect(buildAssistantActionHistorySummary({ ...base, status: "CANCELLED" }))
      .toBe("[提案 gantt.task.delete -> 用户已取消]");
    expect(buildAssistantActionHistorySummary({ ...base, status: "EXPIRED" }))
      .toBe("[提案 gantt.task.delete -> 已过期]");
    expect(buildAssistantActionHistorySummary({ ...base, toolId: "risk.create", description: "登记风险「接口联调延期」", status: "PROPOSED" }))
      .toBe("[提案 risk.create -> 待用户确认：接口联调延期]");
    expect(buildAssistantActionHistorySummary({ ...base, status: "FAILED", errorMessage: "工具参数风险名称不能为空" }))
      .toBe("[提案 gantt.task.delete -> 执行失败：工具参数风险名称不能为空]");
  });
});

describe("assistant conversation history loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([]);
    mocks.prisma.assistantActionRun.findMany.mockResolvedValue([]);
  });

  it("loads the latest 16 messages by user+project and enriches assistant messages with action summaries", async () => {
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([
      {
        id: "msg-3",
        role: "assistant",
        content: "已为你创建事项。",
        blocks: JSON.stringify([
          { type: "action-result", action: { id: "action-1", toolId: "weekly.item.create", status: "SUCCEEDED" } },
          { type: "action-proposal", action: { id: "action-2", toolId: "gantt.task.delete", status: "PROPOSED" } },
        ]),
        createdAt: at("2026-12-15T10:03:00.000Z"),
      },
      {
        id: "msg-2",
        role: "user",
        content: "把刚才新建的接口联调延期事项建好；另外删除那个任务",
        blocks: "[]",
        createdAt: at("2026-12-15T10:02:00.000Z"),
      },
      {
        id: "msg-1",
        role: "assistant",
        content: "你好，我是佳佳。",
        blocks: "not-json",
        createdAt: at("2026-12-15T10:01:00.000Z"),
      },
    ]);
    mocks.prisma.assistantActionRun.findMany.mockResolvedValue([
      {
        id: "action-1",
        messageId: "msg-3",
        toolId: "weekly.item.create",
        riskLevel: "MEDIUM",
        status: "SUCCEEDED",
        previewJson: JSON.stringify({ title: "新增项目事项", description: "创建事项「接口联调延期」，负责人 李工" }),
        resultJson: JSON.stringify({ message: "已创建 Matter018 接口联调延期", weeklyItemId: "weekly-1" }),
        errorMessage: "",
      },
      {
        id: "action-2",
        messageId: "",
        toolId: "gantt.task.delete",
        riskLevel: "HIGH",
        status: "CANCELLED",
        previewJson: JSON.stringify({ title: "删除甘特任务", description: "删除任务「接口联调」及其子任务" }),
        resultJson: "{}",
        errorMessage: "",
      },
    ]);

    const history = await loadAssistantConversationHistory({ userId: "user-1", projectId: "project-1" });

    expect(mocks.prisma.assistantChatMessage.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-1" },
      orderBy: { createdAt: "desc" },
      take: ASSISTANT_HISTORY_MESSAGE_LIMIT,
    });
    expect(history.map((message) => message.role)).toEqual(["assistant", "user", "assistant"]);
    expect(history[0].content).toBe("你好，我是佳佳。");
    expect(history[1].content).toBe("把刚才新建的接口联调延期事项建好；另外删除那个任务");
    expect(history[2].content).toContain("已为你创建事项。");
    expect(history[2].content).toContain("[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]");
    expect(history[2].content).toContain("[提案 gantt.task.delete -> 用户已取消]");
    expect(history[2].actionSummaries).toEqual([
      "[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]",
      "[提案 gantt.task.delete -> 用户已取消]",
    ]);
    expect(history[0].actionSummaries).toBeUndefined();
    expect(history[2].id).toBe("msg-3");
    expect(history[2].createdAt).toBe("2026-12-15T10:03:00.000Z");

    // action 查询同时覆盖 blocks 内 action id 与 messageId 关联
    const actionQuery = mocks.prisma.assistantActionRun.findMany.mock.calls[0][0] as {
      where: { userId: string; OR: Array<Record<string, unknown>> };
      orderBy: Record<string, unknown>;
    };
    expect(actionQuery.where.userId).toBe("user-1");
    expect(actionQuery.where.OR).toEqual(expect.arrayContaining([
      { messageId: { in: ["msg-1", "msg-3"] } },
      { id: { in: ["action-1", "action-2"] } },
    ]));
  });

  it("falls back to block action data when the AssistantActionRun row is missing (legacy data)", async () => {
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([
      {
        id: "msg-legacy",
        role: "assistant",
        content: "操作已取消。",
        blocks: JSON.stringify([
          { type: "action-proposal", action: { id: "gone-1", toolId: "gantt.task.delete", title: "删除甘特任务", description: "删除任务「旧任务」", riskLevel: "HIGH", status: "CANCELLED", result: {} } },
        ]),
        createdAt: at("2026-12-14T08:00:00.000Z"),
      },
    ]);
    mocks.prisma.assistantActionRun.findMany.mockResolvedValue([]);

    const history = await loadAssistantConversationHistory({ userId: "user-1", projectId: "project-1" });

    expect(history).toHaveLength(1);
    expect(history[0].content).toBe("操作已取消。\n\n[提案 gantt.task.delete -> 用户已取消]");
    expect(history[0].actionSummaries).toEqual(["[提案 gantt.task.delete -> 用户已取消]"]);
  });

  it("returns an empty list without querying actions when there are no stored messages", async () => {
    const history = await loadAssistantConversationHistory({ userId: "user-1", projectId: "project-1" });

    expect(history).toEqual([]);
    expect(mocks.prisma.assistantActionRun.findMany).not.toHaveBeenCalled();
  });

  it("honors historyLimit and clamps it into the safe range", async () => {
    await loadAssistantConversationHistory({ userId: "user-1", projectId: "", historyLimit: 100 });
    await loadAssistantConversationHistory({ userId: "user-1", projectId: "", historyLimit: 0 });
    await loadAssistantConversationHistory({ userId: "user-1", projectId: "" });

    const takes = mocks.prisma.assistantChatMessage.findMany.mock.calls.map((call) => (call[0] as { take: number }).take);
    expect(takes).toEqual([50, 1, ASSISTANT_HISTORY_MESSAGE_LIMIT]);
    expect((mocks.prisma.assistantChatMessage.findMany.mock.calls[2][0] as { where: { projectId: string } }).where.projectId).toBe("");
  });

  it("auto-compacts over-long history and keeps the recent messages intact", async () => {
    const longEarly = "早期超长背景说明。".repeat(700); // 6300 chars each
    const rows = [
      { id: "m1", role: "user", content: `请记住：Matter018 的负责人改为李工。${longEarly}`, blocks: "[]", createdAt: at("2026-12-15T09:01:00.000Z") },
      { id: "m2", role: "assistant", content: `已记录，风险 Risk005 继续跟踪。${longEarly}`, blocks: "[]", createdAt: at("2026-12-15T09:02:00.000Z") },
      { id: "m3", role: "user", content: `继续补充背景。${longEarly}`, blocks: "[]", createdAt: at("2026-12-15T09:03:00.000Z") },
      { id: "m4", role: "assistant", content: `好的。${longEarly}`, blocks: "[]", createdAt: at("2026-12-15T09:04:00.000Z") },
      { id: "m5", role: "user", content: "最近第 1 条", blocks: "[]", createdAt: at("2026-12-15T09:05:00.000Z") },
      { id: "m6", role: "assistant", content: "最近第 2 条", blocks: "[]", createdAt: at("2026-12-15T09:06:00.000Z") },
      { id: "m7", role: "user", content: "最近第 3 条", blocks: "[]", createdAt: at("2026-12-15T09:07:00.000Z") },
      { id: "m8", role: "assistant", content: "最近第 4 条", blocks: "[]", createdAt: at("2026-12-15T09:08:00.000Z") },
      { id: "m9", role: "user", content: "最近第 5 条", blocks: "[]", createdAt: at("2026-12-15T09:09:00.000Z") },
      { id: "m10", role: "assistant", content: "最近第 6 条", blocks: "[]", createdAt: at("2026-12-15T09:10:00.000Z") },
    ];
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([...rows].reverse());

    const history = await loadAssistantConversationHistory({ userId: "user-1", projectId: "project-1" });

    expect(history).toHaveLength(1 + ASSISTANT_HISTORY_KEEP_RECENT);
    expect(history[0].role).toBe("assistant");
    expect(history[0].content.startsWith("[历史对话摘要]")).toBe(true);
    expect(history[0].content).toContain("Matter018");
    expect(history[0].content).toContain("Risk005");
    expect(history[0].content).toContain("负责人改为李工");
    expect(history.slice(1).map((message) => message.content)).toEqual([
      "最近第 1 条",
      "最近第 2 条",
      "最近第 3 条",
      "最近第 4 条",
      "最近第 5 条",
      "最近第 6 条",
    ]);
  });

  it("can skip compaction explicitly", async () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content: `消息 ${index + 1} ${"超长内容".repeat(900)}`,
      blocks: "[]",
      createdAt: at(`2026-12-15T09:${String(index).padStart(2, "0")}:00.000Z`),
    }));
    mocks.prisma.assistantChatMessage.findMany.mockResolvedValue([...rows].reverse());

    const history = await loadAssistantConversationHistory({ userId: "user-1", projectId: "project-1", compact: false });

    expect(history).toHaveLength(10);
    expect(history[0].content.startsWith("消息 1")).toBe(true);
  });
});

describe("assistant sliding history compaction", () => {
  const message = (role: AssistantHistoryMessage["role"], content: string): AssistantHistoryMessage => ({ role, content });

  it("returns messages unchanged when total characters stay within the limit", async () => {
    const messages = [message("user", "你好"), message("assistant", "你好，我是佳佳。")];

    const compacted = await compactAssistantHistory(messages);

    expect(compacted).toHaveLength(2);
    expect(compacted).toEqual(messages);
    expect(compacted.some((item) => item.content.includes("[历史对话摘要]"))).toBe(false);
  });

  it("keeps the last 6 messages verbatim and folds earlier turns into [历史对话摘要]", async () => {
    const filler = "早期对话记录。".repeat(700); // 4900 chars
    const earlier: AssistantHistoryMessage[] = [
      { role: "user", content: `请记住：Matter018 的负责人改为李工。${filler}` },
      {
        role: "assistant",
        content: `已处理。\n[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]${filler}`,
        actionSummaries: ["[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]"],
      },
      { role: "user", content: `Risk005 必须在本周关闭，不要延期。${filler}` },
      { role: "assistant", content: `收到，Risk005 截止日期调整为本周五。${filler}` },
    ];
    const recent: AssistantHistoryMessage[] = Array.from({ length: 6 }, (_, index) => (
      index % 2 === 0
        ? { role: "user", content: `最近问题 ${index + 1}` }
        : { role: "assistant", content: `最近回答 ${index + 1}` }
    ));
    const messages = [...earlier, ...recent];
    const totalChars = messages.reduce((sum, item) => sum + item.content.length, 0);
    expect(totalChars).toBeGreaterThan(ASSISTANT_HISTORY_CHAR_LIMIT);

    const compacted = await compactAssistantHistory(messages);

    expect(compacted).toHaveLength(1 + ASSISTANT_HISTORY_KEEP_RECENT);
    expect(compacted[0].role).toBe("assistant");
    expect(compacted[0].content).toContain("[历史对话摘要]");
    expect(compacted[0].content).toContain("Matter018");
    expect(compacted[0].content).toContain("Risk005");
    expect(compacted[0].content).toContain("负责人改为李工");
    expect(compacted[0].content).toContain("不要延期");
    expect(compacted[0].content).toContain("[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]");
    expect(compacted[0].content.length).toBeLessThan(3_500);
    expect(compacted.slice(1)).toEqual(recent);
  });

  it("supports an injected summarizer and falls back to rule summary when it fails", async () => {
    const filler = "x".repeat(4000);
    const messages = Array.from({ length: 9 }, (_, index) => message(index % 2 === 0 ? "user" : "assistant", `消息${index + 1} ${filler}`));
    const summarizer = vi.fn(async (earlier: AssistantHistoryMessage[]) => `自定义摘要：共 ${earlier.length} 条`);

    const compacted = await compactAssistantHistory(messages, { summarizer });

    expect(summarizer).toHaveBeenCalledTimes(1);
    expect(summarizer.mock.calls[0][0]).toHaveLength(3);
    expect(compacted).toHaveLength(7);
    expect(compacted[0].content).toBe("[历史对话摘要]\n自定义摘要：共 3 条");

    const failing = vi.fn(async () => {
      throw new Error("summarizer down");
    });
    const fallback = await compactAssistantHistory(messages, { summarizer: failing });
    expect(fallback[0].content).toContain("[历史对话摘要]");
    expect(fallback[0].content).toContain("消息1");
  });

  it("honors custom maxChars/keepRecent and leaves short histories untouched even when over maxChars", async () => {
    const messages = [
      message("user", "a".repeat(200)),
      message("assistant", "b".repeat(200)),
      message("user", "c".repeat(200)),
    ];
    const compacted = await compactAssistantHistory(messages, { maxChars: 300, keepRecent: 2 });
    expect(compacted).toHaveLength(3);
    expect(compacted[0].content.startsWith("[历史对话摘要]")).toBe(true);
    expect(compacted.slice(1).map((item) => item.content)).toEqual(["b".repeat(200), "c".repeat(200)]);

    // 消息总数不多于 keepRecent 时没有更早消息可折叠，保持原样。
    const untouched = await compactAssistantHistory(messages, { maxChars: 300, keepRecent: 5 });
    expect(untouched).toEqual(messages);
  });

  it("extracts key entities, decisions and constraints deterministically", () => {
    const summary = buildRuleBasedHistorySummary([
      { role: "user", content: "请记住：Matter018 的负责人改为李工，截止日期不要延期。" },
      { role: "assistant", content: "已执行。\n[已执行工具 risk.create -> 成功，生成 Risk005「接口联调延期」]", actionSummaries: ["[已执行工具 risk.create -> 成功，生成 Risk005「接口联调延期」]"] },
      { role: "user", content: "Task7 的进度必须在本周更新到 80%。" },
    ]);

    expect(summary).toContain("Matter018");
    expect(summary).toContain("Risk005");
    expect(summary).toContain("Task7");
    expect(summary).toContain("负责人改为李工");
    expect(summary).toContain("不要延期");
    expect(summary).toContain("必须在本周更新到 80%");
    expect(summary).toContain("[已执行工具 risk.create -> 成功，生成 Risk005「接口联调延期」]");
    expect(summary).toContain("早期对话：共 3 条");
  });
});
