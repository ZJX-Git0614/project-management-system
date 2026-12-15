"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Ellipsis } from "lucide-react";
import { isImeComposing } from "@/lib/keyboard-ime";
import { cn } from "@/lib/utils";

export interface TableContextMenuAction {
  label: string;
  onSelect?: () => void | Promise<void>;
  disabled?: boolean;
  destructive?: boolean;
  icon?: ReactNode;
  shortcut?: string;
  separatorBefore?: boolean;
  children?: TableContextMenuAction[];
}

interface ContextMenuState {
  x: number;
  y: number;
  actions: TableContextMenuAction[];
  title?: string;
  description?: string;
}

type ContextMenuPoint = { clientX: number; clientY: number };
type ContextMenuTrigger = React.MouseEvent<HTMLElement> | ContextMenuPoint;

const findMenuItemAnchor = (root: HTMLElement | null, label: string): HTMLElement | null => {
  if (!root) return null;
  return Array.from(root.querySelectorAll<HTMLElement>("[data-menu-item]"))
    .find((element) => element.dataset.menuItem === label) ?? null;
};

const findSubmenuElement = (root: HTMLElement | null, label: string): HTMLElement | null => {
  if (!root) return null;
  return Array.from(root.querySelectorAll<HTMLElement>("[data-submenu-label]"))
    .find((element) => element.dataset.submenuLabel === label) ?? null;
};

