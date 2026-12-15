import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectBudgetPanel } from "@/components/project-budget-panel";
import { BudgetCategoryKind, ProjectStatus } from "@/domain/enums";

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
  usePermission: () => ({ can: () => true, canAny: () => true }),
}));

vi.mock("@/components/confirm-provider", () => ({
  useConfirm: () => vi.fn().mockResolvedValue(true),
}));

// 保留真实菜单实现，仅统计每个预算静态行触发器的渲染次数。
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

const category = {
  id: "cat-1",
  projectId: "project-1",
  name: "人力成本",
  kind: BudgetCategoryKind.MANPOWER,
  description: "",
  sortOrder: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const makeItem = (index: number) => ({
  id: `item-${index}`,
  projectId: "project-1",
  categoryId: "cat-1",
  sortOrder: index,
  title: "",
  groupName: `组 ${index}`,
  person: `人员 ${index}`,
  personMonths: 1,
  monthlyCostPerPerson: 10000,
  unitPrice: 0,
  sampleQuantity: 0,
  productionQuantity: 0,
  amount: 0,
  minRate: 0,
  maxRate: 0,
  defaultRate: 0,
  currentRate: 0,
  remark: `备注 ${index}`,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const triggerLabel = (index: number) => `打开预算条目「人员 ${index} · 组 ${index}」操作菜单`;

const setupApi = (count: number) => {
  const items = Array.from({ length: count }, (_, index) => makeItem(index));
  mocks.get.mockImplementation((url: string) => {
    if (url === "/api/projects/project-1/budget-categories") return Promise.resolve([category]);
    if (url === "/api/projects/project-1/budget-items") return Promise.resolve(items);
    return Promise.resolve([]);
  });
  mocks.post.mockResolvedValue({ snapshotId: "snapshot-1", createdAt: "2026-01-01T00:00:00.000Z" });
  mocks.put.mockImplementation((url: string, payload: Record<string, unknown>) => {
    const id = url.split("/").pop();
    const current = items.find((item) => item.id === id) ?? items[0];
    return Promise.resolve({ ...current, ...payload });
  });
  return items;
};

const renderBudget = (count: number) => {
  setupApi(count);
  const view = render(
    <ProjectBudgetPanel
      projectId="project-1"
      projectStatus={ProjectStatus.IN_PROGRESS}
      projectAmountWan={100}
    />,
  );
  return view;
};

const getRow = (container: HTMLElement, index: number) => {
  const row = container.querySelector<HTMLElement>(`[data-table-row-id="item-${index}"]`);
  if (!row) throw new Error(`budget row item-${index} not found`);
  return row;
};

const startEditingGroupName = async (container: HTMLElement, index: number) => {
  await waitFor(() => expect(mocks.rowRenderCounts.get(triggerLabel(index))).toBe(1));
  const row = getRow(container, index);
  fireEvent.click(within(row).getByText(`组 ${index}`));
  const input = screen.getByDisplayValue(`组 ${index}`) as HTMLInputElement;
  input.focus();
  return input;
};

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.put.mockReset();
  mocks.delete.mockReset();
  mocks.rowRenderCounts.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("ProjectBudgetPanel render isolation", () => {
  it("re-renders no non-edited rows while typing 20 characters into a 200-row budget table", async () => {
    const view = renderBudget(200);
    const input = await startEditingGroupName(view.container, 0);
    const afterEditStart = new Map(mocks.rowRenderCounts);
    expect(afterEditStart.get(triggerLabel(0))).toBeGreaterThan(1);

    let nextValue = "";
    for (let index = 0; index < 20; index += 1) {
      nextValue += "字";
      fireEvent.change(input, { target: { value: nextValue } });
    }

    // 键入 20 个字符期间：200 个预算行（含编辑行自身）均未重渲染。
    for (let index = 0; index < 200; index += 1) {
      expect(mocks.rowRenderCounts.get(triggerLabel(index))).toBe(afterEditStart.get(triggerLabel(index)));
    }

    // 父级因外部 prop 变化重渲染时：编辑行重渲染，199 个非编辑行由 React.memo 跳过。
    view.rerender(
      <ProjectBudgetPanel
        projectId="project-1"
        projectStatus={ProjectStatus.IN_PROGRESS}
        projectAmountWan={200}
      />,
    );
    const afterParentRerender = new Map(mocks.rowRenderCounts);
    for (let index = 1; index < 200; index += 1) {
      expect(afterParentRerender.get(triggerLabel(index))).toBe(afterEditStart.get(triggerLabel(index)));
    }
    expect(afterParentRerender.get(triggerLabel(0))).toBeGreaterThan(afterEditStart.get(triggerLabel(0))!);
  });
});

describe("ProjectBudgetPanel inline editing", () => {
  it("does not submit on IME composing Enter and saves the buffered text on a plain Enter", async () => {
    const { container } = renderBudget(3);
    const input = await startEditingGroupName(container, 0);
    fireEvent.change(input, { target: { value: "输入法候选组名" } });

    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(input).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });
    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(
      "/api/projects/project-1/budget-items/item-0",
      expect.objectContaining({ categoryId: "cat-1", groupName: "输入法候选组名" }),
    ));
  });

  it("cancels inline editing on Escape without saving", async () => {
    const { container } = renderBudget(3);
    const input = await startEditingGroupName(container, 0);
    fireEvent.change(input, { target: { value: "不应保存" } });
    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() => expect(screen.queryByDisplayValue("不应保存")).not.toBeInTheDocument());
    expect(mocks.put).not.toHaveBeenCalled();
    expect(within(getRow(container, 0)).getByText("组 0")).toBeInTheDocument();
  });

  it("saves the buffered text when pointer-pressing outside the editing row", async () => {
    const { container } = renderBudget(3);
    const input = await startEditingGroupName(container, 0);
    fireEvent.change(input, { target: { value: "未失焦点击外部仍应保存" } });
    fireEvent.pointerDown(document.body);

    await waitFor(() => expect(mocks.put).toHaveBeenCalledWith(
      "/api/projects/project-1/budget-items/item-0",
      expect.objectContaining({ groupName: "未失焦点击外部仍应保存" }),
    ));
  });
});
