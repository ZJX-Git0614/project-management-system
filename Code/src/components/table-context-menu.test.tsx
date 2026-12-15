import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TableContextMenu, useTableContextMenu } from "@/components/table-context-menu";

const originalInnerHeight = window.innerHeight;

afterEach(() => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
  vi.useRealTimers();
});

describe("TableContextMenu", () => {
  it("opens a submenu and invokes its selected action", async () => {
    const onClose = vi.fn();
    const onPaste = vi.fn();
    render(
      <TableContextMenu
        menu={{
          x: 20,
          y: 20,
          actions: [{
            label: "粘贴",
            children: [{ label: "粘贴到行下方", onSelect: onPaste }],
          }],
        }}
        onClose={onClose}
      />,
    );

    await userEvent.hover(screen.getByRole("menuitem", { name: "粘贴" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "粘贴到行下方" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPaste).toHaveBeenCalledTimes(1);
  });

  it.each([0, 2])("closes when pointer button %s is pressed outside", (button) => {
    const onClose = vi.fn();
    render(
      <TableContextMenu
        menu={{ x: 20, y: 20, actions: [{ label: "复制", onSelect: vi.fn() }] }}
        onClose={onClose}
      />,
    );

    fireEvent.pointerDown(document.body, { button });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps a submenu open while the pointer crosses into it", () => {
    vi.useFakeTimers();
    render(
      <TableContextMenu
        menu={{
          x: 20,
          y: 20,
          actions: [{ label: "插入", children: [{ label: "在下方插入", onSelect: vi.fn() }] }],
        }}
        onClose={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("menuitem", { name: "插入" });
    const anchor = trigger.parentElement!;
    fireEvent.mouseEnter(anchor);
    expect(screen.getByRole("menuitem", { name: "在下方插入" })).toBeInTheDocument();

    fireEvent.mouseLeave(anchor);
    expect(screen.getByRole("menuitem", { name: "在下方插入" })).toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByRole("menu", { name: "插入" }));

    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole("menuitem", { name: "在下方插入" })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("keeps the menu open while scrolling inside the menu or its submenu", () => {
    const onClose = vi.fn();
    render(
      <TableContextMenu
        menu={{
          x: 20,
          y: 20,
          actions: [{ label: "插入", children: [{ label: "在下方插入", onSelect: vi.fn() }] }],
        }}
        onClose={onClose}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "插入" }).parentElement!);
    const rootMenu = screen.getByRole("menu", { name: "表格操作菜单" });
    const submenu = screen.getByRole("menu", { name: "插入" });

    fireEvent.scroll(rootMenu);
    fireEvent.scroll(submenu);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.scroll(document);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("flips the submenu upward when there is not enough room below", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    render(
      <TableContextMenu
        menu={{
          x: 20,
          y: 580,
          actions: [{
            label: "粘贴",
            children: [
              { label: "粘贴到行上方", onSelect: vi.fn() },
              { label: "粘贴到行下方", onSelect: vi.fn() },
            ],
          }],
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "粘贴" }).parentElement!);
    const submenu = screen.getByRole("menu", { name: "粘贴" });
    expect(submenu).toHaveClass("gantt-context-submenu-align-up");
    expect(submenu).toHaveClass("bottom-0", "top-auto");
    expect(submenu).toHaveClass("max-h-[min(360px,calc(100vh-24px))]", "overflow-y-auto");
    expect(submenu.style.top).toBe("auto");
    expect(submenu.style.bottom).toBe("0px");
  });

  it("keeps the submenu downward aligned when there is enough room below", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    render(
      <TableContextMenu
        menu={{
          x: 20,
          y: 20,
          actions: [{ label: "插入", children: [{ label: "在下方插入", onSelect: vi.fn() }] }],
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "插入" }).parentElement!);
    expect(screen.getByRole("menu", { name: "插入" })).not.toHaveClass("gantt-context-submenu-align-up");
  });

  it("navigates menu items and submenus with the keyboard and restores focus on Escape", async () => {
    const onCopy = vi.fn();
    const onDelete = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>打开菜单</button>
          <TableContextMenu
            menu={open
              ? {
                  x: 20,
                  y: 20,
                  actions: [
                    { label: "复制", onSelect: onCopy },
                    {
                      label: "粘贴",
                      children: [
                        { label: "粘贴到行上方", onSelect: vi.fn() },
                        { label: "粘贴到行下方", onSelect: onDelete },
                      ],
                    },
                    { label: "删除", disabled: true, onSelect: vi.fn() },
                    { label: "新增", onSelect: vi.fn() },
                  ],
                }
              : null}
            onClose={() => setOpen(false)}
          />
        </>
      );
    }

    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "打开菜单" });
    await user.click(trigger);

    expect(screen.getByRole("menu", { name: "表格操作菜单" })).toBeInTheDocument();
    const pasteItem = screen.getByRole("menuitem", { name: "粘贴" });
    expect(pasteItem).toHaveAttribute("aria-haspopup", "menu");
    expect(pasteItem).toHaveAttribute("aria-expanded", "false");

    // 焦点尚未进入菜单时，第一次 ArrowDown 聚焦首个可用项。
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "复制" })).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(pasteItem).toHaveFocus();

    // 跳过 disabled 菜单项，循环回到可用项。
    fireEvent.keyDown(pasteItem, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "新增" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "复制" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "新增" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(pasteItem).toHaveFocus();

    // ArrowRight 展开二级菜单并聚焦首个子项。
    fireEvent.keyDown(pasteItem, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "粘贴到行上方" })).toHaveFocus());
    expect(pasteItem).toHaveAttribute("aria-expanded", "true");

    // ArrowLeft 收起二级菜单并把焦点还给触发项。
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "粘贴到行上方" }), { key: "ArrowLeft" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "粘贴" })).not.toBeInTheDocument());
    expect(pasteItem).toHaveFocus();

    // Enter 在父级菜单项上同样展开二级菜单。
    fireEvent.keyDown(pasteItem, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "粘贴到行上方" })).toHaveFocus());

    // Escape 关闭整个菜单并把焦点归还给打开菜单前的元素。
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "表格操作菜单" })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("uses the same openContextMenu pipeline for the row ellipsis trigger", async () => {
    function TriggerHarness() {
      const { menu, openContextMenuAt, closeContextMenu } = useTableContextMenu();
      return (
        <>
          <button
            type="button"
            data-testid="row-trigger"
            onClick={(event) => {
              event.currentTarget.getBoundingClientRect = () => ({
                x: 100, y: 200, left: 100, top: 200, right: 120, bottom: 220, width: 20, height: 20, toJSON: () => ({}),
              } as DOMRect);
              openContextMenuAt(event.currentTarget, [{ label: "编辑行", onSelect: vi.fn() }], { title: "行操作" });
            }}
          >
            ⋯
          </button>
          <TableContextMenu menu={menu} onClose={closeContextMenu} />
        </>
      );
    }

    const user = userEvent.setup();
    render(<TriggerHarness />);
    await user.click(screen.getByTestId("row-trigger"));

    const menu = screen.getByRole("menu", { name: "表格操作菜单" });
    expect(menu).toHaveStyle({ left: "106px", top: "226px" });
    expect(screen.getByText("行操作")).toBeInTheDocument();
  });
});