const getEnabledMenuItems = (menuElement: HTMLElement | null): HTMLButtonElement[] => {
  if (!menuElement) return [];
  return Array.from(menuElement.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .filter((item) => item.closest('[role="menu"]') === menuElement && !item.disabled);
};

const estimateSubmenuHeight = (action: TableContextMenuAction | undefined): number => {
  const children = action?.children ?? [];
  const separators = children.filter((child) => child.separatorBefore).length;
  return Math.min(360, children.length * 38 + 12 + separators * 11);
};

export const useTableContextMenu = () => {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  const openContextMenu = useCallback((
    event: ContextMenuTrigger,
    actions: TableContextMenuAction[],
    context?: { title?: string; description?: string },
  ) => {
    if ("preventDefault" in event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (actions.length === 0) {
      setMenu(null);
      return;
    }
    const menuWidth = 286;
    const menuHeight = Math.min(430, actions.length * 38 + (context?.title || context?.description ? 58 : 16));
    const offset = 6;
    setMenu({
      x: Math.max(8, Math.min(event.clientX + offset, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(event.clientY + offset, window.innerHeight - menuHeight - 8)),
      actions,
      ...context,
    });
  }, []);

  /**
   * 以触发按钮坐标打开与右键相同的菜单，供触屏 / 键盘用户点击行尾 `⋯` 使用。
   */
  const openContextMenuAt = useCallback((
    trigger: HTMLElement,
    actions: TableContextMenuAction[],
    context?: { title?: string; description?: string },
  ) => {
    const rect = trigger.getBoundingClientRect();
    openContextMenu({ clientX: rect.left, clientY: rect.bottom }, actions, context);
  }, [openContextMenu]);

  const closeContextMenu = useCallback(() => setMenu(null), []);

  return {
    menu,
    openContextMenu,
    openContextMenuAt,
    closeContextMenu,
  };
};

/**
 * 透明表格行尾的轻量 `⋯` 操作入口：仅在行悬停 / 行内聚焦时显示，
 * 不新增独立操作列，触屏设备上也保持可点。
 */
export const TableRowMenuTrigger = ({
  label,
  onOpen,
  className,
}: {
  label: string;
  onOpen: (trigger: HTMLButtonElement) => void;
  className?: string;
}) => (
  <button
    type="button"
    aria-label={label}
    aria-haspopup="menu"
    title="更多操作"
    data-slot="table-row-menu-trigger"
    className={cn(
      "inline-flex size-5 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 text-muted-foreground opacity-0 outline-none transition",
      "hover:bg-primary/10 hover:text-primary focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-primary/50",
      "group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
      className,
    )}
    onClick={(event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpen(event.currentTarget);
    }}
    onPointerDown={(event) => event.stopPropagation()}
    onContextMenu={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
  >
    <Ellipsis className="size-3.5" />
  </button>
);

export const TableContextMenu = ({
  menu,
  onClose,
}: {
  menu: ContextMenuState | null;
  onClose: () => void;
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const submenuFocusPendingRef = useRef(false);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const [submenuAlignUp, setSubmenuAlignUp] = useState(false);

  const cancelSubmenuClose = useCallback(() => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current);
      submenuCloseTimerRef.current = null;
    }
  }, []);

  const closeSubmenu = useCallback(() => {
    cancelSubmenuClose();
    submenuFocusPendingRef.current = false;
    setOpenSubmenu(null);
    setSubmenuAlignUp(false);
  }, [cancelSubmenuClose]);

  const computeSubmenuAlignUp = useCallback((label: string) => {
    if (typeof window === "undefined" || !menu) return false;
    const action = menu.actions.find((candidate) => candidate.label === label);
    const anchor = findMenuItemAnchor(menuRef.current, label);
    if (!action || !anchor) return false;
    const rect = anchor.getBoundingClientRect();
    // 布局尚未完成时（如 jsdom / 首帧）回退到菜单坐标 + 项相对偏移。
    const anchorTop = rect.height > 0 || rect.top > 0
      ? rect.top
      : menu.y + anchor.offsetTop;
    return anchorTop + estimateSubmenuHeight(action) > window.innerHeight - 12;
  }, [menu]);

  const showSubmenu = useCallback((label: string) => {
    cancelSubmenuClose();
    setOpenSubmenu(label);
    setSubmenuAlignUp(computeSubmenuAlignUp(label));
  }, [cancelSubmenuClose, computeSubmenuAlignUp]);

  const scheduleSubmenuClose = useCallback((label: string) => {
    cancelSubmenuClose();
    submenuCloseTimerRef.current = setTimeout(() => {
      // 键盘焦点仍在子菜单内时，不因指针移出而关闭。
      const submenu = findSubmenuElement(menuRef.current, label);
      const active = document.activeElement;
      if (submenu && active instanceof Node && submenu.contains(active)) {
        submenuCloseTimerRef.current = null;
        return;
      }
      setOpenSubmenu((current) => {
        if (current !== label) return current;
        setSubmenuAlignUp(false);
        return null;
      });
      submenuCloseTimerRef.current = null;
    }, 160);
  }, [cancelSubmenuClose]);

  useEffect(() => {
    cancelSubmenuClose();
    submenuFocusPendingRef.current = false;
    setOpenSubmenu(null);
    setSubmenuAlignUp(false);
    return cancelSubmenuClose;
  }, [menu, cancelSubmenuClose]);

  useEffect(() => {
    if (!menu) {
      previousFocusRef.current = null;
      return;
    }
    const active = document.activeElement;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;
  }, [menu]);

  useEffect(() => {
    if (!openSubmenu || !submenuFocusPendingRef.current) return;
    submenuFocusPendingRef.current = false;
    const submenu = findSubmenuElement(menuRef.current, openSubmenu);
    getEnabledMenuItems(submenu)[0]?.focus();
  }, [openSubmenu, submenuAlignUp]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };

    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return; // 允许菜单内部及二级子菜单自身滚动
      }
      onClose();
    };

    const moveFocus = (currentMenu: HTMLElement, direction: "next" | "previous" | "first" | "last") => {
      const items = getEnabledMenuItems(currentMenu);
      if (items.length === 0) return;
      const active = document.activeElement;
      const currentIndex = items.findIndex((item) => item === active);
      let nextIndex = 0;
      if (direction === "first") {
        nextIndex = 0;
      } else if (direction === "last") {
        nextIndex = items.length - 1;
      } else if (currentIndex === -1) {
        nextIndex = direction === "next" ? 0 : items.length - 1;
      } else {
        nextIndex = (currentIndex + (direction === "next" ? 1 : -1) + items.length) % items.length;
      }
      items[nextIndex]?.focus();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (!menuRef.current) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const focusedMenu = active?.closest<HTMLElement>('[role="menu"]') ?? null;
      const isInsideMenu = Boolean(focusedMenu && menuRef.current.contains(focusedMenu));
      const currentMenu = isInsideMenu && focusedMenu ? focusedMenu : menuRef.current;

      if (event.key === "Escape") {
        event.preventDefault();
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        onClose();
        if (target?.isConnected) target.focus();
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (isInsideMenu) {
          moveFocus(currentMenu, "next");
        } else {
          getEnabledMenuItems(menuRef.current)[0]?.focus();
        }
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (isInsideMenu) {
          moveFocus(currentMenu, "previous");
        } else {
          const items = getEnabledMenuItems(menuRef.current);
          items[items.length - 1]?.focus();
        }
        return;
      }

      if (!isInsideMenu) return;

      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        moveFocus(currentMenu, event.key === "Home" ? "first" : "last");
        return;
      }

      const focusedItem = active?.closest<HTMLButtonElement>('button[role="menuitem"]') ?? null;

      if (event.key === "ArrowRight") {
        if (!focusedItem || focusedItem.disabled || focusedItem.getAttribute("aria-haspopup") !== "menu") return;
        event.preventDefault();
        const label = focusedItem.dataset.menuItemLabel ?? "";
        if (!label) return;
        const existingSubmenu = findSubmenuElement(menuRef.current, label);
        if (existingSubmenu) {
          getEnabledMenuItems(existingSubmenu)[0]?.focus();
          return;
        }
        submenuFocusPendingRef.current = true;
        showSubmenu(label);
        return;
      }

      if (event.key === "ArrowLeft") {
        if (currentMenu === menuRef.current) return;
        event.preventDefault();
        const label = currentMenu.dataset.submenuLabel ?? "";
        const anchor = findMenuItemAnchor(menuRef.current, label);
        const trigger = anchor?.querySelector<HTMLButtonElement>(':scope > button[role="menuitem"]') ?? null;
        closeSubmenu();
        trigger?.focus();
        return;
      }

      if (event.key === "Enter") {
        if (!focusedItem || focusedItem.disabled) return;
        if (focusedItem.getAttribute("aria-haspopup") === "menu") {
          event.preventDefault();
          const label = focusedItem.dataset.menuItemLabel ?? "";
          if (!label) return;
          const existingSubmenu = findSubmenuElement(menuRef.current, label);
          if (existingSubmenu) {
            getEnabledMenuItems(existingSubmenu)[0]?.focus();
            return;
          }
          submenuFocusPendingRef.current = true;
          showSubmenu(label);
        }
        // 普通菜单项沿用浏览器原生 Enter -> click 行为触发 onSelect。
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [closeSubmenu, menu, onClose, showSubmenu]);

  if (!menu || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="表格操作菜单"
      className={cn(
        "gantt-context-menu fixed z-[130] rounded-md border border-border bg-card text-card-foreground shadow-[var(--app-shadow-popover)]",
        menu.x > window.innerWidth / 2 && "gantt-context-menu-open-left",
      )}
      style={{ left: menu.x, top: menu.y }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {(menu.title || menu.description) && (
        <div className="gantt-context-menu-header">
          {menu.title && <div className="truncate font-medium text-foreground">{menu.title}</div>}
          {menu.description && <div className="mt-0.5 truncate">{menu.description}</div>}
        </div>
      )}
      {menu.actions.map((action) => {
        const hasChildren = Boolean(action.children?.length);
        const submenuOpen = openSubmenu === action.label;
        return (
          <div
            key={action.label}
            data-menu-item={action.label}
            className={hasChildren ? "gantt-context-menu-submenu-anchor" : undefined}
            onMouseEnter={() => hasChildren && !action.disabled && showSubmenu(action.label)}
            onMouseLeave={() => hasChildren && scheduleSubmenuClose(action.label)}
          >
            {action.separatorBefore && <div className="gantt-context-menu-separator" />}
            <button
              type="button"
              role="menuitem"
              data-menu-item-label={action.label}
              aria-haspopup={hasChildren ? "menu" : undefined}
              aria-expanded={hasChildren ? submenuOpen : undefined}
              disabled={action.disabled}
              className={cn(
                "gantt-context-menu-item",
                action.destructive && "gantt-context-menu-item-danger",
              )}
              onClick={() => {
                if (hasChildren) {
                  if (submenuOpen) {
                    closeSubmenu();
                  } else {
                    showSubmenu(action.label);
                  }
                  return;
                }
                onClose();
                void action.onSelect?.();
              }}
            >
              {action.icon}
              <span>{action.label}</span>
              {action.shortcut && <kbd>{action.shortcut}</kbd>}
              {hasChildren && <ChevronRight className="ml-auto size-3.5" />}
            </button>
            {hasChildren && submenuOpen && (
              <div
                className={cn(
                  "gantt-context-submenu",
                  submenuAlignUp && "gantt-context-submenu-align-up bottom-0 top-auto max-h-[min(360px,calc(100vh-24px))] overflow-y-auto",
                )}
                style={submenuAlignUp
                  ? { top: "auto", bottom: 0, maxHeight: "min(360px, calc(100vh - 24px))", overflowY: "auto" }
                  : undefined}
                role="menu"
                data-submenu-label={action.label}
                aria-label={action.label}
                onMouseEnter={cancelSubmenuClose}
                onMouseLeave={() => scheduleSubmenuClose(action.label)}
              >
                {action.children!.map((child) => (
                  <div key={child.label}>
                    {child.separatorBefore && <div className="gantt-context-menu-separator" />}
                    <button
                      type="button"
                      role="menuitem"
                      data-menu-item-label={child.label}
                      disabled={child.disabled}
                      className={cn(
                        "gantt-context-menu-item",
                        child.destructive && "gantt-context-menu-item-danger",
                      )}
                      onClick={() => {
                        onClose();
                        void child.onSelect?.();
                      }}
                    >
                      {child.icon}
                      <span>{child.label}</span>
                      {child.shortcut && <kbd>{child.shortcut}</kbd>}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>,
    document.body,
  );
};
