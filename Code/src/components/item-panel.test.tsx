import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ItemPanel } from "@/components/item-panel";
import { ItemHealth, ItemPriority, ItemRiskStatus, ItemStatus } from "@/domain/enums";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  rowRenderCounts: new Map<string, number>(),
}));

vi.mock("@/lib/api-client", () => ({
  api: {
    get: mocks.get,
    post: mocks.post,
    put: mocks.put,
    delete: mocks.delete,
  },
}));

vi.mock("@/lib/use-permission", () => ({
  usePermission: () => ({ can: () => true }),
}));

vi.mock("@/components/confirm-provider", () => ({
  useConfirm: () => vi.fn().mockResolvedValue(true),
}));

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "user-1", displayName: "测试用户" } }),
}));

vi.mock("@/contexts/current-project-context", () => ({
  useCurrentProject: () => ({
    currentProjectId: "project-1",
    currentProject: { id: "project-1", name: "测试项目", code: "P1", status: "IN_PROGRESS" },
  }),
}));

// 保留真实菜单实现，只通过 TableRowMenuTrigger 统计每一行实际渲染次数。
vi.mock("@/components/table-context-menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/table-context-menu")>();
  return {
    ...actual,
    TableRowMenuTrigger: (props: Parameters<typeof actual.TableRowMenuTrigger>[0]) => {
      mocks.rowRenderCounts.set(props.label, (mocks.rowRenderCounts.get(props.label) ?? 0) + 1);
      return actual.TableRowMenuTrigger(props);
    },
  };
});

