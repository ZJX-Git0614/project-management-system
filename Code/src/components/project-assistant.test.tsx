import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectAssistant } from "@/components/project-assistant";
import { PROJECT_DATA_CHANGED_EVENT, type ProjectDataChangedDetail } from "@/lib/project-data-events";
import { TODO_CHANGED_EVENT } from "@/lib/todo-events";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  getToken: vi.fn(() => "test-token"),
}));

vi.mock("@/lib/api-client", () => ({ api: mocks }));

const runtime = {
  enabled: true,
  assistantName: "佳佳",
  welcomeMessage: "",
  personaPreset: "PROFESSIONAL",
  avatarPalette: "ICE",
  avatarStyle: "ROUNDED",
  modelConfigured: true,
  retrievalConfigured: false,
  agentEnabled: true,
  assistantAccessMode: "REQUEST_APPROVAL",
};

const action = (overrides: Record<string, unknown> = {}) => ({
  id: "action-1",
  toolId: "gantt.task.create",
  title: "创建甘特任务",
  description: "新增一个 WBS 任务",
  riskLevel: "LOW",
  status: "PROPOSED",
  expiresAt: "2026-12-31T00:00:00.000Z",
  ...overrides,
});

const streamResponse = (payload: unknown) => {
  const bytes = new TextEncoder().encode(`${JSON.stringify({ type: "result", data: payload })}\n`);
  let sent = false;
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: bytes };
        },
      }),
    },
  };
};

const renderAssistant = async (messages: unknown[] = []) => {
  mocks.get.mockResolvedValue({ messages, runtime, suggestions: [] });
  const user = userEvent.setup();
  render(<ProjectAssistant currentProjectId="project-1" currentProjectName="测试项目" />);
  await user.click(await screen.findByRole("button", { name: "打开或移动佳佳" }));
  return { user, textarea: await screen.findByPlaceholderText("输入项目问题，Enter 发送，Shift+Enter 换行") };
};

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.put.mockReset();
  mocks.delete.mockReset();
  mocks.getToken.mockReturnValue("test-token");
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("ProjectAssistant IME guard", () => {
  it("does not send while the Chinese IME is composing and sends on a plain Enter", async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamResponse({
      answer: "已收到",
      source: "DATABASE",
      runtime,
      assistantMessage: { role: "assistant", content: "已收到", source: "DATABASE" },
      suggestions: [],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const { textarea } = await renderAssistant();
    fireEvent.change(textarea, { target: { value: "帮我看下当前进度" } });

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: false, keyCode: 13 });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/assistant/chat");
  });
});

describe("ProjectAssistant project data events", () => {
  it("dispatches merged scopes after an auto-executed stream result and keeps the todo event", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse({
      answer: "已完成",
      source: "AGENT",
      runtime,
      assistantMessage: {
        role: "assistant",
        content: "已完成",
        blocks: [
          { type: "action-result", action: action({ id: "a1", toolId: "gantt.task.create", status: "SUCCEEDED" }) },
          { type: "action-result", action: action({ id: "a2", toolId: "todo.create", status: "SUCCEEDED" }) },
          { type: "action-result", action: action({ id: "a3", toolId: "risk.delete", status: "FAILED" }) },
        ],
      },
      suggestions: [],
    })));
    const onDataChanged = vi.fn();
    const onTodoChanged = vi.fn();
    window.addEventListener(PROJECT_DATA_CHANGED_EVENT, onDataChanged);
    window.addEventListener(TODO_CHANGED_EVENT, onTodoChanged);
    try {
      const { user, textarea } = await renderAssistant();
      fireEvent.change(textarea, { target: { value: "新建一个任务和待办" } });
      textarea.focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(onDataChanged).toHaveBeenCalledTimes(1));
      const detail = (onDataChanged.mock.calls[0][0] as CustomEvent<ProjectDataChangedDetail>).detail;
      expect(detail).toMatchObject({
        projectId: "project-1",
        source: "assistant-auto",
      });
      expect(new Set(detail.scopes)).toEqual(new Set(["gantt", "todo"]));
      expect(onTodoChanged).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(PROJECT_DATA_CHANGED_EVENT, onDataChanged);
      window.removeEventListener(TODO_CHANGED_EVENT, onTodoChanged);
    }
  });

  it("dispatches assistant-confirm scopes when a proposed action is confirmed", async () => {
    mocks.post.mockResolvedValue({
      action: action({ toolId: "matter.create", status: "SUCCEEDED", result: { message: "事项已创建" } }),
    });
    const onDataChanged = vi.fn();
    const onTodoChanged = vi.fn();
    window.addEventListener(PROJECT_DATA_CHANGED_EVENT, onDataChanged);
    window.addEventListener(TODO_CHANGED_EVENT, onTodoChanged);
    try {
      await renderAssistant([{
        id: "message-1",
        role: "assistant",
        content: "请确认",
        blocks: [{ type: "action-proposal", action: action({ id: "action-proposal", toolId: "matter.create" }) }],
      }]);

      await userEvent.click(screen.getByRole("button", { name: "确认执行" }));
      await waitFor(() => expect(onDataChanged).toHaveBeenCalledTimes(1));
      const detail = (onDataChanged.mock.calls[0][0] as CustomEvent<ProjectDataChangedDetail>).detail;
      expect(detail).toMatchObject({
        projectId: "project-1",
        toolId: "matter.create",
        source: "assistant-confirm",
      });
      expect(detail.scopes).toEqual(["weekly-items"]);
      expect(mocks.post).toHaveBeenCalledWith("/api/assistant/actions/action-proposal/confirm");
      expect(onTodoChanged).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(PROJECT_DATA_CHANGED_EVENT, onDataChanged);
      window.removeEventListener(TODO_CHANGED_EVENT, onTodoChanged);
    }
  });
});