const makeItem = (index: number) => ({
  id: `item-${index}`,
  projectId: "project-1",
  matterCode: `M-${String(index).padStart(4, "0")}`,
  sortOrder: index + 1,
  title: `事项 ${index}`,
  description: `事项 ${index} 描述`,
  ganttTaskId: null,
  ganttTaskIds: [],
  taskName: "",
  linkedTasks: [],
  dueDate: "",
  status: ItemStatus.PENDING,
  owner: "测试用户",
  priority: ItemPriority.NORMAL,
  plannedStartDate: "",
  actualStartDate: "",
  plannedEndDate: "",
  actualEndDate: "",
  progress: 0,
  health: ItemHealth.UNKNOWN,
  issueAndAction: "",
  dependency: "",
  risk: "",
  riskStatus: ItemRiskStatus.NONE,
  remark: "",
  linkedRisks: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const rowTriggerLabel = (index: number) => `打开事项「事项 ${index}」操作菜单`;

const setupApi = (count: number) => {
  const items = Array.from({ length: count }, (_, index) => makeItem(index));
  mocks.get.mockImplementation((url: string) => {
    if (url.startsWith("/api/weekly-items")) return Promise.resolve(items);
    if (url === "/api/projects") {
      return Promise.resolve([{ id: "project-1", name: "测试项目", code: "P1", status: "IN_PROGRESS" }]);
    }
    return Promise.resolve([]);
  });
  mocks.put.mockImplementation((url: string, payload: Record<string, unknown>) => {
    const id = url.split("/").pop();
    const current = items.find((item) => item.id === id) ?? items[0];
    return Promise.resolve({ ...current, ...payload });
  });
  mocks.post.mockResolvedValue({ snapshotId: "snapshot-1" });
  return items;
};

const renderPanel = (count: number) => {
  setupApi(count);
  return render(
    <ItemPanel
      kind="monthly"
      apiPath="/api/weekly-items"
      title="月度事项"
      description="月度事项测试"
      dateRange={{ start: "", end: "" }}
      csvFilename="items"
      csvHeaders={["序号"]}
    />,
  );
};

const getRow = (container: HTMLElement, index: number) => {
  const row = container.querySelector<HTMLElement>(`[data-table-row-id="item-${index}"]`);
  if (!row) throw new Error(`row item-${index} not found`);
  return row;
};

const startEditingTitle = async (container: HTMLElement, index: number) => {
  const row = getRow(container, index);
  fireEvent.click(within(row).getByText(`事项 ${index}`));
  return screen.getByPlaceholderText("事项名称") as HTMLInputElement;
};

const snapshotCounts = () => new Map(mocks.rowRenderCounts);

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.put.mockReset();
  mocks.delete.mockReset();
  mocks.rowRenderCounts.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("ItemPanel row-level render isolation", () => {
  it("re-renders no non-edited rows while typing 20 characters into a 200-row table", async () => {
    const { container } = renderPanel(200);
    await waitFor(() => expect(mocks.rowRenderCounts.get(rowTriggerLabel(0))).toBe(1));

    const input = await startEditingTitle(container, 0);
    const afterEditStart = snapshotCounts();
    expect(afterEditStart.get(rowTriggerLabel(0))).toBeGreaterThan(1);

    let nextValue = "";
    for (let index = 0; index < 20; index += 1) {
      nextValue += "字";
      fireEvent.change(input, { target: { value: nextValue } });
    }

    // 键入 20 个字符期间：非编辑行新增渲染次数为 0（事实上所有行都未重渲染）。
    const afterTyping = snapshotCounts();
    for (let index = 1; index < 200; index += 1) {
      expect(afterTyping.get(rowTriggerLabel(index))).toBe(afterEditStart.get(rowTriggerLabel(index)));
    }
    expect(afterTyping.get(rowTriggerLabel(0))).toBe(afterEditStart.get(rowTriggerLabel(0)));

    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });

    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(
      "/api/weekly-items/item-0",
      expect.objectContaining({ title: "字".repeat(20) }),
    ));
    await waitFor(() => expect(screen.queryByPlaceholderText("事项名称")).not.toBeInTheDocument());

    // 提交后父级虽重渲染，非编辑行 props 稳定，仍为 0 次新增渲染。
    const afterCommit = snapshotCounts();
    for (let index = 1; index < 200; index += 1) {
      expect(afterCommit.get(rowTriggerLabel(index))).toBe(afterEditStart.get(rowTriggerLabel(index)));
    }
    expect(within(getRow(container, 1)).getByText("事项 1")).toBeInTheDocument();
  });

  it("does not submit on IME composing Enter and submits on a plain Enter", async () => {
    const { container } = renderPanel(3);
    await waitFor(() => expect(mocks.rowRenderCounts.get(rowTriggerLabel(0))).toBe(1));

    const input = await startEditingTitle(container, 0);
    fireEvent.change(input, { target: { value: "输入法候选词" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });

    expect(mocks.put).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("事项名称")).toBeInTheDocument();
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(
      "/api/weekly-items/item-0",
      expect.objectContaining({ title: "输入法候选词" }),
    ));
  });

  it("cancels inline editing on Escape without saving", async () => {
    const { container } = renderPanel(3);
    await waitFor(() => expect(mocks.rowRenderCounts.get(rowTriggerLabel(0))).toBe(1));

    const input = await startEditingTitle(container, 0);
    fireEvent.change(input, { target: { value: "不应保存" } });
    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() => expect(screen.queryByPlaceholderText("事项名称")).not.toBeInTheDocument());
    expect(mocks.put).not.toHaveBeenCalled();
    expect(within(getRow(container, 0)).getByText("事项 0")).toBeInTheDocument();
  });

  it("commits the latest buffered text when pointer-pressing outside the editing row", async () => {
    const { container } = renderPanel(3);
    await waitFor(() => expect(mocks.rowRenderCounts.get(rowTriggerLabel(0))).toBe(1));

    const input = await startEditingTitle(container, 0);
    fireEvent.change(input, { target: { value: "未失焦点击外部仍应保存" } });
    fireEvent.pointerDown(document.body);

    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(
      "/api/weekly-items/item-0",
      expect.objectContaining({ title: "未失焦点击外部仍应保存" }),
    ));
  });
});
