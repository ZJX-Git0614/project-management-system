"use client";

import { createContext, memo, type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { ClipboardPaste, Copy, Pencil, Plus, Redo2, Scissors, Trash2, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableActionButton,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm } from "@/components/confirm-provider";
import { api } from "@/lib/api-client";
import { usePermission } from "@/lib/use-permission";
import { BudgetCategoryKind, ProjectStatus } from "@/domain/enums";
import type {
  ProjectBudgetCategory,
  ProjectBudgetItem,
} from "@/domain/models";
import {
  TableContextMenu,
  TableRowMenuTrigger,
  type TableContextMenuAction,
  useTableContextMenu,
} from "@/components/table-context-menu";
import { useSystemFeedback } from "@/components/system-feedback-provider";
import { isImeComposing } from "@/lib/keyboard-ime";
import { subscribeProjectDataChanged } from "@/lib/project-data-events";
import { cn } from "@/lib/utils";
import { useModuleHistory } from "@/lib/use-module-history";
import { useCommitOnOutsidePointer } from "@/lib/use-commit-on-outside-pointer";
import { InlineEditableInput } from "@/components/inline-editable-input";

interface ProjectBudgetPanelProps {
  projectId: string;
  projectStatus: ProjectStatus;
  projectAmountWan: number;
}

type CategoryWithMeta = ProjectBudgetCategory & {
  items: ProjectBudgetItem[];
};

type RunBudgetAction = <T>(label: string, targetIds: string[], action: () => Promise<T>) => Promise<T>;
const BudgetHistoryContext = createContext<RunBudgetAction>(async (_label, _targetIds, action) => action());
const BudgetEditingContext = createContext<(id: string, editing: boolean) => void>(() => {});

const handleBudgetRowKeyDown = (
  event: KeyboardEvent<HTMLElement>,
  cancel: () => void,
) => {
  if (isImeComposing(event)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    return;
  }
  if (event.key !== "Enter") return;
  if (event.target instanceof HTMLTextAreaElement && event.shiftKey) return;
  event.preventDefault();
  if (event.target instanceof HTMLElement) event.target.blur();
};

const handleBudgetRowBlur = (event: FocusEvent<HTMLElement>, submit: () => void | Promise<void>) => {
  const nextTarget = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
  if (nextTarget && event.currentTarget.contains(nextTarget)) return;
  void submit();
};

/** 把子表格的行内编辑状态上报给 ProjectBudgetPanel，用于延迟外部刷新。 */
const useBudgetInlineEditingReporter = (editing: boolean) => {
  const reportEditing = useContext(BudgetEditingContext);
  const reporterId = useId();
  useEffect(() => {
    reportEditing(reporterId, editing);
    return () => reportEditing(reporterId, false);
  }, [editing, reportEditing, reporterId]);
};

type BudgetClipboard = {
  projectId: string;
  categoryId: string;
  mode: "COPY" | "MOVE";
  itemId: string;
};

interface BudgetStructureResult {
  categoryId: string;
  createdItemIds: string[];
  movedItemIds: string[];
}

const useBudgetRowStructure = ({
  category,
  projectId,
  canCreate,
  canEdit,
  onChanged,
}: {
  category: CategoryWithMeta;
  projectId: string;
  canCreate: boolean;
  canEdit: boolean;
  onChanged: () => void | Promise<void>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [clipboard, setClipboard] = useState<BudgetClipboard | null>(null);

  useEffect(() => {
    setClipboard(null);
  }, [category.id, projectId]);

  const copyOrCut = (mode: BudgetClipboard["mode"], itemId: string) => {
    setClipboard({ projectId, categoryId: category.id, mode, itemId });
  };

  const performStructure = async (
    operation: "INSERT" | "COPY" | "MOVE",
    anchorItemId: string,
    position: "BEFORE" | "AFTER",
  ) => {
    const sourceItemIds = operation === "INSERT" ? [] : clipboard ? [clipboard.itemId] : [];
    if (operation !== "INSERT" && (!clipboard || clipboard.projectId !== projectId || clipboard.categoryId !== category.id)) return;
    if (operation === "MOVE" && sourceItemIds.includes(anchorItemId)) {
      notify("剪切的预算条目不能粘贴到自身，请选择其他目标行", "warning");
      return;
    }
    const label = operation === "INSERT" ? "插入预算条目" : operation === "COPY" ? "复制粘贴预算条目" : "剪切移动预算条目";
    const historyTargets = [...sourceItemIds];
    try {
      await runAction(label, historyTargets, async () => {
        const response = await api.post<BudgetStructureResult>(`/api/projects/${projectId}/budget-items/structure`, {
          operation,
          anchorItemId,
          position,
          sourceItemIds,
          count: 1,
        });
        historyTargets.push(...response.createdItemIds);
        return response;
      });
      if (operation === "MOVE") setClipboard(null);
      await onChanged();
    } catch (error) {
      notify(error instanceof Error ? error.message : `${label}失败`, "error");
    }
  };

  const actionsFor = (item: ProjectBudgetItem): TableContextMenuAction[] => [
    ...(canEdit ? [
      { label: "剪切", icon: <Scissors className="size-4" />, onSelect: () => copyOrCut("MOVE", item.id) },
      { label: "复制", icon: <Copy className="size-4" />, onSelect: () => copyOrCut("COPY", item.id) },
      {
        label: "粘贴",
        icon: <ClipboardPaste className="size-4" />,
        disabled: !clipboard || clipboard.categoryId !== category.id,
        children: [
          { label: "粘贴到行上方", disabled: clipboard?.mode === "MOVE" && clipboard.itemId === item.id, onSelect: () => performStructure(clipboard?.mode ?? "COPY", item.id, "BEFORE") },
          { label: "粘贴到行下方", disabled: clipboard?.mode === "MOVE" && clipboard.itemId === item.id, onSelect: () => performStructure(clipboard?.mode ?? "COPY", item.id, "AFTER") },
        ],
      },
    ] : []),
    ...(canCreate ? [{
      label: "插入",
      icon: <Plus className="size-4" />,
      separatorBefore: true,
      children: [
        { label: "在上方插入 1 条预算", onSelect: () => performStructure("INSERT", item.id, "BEFORE") },
        { label: "在下方插入 1 条预算", onSelect: () => performStructure("INSERT", item.id, "AFTER") },
      ],
    }] : []),
  ];

  return { actionsFor };
};

const formatAmount = (n: number | undefined | null) => {
  if (!Number.isFinite(n as number)) return "0";
  return (n as number).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
};
const formatPercent = (n: number | undefined | null) => {
  if (!Number.isFinite(n as number)) return "0%";
  return `${(n as number).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`;
};

const KIND_LABEL: Record<BudgetCategoryKind, string> = {
  [BudgetCategoryKind.MANPOWER]: "人力型",
  [BudgetCategoryKind.PURCHASE]: "采购型",
  [BudgetCategoryKind.OTHER]: "差旅型",
  [BudgetCategoryKind.RATE]: "费率型",
};

const KIND_BADGE_CLASS: Record<BudgetCategoryKind, string> = {
  [BudgetCategoryKind.MANPOWER]: "bg-blue-100 text-blue-700 border-blue-200",
  [BudgetCategoryKind.PURCHASE]: "bg-amber-100 text-amber-700 border-amber-200",
  [BudgetCategoryKind.OTHER]: "bg-amber-100 text-amber-700 border-amber-200",
  [BudgetCategoryKind.RATE]: "bg-violet-100 text-violet-700 border-violet-200",
};

const categorySubtotal = (cat: CategoryWithMeta): number =>
  cat.items.reduce((acc, it) => acc + calcItemSubtotal(cat.kind, it), 0);

const calcItemSubtotal = (kind: string, it: ProjectBudgetItem): number => {
  if (kind === "MANPOWER") return it.personMonths * it.monthlyCostPerPerson;
  if (kind === "PURCHASE") {
    return it.unitPrice * (it.sampleQuantity + it.productionQuantity);
  }
  if (kind === "OTHER") return it.amount;
  return 0;
};

const calcCategorySubtotal = (cat: CategoryWithMeta, contractAmount: number): number => {
  if (cat.kind === BudgetCategoryKind.RATE) {
    return cat.items.reduce((acc, it) => acc + contractAmount * ((it.currentRate ?? 0) / 100), 0);
  }
  return categorySubtotal(cat);
};

const budgetItemLabel = (item: ProjectBudgetItem) => item.title || [item.person, item.groupName].filter(Boolean).join(" · ") || "预算条目";
const budgetDeleteMessage = (item: ProjectBudgetItem) => {
  const target = budgetItemLabel(item);
  if (!item.linkedTasks?.length) return `确认删除「${target}」？`;
  const links = item.linkedTasks.map((task) => `${task.taskCode} · ${task.taskName}`).join("、");
  return `确认删除「${target}」？\n当前与以下 WBS 任务存在关联：${links}\n删除后这些任务将自动改为不关联状态；撤销删除可恢复关联。`;
};

// ================ 预算静态行（React.memo 渲染隔离） ================
type BudgetRowMouseEvent = ReactMouseEvent<HTMLTableRowElement>;

interface BudgetStaticRowActions {
  startEdit: (item: ProjectBudgetItem) => void;
  rowContextMenu: (item: ProjectBudgetItem, event: BudgetRowMouseEvent) => void;
  rowContextMenuAt: (item: ProjectBudgetItem, trigger: HTMLElement) => void;
}

/** 静态行使用稳定身份回调，内部在事件发生时读取最新实现，避免 React.memo 失效。 */
const useBudgetStaticActions = (build: () => BudgetStaticRowActions): BudgetStaticRowActions => {
  const latestRef = useRef<BudgetStaticRowActions>(undefined as unknown as BudgetStaticRowActions);
  useEffect(() => {
    latestRef.current = build();
  });
  return useMemo<BudgetStaticRowActions>(() => {
    const latest = () => latestRef.current;
    return {
      startEdit: (item) => latest().startEdit(item),
      rowContextMenu: (item, event) => latest().rowContextMenu(item, event),
      rowContextMenuAt: (item, trigger) => latest().rowContextMenuAt(item, trigger),
    };
  }, []);
};

const budgetSequenceCell = (
  item: ProjectBudgetItem,
  index: number,
  actions: BudgetStaticRowActions,
) => (
  <TableCell className="p-2 text-xs text-muted-foreground">
    <div className="flex items-center justify-between gap-1">
      <span>{index + 1}</span>
      <TableRowMenuTrigger
        label={`打开预算条目「${budgetItemLabel(item)}」操作菜单`}
        onOpen={(trigger) => actions.rowContextMenuAt(item, trigger)}
      />
    </div>
  </TableCell>
);

interface BudgetStaticRowProps {
  item: ProjectBudgetItem;
  index: number;
  canEdit: boolean;
  actions: BudgetStaticRowActions;
}

export const ManpowerStaticRow = memo(function ManpowerStaticRow({
  item,
  index,
  canEdit,
  actions,
}: BudgetStaticRowProps) {
  const subtotal = item.personMonths * item.monthlyCostPerPerson;
  return (
    <TableRow
      data-table-row-id={item.id}
      className="group"
      onContextMenu={(event) => actions.rowContextMenu(item, event)}
    >
      {budgetSequenceCell(item, index, actions)}
      <TableCell className="cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.groupName}
      </TableCell>
      <TableCell className="font-medium cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.person}
      </TableCell>
      <TableCell className="tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.personMonths}
      </TableCell>
      <TableCell className="tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {formatAmount(item.monthlyCostPerPerson)}
      </TableCell>
      <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
        {formatAmount(subtotal)}
      </TableCell>
      <TableCell className="cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.remark}
      </TableCell>
    </TableRow>
  );
});

export const PurchaseStaticRow = memo(function PurchaseStaticRow({
  item,
  index,
  canEdit,
  actions,
}: BudgetStaticRowProps) {
  const sample = item.unitPrice * item.sampleQuantity;
  const production = item.unitPrice * item.productionQuantity;
  return (
    <TableRow
      data-table-row-id={item.id}
      className="group"
      onContextMenu={(event) => actions.rowContextMenu(item, event)}
    >
      {budgetSequenceCell(item, index, actions)}
      <TableCell className="font-medium cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.title}
      </TableCell>
      <TableCell className="tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {formatAmount(item.unitPrice)}
      </TableCell>
      <TableCell className="tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.sampleQuantity}
      </TableCell>
      <TableCell className="p-2 text-right text-xs tabular-nums">{formatAmount(sample)}</TableCell>
      <TableCell className="tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.productionQuantity}
      </TableCell>
      <TableCell className="p-2 text-right text-xs tabular-nums">{formatAmount(production)}</TableCell>
      <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">{formatAmount(sample + production)}</TableCell>
      <TableCell className="cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.remark}
      </TableCell>
    </TableRow>
  );
});

export const OtherStaticRow = memo(function OtherStaticRow({
  item,
  index,
  canEdit,
  actions,
}: BudgetStaticRowProps) {
  return (
    <TableRow
      data-table-row-id={item.id}
      className="group"
      onContextMenu={(event) => actions.rowContextMenu(item, event)}
    >
      {budgetSequenceCell(item, index, actions)}
      <TableCell className="font-medium cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.title}
      </TableCell>
      <TableCell className="p-2 text-right text-xs font-semibold tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {formatAmount(item.amount)}
      </TableCell>
      <TableCell className="cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.remark}
      </TableCell>
    </TableRow>
  );
});

export const RateStaticRow = memo(function RateStaticRow({
  item,
  index,
  canEdit,
  actions,
}: BudgetStaticRowProps) {
  const outOfRange = item.currentRate < item.minRate || item.currentRate > item.maxRate;
  return (
    <TableRow
      data-table-row-id={item.id}
      className="group"
      onContextMenu={(event) => actions.rowContextMenu(item, event)}
    >
      {budgetSequenceCell(item, index, actions)}
      <TableCell className="font-medium cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.title}
      </TableCell>
      <TableCell className="text-right text-xs tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {formatPercent(item.minRate)}
      </TableCell>
      <TableCell className="text-right text-xs tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {formatPercent(item.maxRate)}
      </TableCell>
      <TableCell className="text-right text-xs font-semibold tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        <span className={outOfRange ? "text-red-600" : ""}>{formatPercent(item.currentRate)}</span>
        {outOfRange && <div className="text-[10px] text-red-600">超出建议范围</div>}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground cursor-pointer hover:bg-primary/5" onClick={() => canEdit && actions.startEdit(item)}>
        {item.remark || "-"}
      </TableCell>
    </TableRow>
  );
});

// ================ 主组件 ================
export const ProjectBudgetPanel = ({
  projectId,
  projectStatus,
  projectAmountWan,
}: ProjectBudgetPanelProps) => {
  const [categories, setCategories] = useState<CategoryWithMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const confirm = useConfirm();
  const { can } = usePermission();
  const { notify } = useSystemFeedback();
  const editingStateRef = useRef<Map<string, boolean>>(new Map());
  const pendingExternalRefreshRef = useRef(false);

  const readOnly =
    projectStatus === ProjectStatus.COMPLETED ||
    projectStatus === ProjectStatus.VOIDED;
  const canCreateItem = can("project-budget:create") && !readOnly;
  const canEditItem = can("project-budget:edit") && !readOnly;
  const canDeleteItem = can("project-budget:delete") && !readOnly;
  const canManageCategory = can("project-budget:category-manage") && !readOnly;

  const fetchAll = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    setLoadError(null);
    try {
      const [cats, items] = await Promise.all([
        api.get<ProjectBudgetCategory[]>(`/api/projects/${projectId}/budget-categories`),
        api.get<(ProjectBudgetItem & { category: { id: string; name: string; kind: string } | null })[]>(
          `/api/projects/${projectId}/budget-items`,
        ),
      ]);
      const merged: CategoryWithMeta[] = cats.map((c) => ({
        ...c,
        items: items
          .filter((i) => i.categoryId === c.id)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      }));
      setCategories(merged);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "加载预算失败");
      setCategories([]);
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void Promise.resolve().then(() => fetchAll());
  }, [fetchAll]);

  const {
    undo,
    redo,
    runWithHistory,
    clearHistory,
    undoEntry,
    redoEntry,
    historyBusy,
  } = useModuleHistory({
    projectId,
    module: "PROJECT_BUDGET",
    enabled: !readOnly,
    onRestored: () => fetchAll(false),
    onError: (errorTitle, message) => notify(`${errorTitle}\n${message}`, "error"),
    onWarning: (message) => notify(message, "warning"),
  });

  const applyExternalRefresh = useCallback(() => {
    // 助手写入后旧的快照撤销栈可能把最新数据覆盖回去，直接清空。
    clearHistory();
    void fetchAll(false);
  }, [clearHistory, fetchAll]);

  const reportEditing = useCallback((id: string, editing: boolean) => {
    if (editing) editingStateRef.current.set(id, true);
    else editingStateRef.current.delete(id);
    if (editingStateRef.current.size === 0 && pendingExternalRefreshRef.current) {
      pendingExternalRefreshRef.current = false;
      applyExternalRefresh();
    }
  }, [applyExternalRefresh]);

  // 佳佳助手写入预算 / 项目后静默刷新；行内编辑期间延迟到保存或取消后补刷。
  useEffect(() => subscribeProjectDataChanged(["budget", "project"], projectId, () => {
    if (editingStateRef.current.size > 0) {
      pendingExternalRefreshRef.current = true;
      clearHistory();
      return;
    }
    applyExternalRefresh();
  }), [applyExternalRefresh, clearHistory, projectId]);

  // RATE 分类：当前费率（currentRate）按"分类名 → 费率"映射；用于 KPI 计算
  // RATE 分类下约定只放 1 条档位条目，取第一条的 currentRate
  const findCurrentRate = (name: string): number => {
    const cat = categories.find(
      (c) => c.kind === BudgetCategoryKind.RATE && c.name === name,
    );
    if (!cat || cat.items.length === 0) return 0;
    return cat.items[0].currentRate ?? 0;
  };

  // 汇总计算
  const summary = useMemo(() => {
    const manpower = categories
      .filter((c) => c.kind === BudgetCategoryKind.MANPOWER)
      .reduce((acc, c) => acc + categorySubtotal(c), 0);
    const purchase = categories
      .filter((c) => c.kind === BudgetCategoryKind.PURCHASE)
      .reduce((acc, c) => acc + categorySubtotal(c), 0);
    const travel = categories
      .filter((c) => c.kind === BudgetCategoryKind.OTHER)
      .reduce((acc, c) => acc + categorySubtotal(c), 0);
    const directCost = manpower + purchase + travel;
    const overheadRate = findCurrentRate("公摊成本比例");
    const auditRate = findCurrentRate("审价扣除预留");
    const riskRate = findCurrentRate("风险成本预留");
    // 合同金额以「项目信息」中的 amountWan（万元）为准，自动换算为元
    const contract = (projectAmountWan || 0) * 10000;
    const overhead = contract * (overheadRate / 100);
    const auditDeduction = contract * (auditRate / 100);
    const riskReserve = contract * (riskRate / 100);
    const totalCost = directCost + overhead + auditDeduction + riskReserve;
    const profit = contract - totalCost;
    const profitRate = contract > 0 ? (profit / contract) * 100 : 0;
    return {
      manpower,
      purchase,
      travel,
      directCost,
      overhead,
      auditDeduction,
      riskReserve,
      totalCost,
      contract,
      profit,
      profitRate,
      overheadRate,
      auditDeductionRate: auditRate,
      riskReserveRate: riskRate,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, projectAmountWan]);

  if (loading) {
    return <div className="text-sm text-muted-foreground">加载中...</div>;
  }
  if (loadError) {
    return (
      <div className="space-y-2">
        <div className="text-sm text-destructive">加载预算失败：{loadError}</div>
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void fetchAll()}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <BudgetEditingContext.Provider value={reportEditing}>
    <BudgetHistoryContext.Provider value={runWithHistory}>
    <div className="space-y-4">
      <BudgetSummary
        summary={summary}
        historyControls={(canCreateItem || canEditItem || canDeleteItem || canManageCategory) ? (
          <div className="flex items-center gap-2" role="group" aria-label="撤销与重做">
            <Button type="button" size="icon" variant="outline" className="size-8" disabled={!undoEntry || historyBusy} onClick={() => void undo()} title={undoEntry ? `撤销：${undoEntry.label}` : "没有可撤销的操作"} aria-label="撤销">
              <Undo2 className="size-3.5" />
            </Button>
            <Button type="button" size="icon" variant="outline" className="size-8" disabled={!redoEntry || historyBusy} onClick={() => void redo()} title={redoEntry ? `重做：${redoEntry.label}` : "没有可重做的操作"} aria-label="重做">
              <Redo2 className="size-3.5" />
            </Button>
          </div>
        ) : null}
      />

      <CategoriesSection
        categories={categories}
        projectId={projectId}
        projectAmountWan={projectAmountWan}
        canCreateItem={canCreateItem}
        canEditItem={canEditItem}
        canDeleteItem={canDeleteItem}
        canManageCategory={canManageCategory}
        onChanged={() => fetchAll(false)}
        confirm={confirm}
      />
    </div>
    </BudgetHistoryContext.Provider>
    </BudgetEditingContext.Provider>
  );
};

// ================ 预算总览 ================
const BudgetSummary = ({
  summary,
  historyControls,
}: {
  summary: {
    manpower: number;
    purchase: number;
    travel: number;
    directCost: number;
    overhead: number;
    auditDeduction: number;
    riskReserve: number;
    totalCost: number;
    contract: number;
    profit: number;
    profitRate: number;
    overheadRate: number;
    auditDeductionRate: number;
    riskReserveRate: number;
  };
  historyControls?: React.ReactNode;
}) => {
  const kpis = [
    { label: "合同金额", value: formatAmount(summary.contract), tone: "text-foreground" },
    { label: "人力成本", value: formatAmount(summary.manpower), tone: "text-foreground/85" },
    { label: "采购成本", value: formatAmount(summary.purchase), tone: "text-foreground/85" },
    { label: "差旅成本", value: formatAmount(summary.travel), tone: "text-foreground/85" },
    { label: "公摊成本", value: formatAmount(summary.overhead), tone: "text-foreground/85" },
    { label: "审价扣除", value: formatAmount(summary.auditDeduction), tone: "text-foreground/85" },
    { label: "风险预留", value: formatAmount(summary.riskReserve), tone: "text-foreground/85" },
    { label: "成本总计", value: formatAmount(summary.totalCost), tone: "text-warning font-semibold" },
    { label: "预计利润", value: formatAmount(summary.profit), tone: summary.profit >= 0 ? "text-success font-semibold" : "text-destructive font-semibold" },
    { label: "利润率", value: formatPercent(summary.profitRate), tone: summary.profit >= 0 ? "text-success font-semibold" : "text-destructive font-semibold" },
  ];

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm">预算总览</CardTitle>
          {historyControls}
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-5">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-md border border-border bg-muted/20 px-3 py-2">
              <div className="text-[11px] text-muted-foreground">{k.label}</div>
              <div className={`text-base tabular-nums ${k.tone}`}>{k.value}</div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

const Field = ({
  label,
  required,
  full,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  full?: boolean;
  hint?: string;
  children: React.ReactNode;
}) => (
  <div className={full ? "md:col-span-2" : ""}>
    <label className="mb-1 flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
      <span>
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </span>
      {hint && <span className="text-[10px] text-muted-foreground/70">（{hint}）</span>}
    </label>
    {children}
  </div>
);

// ================ 分类区 ================
const CategoriesSection = ({
  categories,
  projectId,
  projectAmountWan,
  canCreateItem,
  canEditItem,
  canDeleteItem,
  canManageCategory,
  onChanged,
  confirm,
}: {
  categories: CategoryWithMeta[];
  projectId: string;
  projectAmountWan: number;
  canCreateItem: boolean;
  canEditItem: boolean;
  canDeleteItem: boolean;
  canManageCategory: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const displayCategories = useMemo(
    () => [
      ...categories.filter((cat) => cat.kind !== BudgetCategoryKind.RATE),
      ...categories.filter((cat) => cat.kind === BudgetCategoryKind.RATE),
    ],
    [categories],
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold">预算分类与明细</div>
        {canManageCategory && (
          <NewCategoryButton projectId={projectId} onCreated={onChanged} />
        )}
      </div>

      {categories.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-center text-xs text-muted-foreground">
            暂无预算分类，请点击「新增分类」开始建立预算结构
          </CardContent>
        </Card>
      ) : (
        displayCategories.map((cat) => (
          <CategoryCard
            key={cat.id}
            category={cat}
            projectId={projectId}
            projectAmountWan={projectAmountWan}
            canCreateItem={canCreateItem}
            canEditItem={canEditItem}
            canDeleteItem={canDeleteItem}
            canManageCategory={canManageCategory}
            onChanged={onChanged}
            confirm={confirm}
          />
        ))
      )}
    </div>
  );
};

const NewCategoryButton = ({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated: () => void | Promise<void>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<BudgetCategoryKind>(BudgetCategoryKind.MANPOWER);
  const [description, setDescription] = useState("");
  const [sortOrder, setSortOrder] = useState("0");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!name.trim()) {
      notify("分类名称不能为空", "warning");
      return;
    }
    setSubmitting(true);
    try {
      const targetIds: string[] = [];
      await runAction(`新增预算分类「${name.trim()}」`, targetIds, async () => {
        const created = await api.post<ProjectBudgetCategory>(`/api/projects/${projectId}/budget-categories`, {
          name: name.trim(),
          kind,
          description: description.trim(),
          sortOrder: Number(sortOrder) || 0,
        });
        targetIds.push(created.id);
      });
      setOpen(false);
      setName("");
      setKind(BudgetCategoryKind.MANPOWER);
      setDescription("");
      setSortOrder("0");
      await onCreated();
    } catch (e) {
      notify(e instanceof Error ? e.message : "新增分类失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setOpen(true)}>
        新增分类
      </Button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">新增预算分类</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field label="分类名称" required>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8 text-xs"
                  placeholder="如：硬件人力 / 软件人力 / 采购 / 差旅"
                  autoFocus
                />
              </Field>
              <Field label="分类类型" required>
                <Select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as BudgetCategoryKind)}
                  className="h-8 text-xs"
                >
                  <option value={BudgetCategoryKind.MANPOWER}>人力型（组别+人员+人月+人均月成本）</option>
                  <option value={BudgetCategoryKind.PURCHASE}>采购型（项目+单价+样机数+量产数）</option>
                  <option value={BudgetCategoryKind.OTHER}>差旅型（事项+金额）</option>
                  <option value={BudgetCategoryKind.RATE}>费率型（标题+建议上下限+当前使用，用于公摊/审价/风险等费率参数）</option>
                </Select>
              </Field>
              <Field label="排序">
                <Input
                  type="number"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                  className="h-8 text-xs tabular-nums"
                />
              </Field>
              <Field label="描述" full>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="h-8 text-xs"
                  placeholder="可选，描述分类用途"
                />
              </Field>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => setOpen(false)}
                  disabled={submitting}
                >
                  取消
                </Button>
                <Button size="sm" className="h-7 text-xs" onClick={handleSubmit} disabled={submitting}>
                  {submitting ? "保存中..." : "保存"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
};

const CategoryCard = ({
  category,
  projectId,
  projectAmountWan,
  canCreateItem,
  canEditItem,
  canDeleteItem,
  canManageCategory,
  onChanged,
  confirm,
}: {
  category: CategoryWithMeta;
  projectId: string;
  projectAmountWan: number;
  canCreateItem: boolean;
  canEditItem: boolean;
  canDeleteItem: boolean;
  canManageCategory: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [editOpen, setEditOpen] = useState(false);
  const subtotal = calcCategorySubtotal(category, (projectAmountWan || 0) * 10000);

  const handleDelete = async () => {
    if (!(await confirm(`确认删除分类「${category.name}」？下挂条目不会被自动删除，请先清理`))) return;
    try {
      await runAction(`删除预算分类「${category.name}」`, [category.id], () => (
        api.delete(`/api/projects/${projectId}/budget-categories/${category.id}`)
      ));
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除分类失败", "error");
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-sm">{category.name}</CardTitle>
            <span className={`rounded border px-1.5 py-0.5 text-[10px] ${KIND_BADGE_CLASS[category.kind as BudgetCategoryKind] ?? ""}`}>
              {KIND_LABEL[category.kind as BudgetCategoryKind] ?? category.kind}
            </span>
            {category.description && (
              <span className="text-[11px] text-muted-foreground">{category.description}</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right text-xs">
              <div className="text-[10px] text-muted-foreground">分类小计</div>
              <div className="font-semibold tabular-nums">{formatAmount(subtotal)}</div>
            </div>
            {canManageCategory && (
              <>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditOpen(true)}>
                  编辑分类
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs text-destructive"
                  onClick={handleDelete}
                >
                  删除分类
                </Button>
              </>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {category.kind === BudgetCategoryKind.MANPOWER && (
          <ManpowerTable
            category={category}
            projectId={projectId}
            canCreate={canCreateItem}
            canEdit={canEditItem}
            canDelete={canDeleteItem}
            onChanged={onChanged}
            confirm={confirm}
          />
        )}
        {category.kind === BudgetCategoryKind.PURCHASE && (
          <PurchaseTable
            category={category}
            projectId={projectId}
            canCreate={canCreateItem}
            canEdit={canEditItem}
            canDelete={canDeleteItem}
            onChanged={onChanged}
            confirm={confirm}
          />
        )}
        {category.kind === BudgetCategoryKind.OTHER && (
          <OtherTable
            category={category}
            projectId={projectId}
            canCreate={canCreateItem}
            canEdit={canEditItem}
            canDelete={canDeleteItem}
            onChanged={onChanged}
            confirm={confirm}
          />
        )}
        {category.kind === BudgetCategoryKind.RATE && (
          <RateTable
            category={category}
            projectId={projectId}
            canCreate={canCreateItem}
            canEdit={canEditItem}
            canDelete={canDeleteItem}
            onChanged={onChanged}
            confirm={confirm}
          />
        )}
      </CardContent>
      {editOpen && (
        <EditCategoryDialog
          category={category}
          projectId={projectId}
          onClose={() => setEditOpen(false)}
          onSaved={async () => {
            setEditOpen(false);
            await onChanged();
          }}
        />
      )}
    </Card>
  );
};

const EditCategoryDialog = ({
  category,
  projectId,
  onClose,
  onSaved,
}: {
  category: ProjectBudgetCategory;
  projectId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [name, setName] = useState(category.name);
  const [kind, setKind] = useState<BudgetCategoryKind>(category.kind as BudgetCategoryKind);
  const [description, setDescription] = useState(category.description);
  const [sortOrder, setSortOrder] = useState(String(category.sortOrder));
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!name.trim()) {
      notify("分类名称不能为空", "warning");
      return;
    }
    setSubmitting(true);
    try {
      await runAction(`编辑预算分类「${category.name}」`, [category.id], () => (
        api.put(`/api/projects/${projectId}/budget-categories/${category.id}`, {
          name: name.trim(),
          kind,
          description: description.trim(),
          sortOrder: Number(sortOrder) || 0,
        })
      ));
      await onSaved();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">编辑预算分类</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field label="分类名称" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-xs" autoFocus />
          </Field>
          <Field label="分类类型" required>
            <Select
              value={kind}
              onChange={(e) => setKind(e.target.value as BudgetCategoryKind)}
              className="h-8 text-xs"
            >
              <option value={BudgetCategoryKind.MANPOWER}>人力型</option>
              <option value={BudgetCategoryKind.PURCHASE}>采购型</option>
              <option value={BudgetCategoryKind.OTHER}>差旅型</option>
              <option value={BudgetCategoryKind.RATE}>费率型</option>
            </Select>
          </Field>
          <Field label="排序">
            <Input
              type="number"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
              className="h-8 text-xs tabular-nums"
            />
          </Field>
          <Field label="描述" full>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="h-8 text-xs"
            />
          </Field>
          <div className="text-[11px] text-muted-foreground">
            注：修改分类类型后，已有条目若字段不匹配将显示为空，但不会被删除。
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button size="sm" className="h-7 text-xs" onClick={handleSubmit} disabled={submitting}>
              {submitting ? "保存中..." : "保存"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

// ================ 人力型表 ================
type ManpowerDraft = {
  groupName: string;
  person: string;
  personMonths: number;
  monthlyCostPerPerson: number;
  remark: string;
};
const EMPTY_MP: ManpowerDraft = {
  groupName: "",
  person: "",
  personMonths: 0,
  monthlyCostPerPerson: 0,
  remark: "",
};

const ManpowerTable = ({
  category,
  projectId,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
  confirm,
}: {
  category: CategoryWithMeta;
  projectId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [newRow, setNewRow] = useState<ManpowerDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRow, setEditRow] = useState<ManpowerDraft | null>(null);
  useBudgetInlineEditingReporter(Boolean(newRow || editingId));
  const newRowRef = useRef<ManpowerDraft | null>(null);
  const editRowRef = useRef<ManpowerDraft | null>(null);
  const applyNewRow = (next: ManpowerDraft | null) => { newRowRef.current = next; setNewRow(next); };
  const applyEditRow = (next: ManpowerDraft | null) => { editRowRef.current = next; setEditRow(next); };
  type ManpowerTextField = "groupName" | "person" | "remark";
  const updateNewField = (field: ManpowerTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    setInvalidFields((prev) => prev.filter((name) => name !== field));
    applyNewRow({ ...current, [field]: value } as ManpowerDraft);
  };
  const previewNewField = (field: ManpowerTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    newRowRef.current = { ...current, [field]: value } as ManpowerDraft;
  };
  const updateEditField = (field: ManpowerTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    setInvalidFields((prev) => prev.filter((name) => name !== field));
    applyEditRow({ ...current, [field]: value } as ManpowerDraft);
  };
  const previewEditField = (field: ManpowerTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    editRowRef.current = { ...current, [field]: value } as ManpowerDraft;
  };
  const submittingRef = useRef(false);
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const { menu, openContextMenu, openContextMenuAt, closeContextMenu } = useTableContextMenu();
  const activeEditRowRef = useRef<HTMLTableRowElement>(null);
  const { actionsFor: structureActionsFor } = useBudgetRowStructure({
    category,
    projectId,
    canCreate,
    canEdit,
    onChanged,
  });

  const startCreate = () => {
    setInvalidFields([]);
    applyNewRow({ ...EMPTY_MP });
    setEditingId(null);
    applyEditRow(null);
  };
  const cancelCreate = () => {
    setInvalidFields([]);
    applyNewRow(null);
  };
  const startEdit = (it: ProjectBudgetItem) => {
    setInvalidFields([]);
    setEditingId(it.id);
    applyEditRow({
      groupName: it.groupName,
      person: it.person,
      personMonths: it.personMonths,
      monthlyCostPerPerson: it.monthlyCostPerPerson,
      remark: it.remark,
    });
    applyNewRow(null);
  };
  const cancelEdit = () => {
    setInvalidFields([]);
    setEditingId(null);
    applyEditRow(null);
  };

  const submitCreate = async () => {
    const currentNewRow = newRowRef.current;
    if (!currentNewRow || submittingRef.current) return;
    const errors = [!currentNewRow.groupName.trim() ? "groupName" : "", !currentNewRow.person.trim() ? "person" : ""].filter(Boolean);
    setInvalidFields(errors);
    if (errors.length > 0) return;
    submittingRef.current = true;
    try {
      const targetIds: string[] = [];
      await runAction(`新增预算条目「${currentNewRow.person}」`, targetIds, async () => {
        const created = await api.post<ProjectBudgetItem>(`/api/projects/${projectId}/budget-items`, {
          categoryId: category.id,
          ...currentNewRow,
        });
        targetIds.push(created.id);
      });
      applyNewRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  const submitEdit = async () => {
    const currentEditRow = editRowRef.current;
    if (!editingId || !currentEditRow || submittingRef.current) return;
    const errors = [!currentEditRow.groupName.trim() ? "groupName" : "", !currentEditRow.person.trim() ? "person" : ""].filter(Boolean);
    setInvalidFields(errors);
    if (errors.length > 0) return;
    submittingRef.current = true;
    try {
      await runAction(`编辑预算条目「${currentEditRow.person}」`, [editingId], () => (
        api.put(`/api/projects/${projectId}/budget-items/${editingId}`, {
          categoryId: category.id,
          ...currentEditRow,
        })
      ));
      setEditingId(null);
      applyEditRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  useCommitOnOutsidePointer(Boolean(newRow || editingId), activeEditRowRef, () => (
    newRow ? submitCreate() : submitEdit()
  ));

  const handleDelete = async (it: ProjectBudgetItem) => {
    if (!(await confirm(budgetDeleteMessage(it)))) return;
    try {
      await runAction(`删除预算条目「${budgetItemLabel(it)}」`, [it.id], () => (
        api.delete(`/api/projects/${projectId}/budget-items/${it.id}`)
      ));
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败", "error");
    }
  };

  const contextActions = (it?: ProjectBudgetItem): TableContextMenuAction[] => [
    ...(it ? structureActionsFor(it) : []),
    ...(it && canEdit
      ? [{ label: "编辑预算条目", icon: <Pencil className="size-3.5" />, separatorBefore: true, onSelect: () => startEdit(it) }]
      : []),
    ...(it && canDelete
      ? [{ label: "删除预算条目", icon: <Trash2 className="size-3.5" />, destructive: true, separatorBefore: true, onSelect: () => handleDelete(it) }]
      : []),
    ...(!it && canCreate
      ? [{ label: "新增预算条目", icon: <Plus className="size-3.5" />, onSelect: startCreate }]
      : []),
  ];

  const staticActions = useBudgetStaticActions(() => ({
    startEdit,
    rowContextMenu: (item, event) => openContextMenu(event, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
    rowContextMenuAt: (item, trigger) => openContextMenuAt(trigger, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
  }));

  return (
    <>
    <Table onContextMenu={(event) => openContextMenu(event, contextActions())}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[60px]">序号</TableHead>
          <TableHead className="w-[160px]">组别</TableHead>
          <TableHead>人员</TableHead>
          <TableHead className="w-[120px]">人月</TableHead>
          <TableHead className="w-[140px]">人均月成本</TableHead>
          <TableHead className="w-[140px] text-right">小计</TableHead>
          <TableHead>备注</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {newRow && (
          <TableRow ref={activeEditRowRef} className="bg-muted/30" onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelCreate)} onBlur={(event) => handleBudgetRowBlur(event, submitCreate)}>
            <TableCell className="p-2 text-xs text-muted-foreground">新</TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.groupName}
                onCommit={(value) => updateNewField("groupName", value)}
                onPreviewChange={(value) => previewNewField("groupName", value)}
                onCancel={cancelCreate}
                className={cn("h-7 text-xs", invalidFields.includes("groupName") && "border-destructive ring-1 ring-destructive/30")}
                autoFocus
                placeholder="组别"
              />
              {invalidFields.includes("groupName") && (
                <p className="mt-1 text-[11px] text-destructive">请填写组别</p>
              )}
            </TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.person}
                onCommit={(value) => updateNewField("person", value)}
                onPreviewChange={(value) => previewNewField("person", value)}
                onCancel={cancelCreate}
                className={cn("h-7 text-xs", invalidFields.includes("person") && "border-destructive ring-1 ring-destructive/30")}
                placeholder="人员"
              />
              {invalidFields.includes("person") && (
                <p className="mt-1 text-[11px] text-destructive">请填写人员</p>
              )}
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={0.1}
                value={newRow.personMonths}
                onChange={(e) => applyNewRow({ ...newRow, personMonths: Number(e.target.value) || 0 })}
                className="h-7 text-xs tabular-nums"
              />
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={1}
                value={newRow.monthlyCostPerPerson}
                onChange={(e) =>
                  applyNewRow({ ...newRow, monthlyCostPerPerson: Number(e.target.value) || 0 })
                }
                className="h-7 text-xs tabular-nums"
              />
            </TableCell>
            <TableCell className="p-2 text-right text-xs font-medium tabular-nums">
              {formatAmount(newRow.personMonths * newRow.monthlyCostPerPerson)}
            </TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.remark}
                onCommit={(value) => updateNewField("remark", value)}
                onPreviewChange={(value) => previewNewField("remark", value)}
                onCancel={cancelCreate}
                className="h-7 text-xs"
                placeholder="可选"
              />
            </TableCell>
          </TableRow>
        )}
        {category.items.map((it, idx) => {
          const isEditing = editingId === it.id && editRow;
          if (!isEditing) {
            return <ManpowerStaticRow key={it.id} item={it} index={idx} canEdit={canEdit} actions={staticActions} />;
          }
          const subtotal = it.personMonths * it.monthlyCostPerPerson;
          return (
            <TableRow key={it.id} ref={activeEditRowRef} data-table-row-id={it.id} className="group bg-muted/30" onContextMenu={(event) => openContextMenu(event, contextActions(it), { title: budgetItemLabel(it), description: category.name })} onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelEdit)} onBlur={(event) => handleBudgetRowBlur(event, submitEdit)}>
              <TableCell className="p-2 text-xs text-muted-foreground">
                <div className="flex items-center justify-between gap-1">
                  <span>{idx + 1}</span>
                  <TableRowMenuTrigger
                    label={`打开预算条目「${budgetItemLabel(it)}」操作菜单`}
                    onOpen={(trigger) => openContextMenuAt(trigger, contextActions(it), { title: budgetItemLabel(it), description: category.name })}
                  />
                </div>
              </TableCell>
              <TableCell className="p-2">
                <div>
                  <InlineEditableInput
                    value={editRow!.groupName}
                    onCommit={(value) => updateEditField("groupName", value)}
                    onPreviewChange={(value) => previewEditField("groupName", value)}
                    onCancel={cancelEdit}
                    className={cn("h-7 text-xs", invalidFields.includes("groupName") && "border-destructive ring-1 ring-destructive/30")}
                  />
                  {invalidFields.includes("groupName") && (
                    <p className="mt-1 text-[11px] text-destructive">请填写组别</p>
                  )}
                </div>
              </TableCell>
              <TableCell className="p-2 font-medium">
                <div>
                  <InlineEditableInput
                    value={editRow!.person}
                    onCommit={(value) => updateEditField("person", value)}
                    onPreviewChange={(value) => previewEditField("person", value)}
                    onCancel={cancelEdit}
                    className={cn("h-7 text-xs", invalidFields.includes("person") && "border-destructive ring-1 ring-destructive/30")}
                  />
                  {invalidFields.includes("person") && (
                    <p className="mt-1 text-[11px] text-destructive">请填写人员</p>
                  )}
                </div>
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={0.1}
                    value={editRow!.personMonths}
                    onChange={(e) =>
                      applyEditRow({ ...editRow!, personMonths: Number(e.target.value) || 0 })
                    }
                    className="h-7 text-xs tabular-nums"
                  />
                ) : (
                  it.personMonths
                )}
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={editRow!.monthlyCostPerPerson}
                    onChange={(e) =>
                      applyEditRow({
                        ...editRow!,
                        monthlyCostPerPerson: Number(e.target.value) || 0,
                      })
                    }
                    className="h-7 text-xs tabular-nums"
                  />
                ) : (
                  formatAmount(it.monthlyCostPerPerson)
                )}
              </TableCell>
              <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
                {formatAmount(isEditing ? editRow!.personMonths * editRow!.monthlyCostPerPerson : subtotal)}
              </TableCell>
              <TableCell className="p-2">
                <InlineEditableInput
                  value={editRow!.remark}
                  onCommit={(value) => updateEditField("remark", value)}
                  onPreviewChange={(value) => previewEditField("remark", value)}
                  onCancel={cancelEdit}
                  className="h-7 text-xs"
                />
              </TableCell>
            </TableRow>
          );
        })}
        {category.items.length === 0 && !newRow && (
          <TableRow>
            <TableCell colSpan={7} className="h-24 text-center text-xs text-muted-foreground">
              暂无条目，在表格中右击即可新增
            </TableCell>
          </TableRow>
        )}
        {(category.items.length > 0 || newRow) && (
          <TableRow className="bg-muted/50 font-semibold">
            <TableCell colSpan={5} className="p-2 text-xs text-muted-foreground">
              {category.items.length} 条
            </TableCell>
            <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
              {formatAmount(category.items.reduce((a, it) => a + it.personMonths * it.monthlyCostPerPerson, 0))}
            </TableCell>
            <TableCell className="p-2 text-right">
              {newRow && (
                <TableActionButton onClick={cancelCreate}>
                  取消新增
                </TableActionButton>
              )}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
    <TableContextMenu menu={menu} onClose={closeContextMenu} />
    </>
  );
};

// ================ 采购型表 ================
type PurchaseDraft = {
  title: string;
  unitPrice: number;
  sampleQuantity: number;
  productionQuantity: number;
  remark: string;
};
const EMPTY_PR: PurchaseDraft = {
  title: "",
  unitPrice: 0,
  sampleQuantity: 0,
  productionQuantity: 0,
  remark: "",
};

const PurchaseTable = ({
  category,
  projectId,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
  confirm,
}: {
  category: CategoryWithMeta;
  projectId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [newRow, setNewRow] = useState<PurchaseDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRow, setEditRow] = useState<PurchaseDraft | null>(null);
  useBudgetInlineEditingReporter(Boolean(newRow || editingId));
  const newRowRef = useRef<PurchaseDraft | null>(null);
  const editRowRef = useRef<PurchaseDraft | null>(null);
  const applyNewRow = (next: PurchaseDraft | null) => { newRowRef.current = next; setNewRow(next); };
  const applyEditRow = (next: PurchaseDraft | null) => { editRowRef.current = next; setEditRow(next); };
  type PurchaseTextField = "title" | "remark";
  const updateNewField = (field: PurchaseTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    if (field === "title") setTitleInvalid(false);
    applyNewRow({ ...current, [field]: value } as PurchaseDraft);
  };
  const previewNewField = (field: PurchaseTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    newRowRef.current = { ...current, [field]: value } as PurchaseDraft;
  };
  const updateEditField = (field: PurchaseTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    if (field === "title") setTitleInvalid(false);
    applyEditRow({ ...current, [field]: value } as PurchaseDraft);
  };
  const previewEditField = (field: PurchaseTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    editRowRef.current = { ...current, [field]: value } as PurchaseDraft;
  };
  const submittingRef = useRef(false);
  const [titleInvalid, setTitleInvalid] = useState(false);
  const { menu, openContextMenu, openContextMenuAt, closeContextMenu } = useTableContextMenu();
  const activeEditRowRef = useRef<HTMLTableRowElement>(null);
  const { actionsFor: structureActionsFor } = useBudgetRowStructure({
    category,
    projectId,
    canCreate,
    canEdit,
    onChanged,
  });

  const startCreate = () => {
    setTitleInvalid(false);
    applyNewRow({ ...EMPTY_PR });
    setEditingId(null);
    applyEditRow(null);
  };
  const cancelCreate = () => {
    setTitleInvalid(false);
    applyNewRow(null);
  };
  const startEdit = (it: ProjectBudgetItem) => {
    setTitleInvalid(false);
    setEditingId(it.id);
    applyEditRow({
      title: it.title,
      unitPrice: it.unitPrice,
      sampleQuantity: it.sampleQuantity,
      productionQuantity: it.productionQuantity,
      remark: it.remark,
    });
    applyNewRow(null);
  };
  const cancelEdit = () => {
    setTitleInvalid(false);
    setEditingId(null);
    applyEditRow(null);
  };

  const submitCreate = async () => {
    const currentNewRow = newRowRef.current;
    if (!currentNewRow || submittingRef.current) return;
    if (!currentNewRow.title.trim()) {
      setTitleInvalid(true);
      return;
    }
    submittingRef.current = true;
    try {
      const targetIds: string[] = [];
      await runAction(`新增预算条目「${currentNewRow.title}」`, targetIds, async () => {
        const created = await api.post<ProjectBudgetItem>(`/api/projects/${projectId}/budget-items`, {
          categoryId: category.id,
          ...currentNewRow,
        });
        targetIds.push(created.id);
      });
      applyNewRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  const submitEdit = async () => {
    const currentEditRow = editRowRef.current;
    if (!editingId || !currentEditRow || submittingRef.current) return;
    if (!currentEditRow.title.trim()) {
      setTitleInvalid(true);
      return;
    }
    submittingRef.current = true;
    try {
      await runAction(`编辑预算条目「${currentEditRow.title}」`, [editingId], () => (
        api.put(`/api/projects/${projectId}/budget-items/${editingId}`, {
          categoryId: category.id,
          ...currentEditRow,
        })
      ));
      setEditingId(null);
      applyEditRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  useCommitOnOutsidePointer(Boolean(newRow || editingId), activeEditRowRef, () => (
    newRow ? submitCreate() : submitEdit()
  ));

  const handleDelete = async (it: ProjectBudgetItem) => {
    if (!(await confirm(budgetDeleteMessage(it)))) return;
    try {
      await runAction(`删除预算条目「${budgetItemLabel(it)}」`, [it.id], () => (
        api.delete(`/api/projects/${projectId}/budget-items/${it.id}`)
      ));
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败", "error");
    }
  };

  const contextActions = (it?: ProjectBudgetItem): TableContextMenuAction[] => [
    ...(it ? structureActionsFor(it) : []),
    ...(it && canEdit
      ? [{ label: "编辑预算条目", icon: <Pencil className="size-3.5" />, separatorBefore: true, onSelect: () => startEdit(it) }]
      : []),
    ...(it && canDelete
      ? [{ label: "删除预算条目", icon: <Trash2 className="size-3.5" />, destructive: true, separatorBefore: true, onSelect: () => handleDelete(it) }]
      : []),
    ...(!it && canCreate
      ? [{ label: "新增预算条目", icon: <Plus className="size-3.5" />, onSelect: startCreate }]
      : []),
  ];

  const staticActions = useBudgetStaticActions(() => ({
    startEdit,
    rowContextMenu: (item, event) => openContextMenu(event, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
    rowContextMenuAt: (item, trigger) => openContextMenuAt(trigger, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
  }));

  return (
    <>
    <Table onContextMenu={(event) => openContextMenu(event, contextActions())}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[60px]">序号</TableHead>
          <TableHead>项目/物料名称</TableHead>
          <TableHead className="w-[120px]">单价</TableHead>
          <TableHead className="w-[100px]">样机数量</TableHead>
          <TableHead className="w-[120px] text-right">样机小计</TableHead>
          <TableHead className="w-[100px]">量产数量</TableHead>
          <TableHead className="w-[140px] text-right">量产小计</TableHead>
          <TableHead className="w-[140px] text-right">合计</TableHead>
          <TableHead>备注</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {newRow && (
          <TableRow ref={activeEditRowRef} className="bg-muted/30" onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelCreate)} onBlur={(event) => handleBudgetRowBlur(event, submitCreate)}>
            <TableCell className="p-2 text-xs text-muted-foreground">新</TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.title}
                onCommit={(value) => updateNewField("title", value)}
                onPreviewChange={(value) => previewNewField("title", value)}
                onCancel={cancelCreate}
                className={cn("h-7 text-xs", titleInvalid && "border-destructive ring-1 ring-destructive/30")}
                autoFocus
              />
              {titleInvalid && (
                <p className="mt-1 text-[11px] text-destructive">请填写项目或物料名称</p>
              )}
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={1}
                value={newRow.unitPrice}
                onChange={(e) => applyNewRow({ ...newRow, unitPrice: Number(e.target.value) || 0 })}
                className="h-7 text-xs tabular-nums"
              />
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={1}
                value={newRow.sampleQuantity}
                onChange={(e) => applyNewRow({ ...newRow, sampleQuantity: Number(e.target.value) || 0 })}
                className="h-7 text-xs tabular-nums"
              />
            </TableCell>
            <TableCell className="p-2 text-right text-xs tabular-nums">
              {formatAmount(newRow.unitPrice * newRow.sampleQuantity)}
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={1}
                value={newRow.productionQuantity}
                onChange={(e) => applyNewRow({ ...newRow, productionQuantity: Number(e.target.value) || 0 })}
                className="h-7 text-xs tabular-nums"
              />
            </TableCell>
            <TableCell className="p-2 text-right text-xs tabular-nums">
              {formatAmount(newRow.unitPrice * newRow.productionQuantity)}
            </TableCell>
            <TableCell className="p-2 text-right text-xs font-medium tabular-nums">
              {formatAmount(newRow.unitPrice * (newRow.sampleQuantity + newRow.productionQuantity))}
            </TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.remark}
                onCommit={(value) => updateNewField("remark", value)}
                onPreviewChange={(value) => previewNewField("remark", value)}
                onCancel={cancelCreate}
                className="h-7 text-xs"
                placeholder="可选"
              />
            </TableCell>
          </TableRow>
        )}
        {category.items.map((it, idx) => {
          const isEditing = editingId === it.id && editRow;
          if (!isEditing) {
            return <PurchaseStaticRow key={it.id} item={it} index={idx} canEdit={canEdit} actions={staticActions} />;
          }
          const sample = it.unitPrice * it.sampleQuantity;
          const production = it.unitPrice * it.productionQuantity;
          const total = sample + production;
          return (
            <TableRow key={it.id} ref={activeEditRowRef} data-table-row-id={it.id} className="group bg-muted/30" onContextMenu={(event) => openContextMenu(event, contextActions(it), { title: budgetItemLabel(it), description: category.name })} onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelEdit)} onBlur={(event) => handleBudgetRowBlur(event, submitEdit)}>
              <TableCell className="p-2 text-xs text-muted-foreground">
                <div className="flex items-center justify-between gap-1">
                  <span>{idx + 1}</span>
                  <TableRowMenuTrigger
                    label={`打开预算条目「${budgetItemLabel(it)}」操作菜单`}
                    onOpen={(trigger) => openContextMenuAt(trigger, contextActions(it), { title: budgetItemLabel(it), description: category.name })}
                  />
                </div>
              </TableCell>
              <TableCell className="p-2 font-medium">
                <div>
                  <InlineEditableInput
                    value={editRow!.title}
                    onCommit={(value) => updateEditField("title", value)}
                    onPreviewChange={(value) => previewEditField("title", value)}
                    onCancel={cancelEdit}
                    className={cn("h-7 text-xs", titleInvalid && "border-destructive ring-1 ring-destructive/30")}
                  />
                  {titleInvalid && (
                    <p className="mt-1 text-[11px] text-destructive">请填写项目或物料名称</p>
                  )}
                </div>
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={editRow!.unitPrice}
                    onChange={(e) => applyEditRow({ ...editRow!, unitPrice: Number(e.target.value) || 0 })}
                    className="h-7 text-xs tabular-nums"
                  />
                ) : (
                  formatAmount(it.unitPrice)
                )}
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={editRow!.sampleQuantity}
                    onChange={(e) =>
                      applyEditRow({ ...editRow!, sampleQuantity: Number(e.target.value) || 0 })
                    }
                    className="h-7 text-xs tabular-nums"
                  />
                ) : (
                  it.sampleQuantity
                )}
              </TableCell>
              <TableCell className="p-2 text-right text-xs tabular-nums">
                {formatAmount(isEditing ? editRow!.unitPrice * editRow!.sampleQuantity : sample)}
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={editRow!.productionQuantity}
                    onChange={(e) =>
                      applyEditRow({
                        ...editRow!,
                        productionQuantity: Number(e.target.value) || 0,
                      })
                    }
                    className="h-7 text-xs tabular-nums"
                  />
                ) : (
                  it.productionQuantity
                )}
              </TableCell>
              <TableCell className="p-2 text-right text-xs tabular-nums">
                {formatAmount(
                  isEditing ? editRow!.unitPrice * editRow!.productionQuantity : production,
                )}
              </TableCell>
              <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
                {formatAmount(
                  isEditing
                    ? editRow!.unitPrice * (editRow!.sampleQuantity + editRow!.productionQuantity)
                    : total,
                )}
              </TableCell>
              <TableCell className="p-2">
                <InlineEditableInput
                  value={editRow!.remark}
                  onCommit={(value) => updateEditField("remark", value)}
                  onPreviewChange={(value) => previewEditField("remark", value)}
                  onCancel={cancelEdit}
                  className="h-7 text-xs"
                />
              </TableCell>
            </TableRow>
          );
        })}
        {category.items.length === 0 && !newRow && (
          <TableRow>
            <TableCell colSpan={9} className="h-24 text-center text-xs text-muted-foreground">
              暂无条目，在表格中右击即可新增
            </TableCell>
          </TableRow>
        )}
        {(category.items.length > 0 || newRow) && (
          <TableRow className="bg-muted/50 font-semibold">
            <TableCell colSpan={4} className="p-2 text-xs text-muted-foreground">
              {category.items.length} 条
            </TableCell>
            <TableCell className="p-2 text-right text-xs tabular-nums">
              {formatAmount(category.items.reduce((a, it) => a + it.unitPrice * it.sampleQuantity, 0))}
            </TableCell>
            <TableCell className="p-2"></TableCell>
            <TableCell className="p-2 text-right text-xs tabular-nums">
              {formatAmount(category.items.reduce((a, it) => a + it.unitPrice * it.productionQuantity, 0))}
            </TableCell>
            <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
              {formatAmount(category.items.reduce((a, it) => a + it.unitPrice * (it.sampleQuantity + it.productionQuantity), 0))}
            </TableCell>
            <TableCell className="p-2 text-right">
              {newRow && (
                <TableActionButton onClick={cancelCreate}>
                  取消新增
                </TableActionButton>
              )}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
    <TableContextMenu menu={menu} onClose={closeContextMenu} />
    </>
  );
};

// ================ 差旅型表 ================
type OtherDraft = {
  title: string;
  amount: number;
  remark: string;
};
const EMPTY_OT: OtherDraft = { title: "", amount: 0, remark: "" };

const OtherTable = ({
  category,
  projectId,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
  confirm,
}: {
  category: CategoryWithMeta;
  projectId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [newRow, setNewRow] = useState<OtherDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRow, setEditRow] = useState<OtherDraft | null>(null);
  useBudgetInlineEditingReporter(Boolean(newRow || editingId));
  const newRowRef = useRef<OtherDraft | null>(null);
  const editRowRef = useRef<OtherDraft | null>(null);
  const applyNewRow = (next: OtherDraft | null) => { newRowRef.current = next; setNewRow(next); };
  const applyEditRow = (next: OtherDraft | null) => { editRowRef.current = next; setEditRow(next); };
  type OtherTextField = "title" | "remark";
  const updateNewField = (field: OtherTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    if (field === "title") setTitleInvalid(false);
    applyNewRow({ ...current, [field]: value } as OtherDraft);
  };
  const previewNewField = (field: OtherTextField, value: string) => {
    const current = newRowRef.current;
    if (!current) return;
    newRowRef.current = { ...current, [field]: value } as OtherDraft;
  };
  const updateEditField = (field: OtherTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    if (field === "title") setTitleInvalid(false);
    applyEditRow({ ...current, [field]: value } as OtherDraft);
  };
  const previewEditField = (field: OtherTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    editRowRef.current = { ...current, [field]: value } as OtherDraft;
  };
  const submittingRef = useRef(false);
  const [titleInvalid, setTitleInvalid] = useState(false);
  const { menu, openContextMenu, openContextMenuAt, closeContextMenu } = useTableContextMenu();
  const activeEditRowRef = useRef<HTMLTableRowElement>(null);
  const { actionsFor: structureActionsFor } = useBudgetRowStructure({
    category,
    projectId,
    canCreate,
    canEdit,
    onChanged,
  });

  const startCreate = () => {
    setTitleInvalid(false);
    applyNewRow({ ...EMPTY_OT });
    setEditingId(null);
    applyEditRow(null);
  };
  const cancelCreate = () => {
    setTitleInvalid(false);
    applyNewRow(null);
  };
  const startEdit = (it: ProjectBudgetItem) => {
    setTitleInvalid(false);
    setEditingId(it.id);
    applyEditRow({ title: it.title, amount: it.amount, remark: it.remark });
    applyNewRow(null);
  };
  const cancelEdit = () => {
    setTitleInvalid(false);
    setEditingId(null);
    applyEditRow(null);
  };

  const submitCreate = async () => {
    const currentNewRow = newRowRef.current;
    if (!currentNewRow || submittingRef.current) return;
    if (!currentNewRow.title.trim()) {
      setTitleInvalid(true);
      return;
    }
    submittingRef.current = true;
    try {
      const targetIds: string[] = [];
      await runAction(`新增预算条目「${currentNewRow.title}」`, targetIds, async () => {
        const created = await api.post<ProjectBudgetItem>(`/api/projects/${projectId}/budget-items`, {
          categoryId: category.id,
          ...currentNewRow,
        });
        targetIds.push(created.id);
      });
      applyNewRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  const submitEdit = async () => {
    const currentEditRow = editRowRef.current;
    if (!editingId || !currentEditRow || submittingRef.current) return;
    if (!currentEditRow.title.trim()) {
      setTitleInvalid(true);
      return;
    }
    submittingRef.current = true;
    try {
      await runAction(`编辑预算条目「${currentEditRow.title}」`, [editingId], () => (
        api.put(`/api/projects/${projectId}/budget-items/${editingId}`, {
          categoryId: category.id,
          ...currentEditRow,
        })
      ));
      setEditingId(null);
      applyEditRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  useCommitOnOutsidePointer(Boolean(newRow || editingId), activeEditRowRef, () => (
    newRow ? submitCreate() : submitEdit()
  ));

  const handleDelete = async (it: ProjectBudgetItem) => {
    if (!(await confirm(budgetDeleteMessage(it)))) return;
    try {
      await runAction(`删除预算条目「${budgetItemLabel(it)}」`, [it.id], () => (
        api.delete(`/api/projects/${projectId}/budget-items/${it.id}`)
      ));
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败", "error");
    }
  };

  const contextActions = (it?: ProjectBudgetItem): TableContextMenuAction[] => [
    ...(it ? structureActionsFor(it) : []),
    ...(it && canEdit
      ? [{ label: "编辑预算条目", icon: <Pencil className="size-3.5" />, separatorBefore: true, onSelect: () => startEdit(it) }]
      : []),
    ...(it && canDelete
      ? [{ label: "删除预算条目", icon: <Trash2 className="size-3.5" />, destructive: true, separatorBefore: true, onSelect: () => handleDelete(it) }]
      : []),
    ...(!it && canCreate
      ? [{ label: "新增预算条目", icon: <Plus className="size-3.5" />, onSelect: startCreate }]
      : []),
  ];

  const staticActions = useBudgetStaticActions(() => ({
    startEdit,
    rowContextMenu: (item, event) => openContextMenu(event, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
    rowContextMenuAt: (item, trigger) => openContextMenuAt(trigger, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
  }));

  return (
    <>
    <Table onContextMenu={(event) => openContextMenu(event, contextActions())}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[60px]">序号</TableHead>
          <TableHead>差旅事项</TableHead>
          <TableHead className="w-[180px] text-right">金额</TableHead>
          <TableHead>备注</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {newRow && (
          <TableRow ref={activeEditRowRef} className="bg-muted/30" onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelCreate)} onBlur={(event) => handleBudgetRowBlur(event, submitCreate)}>
            <TableCell className="p-2 text-xs text-muted-foreground">新</TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.title}
                onCommit={(value) => updateNewField("title", value)}
                onPreviewChange={(value) => previewNewField("title", value)}
                onCancel={cancelCreate}
                className={cn("h-7 text-xs", titleInvalid && "border-destructive ring-1 ring-destructive/30")}
                autoFocus
                placeholder="差旅事项"
              />
              {titleInvalid && (
                <p className="mt-1 text-[11px] text-destructive">请填写差旅事项</p>
              )}
            </TableCell>
            <TableCell className="p-2">
              <Input
                type="number"
                min={0}
                step={1}
                value={newRow.amount}
                onChange={(e) => applyNewRow({ ...newRow, amount: Number(e.target.value) || 0 })}
                className="h-7 text-xs tabular-nums text-right"
              />
            </TableCell>
            <TableCell className="p-2">
              <InlineEditableInput
                value={newRow.remark}
                onCommit={(value) => updateNewField("remark", value)}
                onPreviewChange={(value) => previewNewField("remark", value)}
                onCancel={cancelCreate}
                className="h-7 text-xs"
                placeholder="可选"
              />
            </TableCell>
          </TableRow>
        )}
        {category.items.map((it, idx) => {
          const isEditing = editingId === it.id && editRow;
          if (!isEditing) {
            return <OtherStaticRow key={it.id} item={it} index={idx} canEdit={canEdit} actions={staticActions} />;
          }
          return (
            <TableRow key={it.id} ref={activeEditRowRef} data-table-row-id={it.id} className="group bg-muted/30" onContextMenu={(event) => openContextMenu(event, contextActions(it), { title: budgetItemLabel(it), description: category.name })} onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelEdit)} onBlur={(event) => handleBudgetRowBlur(event, submitEdit)}>
              <TableCell className="p-2 text-xs text-muted-foreground">
                <div className="flex items-center justify-between gap-1">
                  <span>{idx + 1}</span>
                  <TableRowMenuTrigger
                    label={`打开预算条目「${budgetItemLabel(it)}」操作菜单`}
                    onOpen={(trigger) => openContextMenuAt(trigger, contextActions(it), { title: budgetItemLabel(it), description: category.name })}
                  />
                </div>
              </TableCell>
              <TableCell className="p-2 font-medium">
                <div>
                  <InlineEditableInput
                    value={editRow!.title}
                    onCommit={(value) => updateEditField("title", value)}
                    onPreviewChange={(value) => previewEditField("title", value)}
                    onCancel={cancelEdit}
                    className={cn("h-7 text-xs", titleInvalid && "border-destructive ring-1 ring-destructive/30")}
                  />
                  {titleInvalid && (
                    <p className="mt-1 text-[11px] text-destructive">请填写差旅事项</p>
                  )}
                </div>
              </TableCell>
              <TableCell className="p-2 text-right text-xs font-semibold tabular-nums cursor-pointer hover:bg-primary/5" onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={editRow!.amount}
                    onChange={(e) => applyEditRow({ ...editRow!, amount: Number(e.target.value) || 0 })}
                    className="h-7 text-xs tabular-nums text-right"
                  />
                ) : (
                  formatAmount(it.amount)
                )}
              </TableCell>
              <TableCell className="p-2">
                <InlineEditableInput
                  value={editRow!.remark}
                  onCommit={(value) => updateEditField("remark", value)}
                  onPreviewChange={(value) => previewEditField("remark", value)}
                  onCancel={cancelEdit}
                  className="h-7 text-xs"
                />
              </TableCell>
            </TableRow>
          );
        })}
        {category.items.length === 0 && !newRow && (
          <TableRow>
            <TableCell colSpan={4} className="h-24 text-center text-xs text-muted-foreground">
              暂无差旅事项，在表格中右击即可新增
            </TableCell>
          </TableRow>
        )}
        {(category.items.length > 0 || newRow) && (
          <TableRow className="bg-muted/50 font-semibold">
            <TableCell colSpan={2} className="p-2 text-xs text-muted-foreground">
              {category.items.length} 项
            </TableCell>
            <TableCell className="p-2 text-right text-xs font-semibold tabular-nums">
              {formatAmount(category.items.reduce((a, it) => a + it.amount, 0))}
            </TableCell>
            <TableCell className="p-2 text-right">
              {newRow && (
                <TableActionButton onClick={cancelCreate}>
                  取消新增
                </TableActionButton>
              )}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
    <TableContextMenu menu={menu} onClose={closeContextMenu} />
    </>
  );
};

// ================ 费率型表 ================
type RateDraft = {
  title: string;
  minRate: number;
  maxRate: number;
  currentRate: number;
  remark: string;
};
const RateTable = ({
  category,
  projectId,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
  confirm,
}: {
  category: CategoryWithMeta;
  projectId: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
  confirm: (msg: string) => Promise<boolean>;
}) => {
  const runAction = useContext(BudgetHistoryContext);
  const { notify } = useSystemFeedback();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRow, setEditRow] = useState<RateDraft | null>(null);
  useBudgetInlineEditingReporter(Boolean(editingId));
  const editRowRef = useRef<RateDraft | null>(null);
  const applyEditRow = (next: RateDraft | null) => { editRowRef.current = next; setEditRow(next); };
  type RateTextField = "title" | "remark";
  const updateEditField = (field: RateTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    if (field === "title") setInvalidFields((prev) => prev.filter((name) => name !== "title"));
    applyEditRow({ ...current, [field]: value } as RateDraft);
  };
  const previewEditField = (field: RateTextField, value: string) => {
    const current = editRowRef.current;
    if (!current) return;
    editRowRef.current = { ...current, [field]: value } as RateDraft;
  };
  const submittingRef = useRef(false);
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const { menu, openContextMenu, openContextMenuAt, closeContextMenu } = useTableContextMenu();
  const activeEditRowRef = useRef<HTMLTableRowElement>(null);
  const { actionsFor: structureActionsFor } = useBudgetRowStructure({
    category,
    projectId,
    canCreate,
    canEdit,
    onChanged,
  });

  const startEdit = (it: ProjectBudgetItem) => {
    setInvalidFields([]);
    setEditingId(it.id);
    applyEditRow({
      title: it.title,
      minRate: it.minRate,
      maxRate: it.maxRate,
      currentRate: it.currentRate,
      remark: it.remark,
    });
  };
  const cancelEdit = () => {
    setInvalidFields([]);
    setEditingId(null);
    applyEditRow(null);
  };

  const submitEdit = async () => {
    const currentEditRow = editRowRef.current;
    if (!editingId || !currentEditRow || submittingRef.current) return;
    if (!currentEditRow.title.trim()) {
      setInvalidFields(["title"]);
      return;
    }
    if (currentEditRow.minRate > currentEditRow.maxRate) {
      setInvalidFields(["minRate", "maxRate"]);
      return;
    }
    submittingRef.current = true;
    try {
      await runAction(`编辑费率「${currentEditRow.title}」`, [editingId], () => (
        api.put(`/api/projects/${projectId}/budget-items/${editingId}`, {
          categoryId: category.id,
          ...currentEditRow,
        })
      ));
      setEditingId(null);
      applyEditRow(null);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      submittingRef.current = false;
    }
  };

  useCommitOnOutsidePointer(Boolean(editingId), activeEditRowRef, submitEdit);

  const handleDelete = async (it: ProjectBudgetItem) => {
    if (!(await confirm(budgetDeleteMessage(it)))) return;
    try {
      await runAction(`删除费率「${budgetItemLabel(it)}」`, [it.id], () => (
        api.delete(`/api/projects/${projectId}/budget-items/${it.id}`)
      ));
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败", "error");
    }
  };

  const contextActions = (it?: ProjectBudgetItem): TableContextMenuAction[] => it
    ? [
        ...structureActionsFor(it),
        ...(canEdit ? [{ label: "编辑费率", icon: <Pencil className="size-3.5" />, separatorBefore: true, onSelect: () => startEdit(it) }] : []),
        ...(canDelete ? [{ label: "删除费率", icon: <Trash2 className="size-3.5" />, destructive: true, separatorBefore: true, onSelect: () => handleDelete(it) }] : []),
      ]
    : [];

  const staticActions = useBudgetStaticActions(() => ({
    startEdit,
    rowContextMenu: (item, event) => openContextMenu(event, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
    rowContextMenuAt: (item, trigger) => openContextMenuAt(trigger, contextActions(item), { title: budgetItemLabel(item), description: category.name }),
  }));

  return (
    <>
    <Table className="table-fixed" onContextMenu={(event) => openContextMenu(event, contextActions())}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[60px]">序号</TableHead>
          <TableHead className="w-[220px]">费率名称</TableHead>
          <TableHead className="w-[140px] text-right">建议下限</TableHead>
          <TableHead className="w-[140px] text-right">建议上限</TableHead>
          <TableHead className="w-[140px] text-right">当前使用</TableHead>
          <TableHead>备注</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {category.items.map((it, idx) => {
          const isEditing = editingId === it.id && editRow;
          if (!isEditing) {
            return <RateStaticRow key={it.id} item={it} index={idx} canEdit={canEdit} actions={staticActions} />;
          }
          const outOfRange = it.currentRate < it.minRate || it.currentRate > it.maxRate;
          return (
            <TableRow key={it.id} ref={activeEditRowRef} data-table-row-id={it.id} className="group bg-muted/30" onContextMenu={(event) => openContextMenu(event, contextActions(it), { title: budgetItemLabel(it), description: category.name })} onKeyDownCapture={(event) => handleBudgetRowKeyDown(event, cancelEdit)} onBlur={(event) => handleBudgetRowBlur(event, submitEdit)}>
              <TableCell className="p-2 text-xs text-muted-foreground">
                <div className="flex items-center justify-between gap-1">
                  <span>{idx + 1}</span>
                  <TableRowMenuTrigger
                    label={`打开预算条目「${budgetItemLabel(it)}」操作菜单`}
                    onOpen={(trigger) => openContextMenuAt(trigger, contextActions(it), { title: budgetItemLabel(it), description: category.name })}
                  />
                </div>
              </TableCell>
              <TableCell className="p-2 font-medium">
                <div>
                  <InlineEditableInput
                    value={editRow!.title}
                    onCommit={(value) => updateEditField("title", value)}
                    onPreviewChange={(value) => previewEditField("title", value)}
                    onCancel={cancelEdit}
                    className={cn("h-7 text-xs", invalidFields.includes("title") && "border-destructive ring-1 ring-destructive/30")}
                  />
                  {invalidFields.includes("title") && (
                    <p className="mt-1 text-[11px] text-destructive">请填写费率名称</p>
                  )}
                </div>
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "text-right text-xs tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <div>
                    <Input
                      type="number"
                      min={0}
                      step={0.01}
                      value={editRow!.minRate}
                      onChange={(e) => { setInvalidFields((prev) => prev.filter((field) => field !== "minRate" && field !== "maxRate")); applyEditRow({ ...editRow!, minRate: Number(e.target.value) || 0 }); }}
                      className={cn("h-7 text-xs tabular-nums text-right", invalidFields.includes("minRate") && "border-destructive ring-1 ring-destructive/30")}
                    />
                    {invalidFields.includes("minRate") && (
                      <p className="mt-1 text-right text-[11px] text-destructive">下限不能大于上限</p>
                    )}
                  </div>
                ) : (
                  formatPercent(it.minRate)
                )}
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "text-right text-xs tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <div>
                    <Input
                      type="number"
                      min={0}
                      step={0.01}
                      value={editRow!.maxRate}
                      onChange={(e) => { setInvalidFields((prev) => prev.filter((field) => field !== "minRate" && field !== "maxRate")); applyEditRow({ ...editRow!, maxRate: Number(e.target.value) || 0 }); }}
                      className={cn("h-7 text-xs tabular-nums text-right", invalidFields.includes("maxRate") && "border-destructive ring-1 ring-destructive/30")}
                    />
                  </div>
                ) : (
                  formatPercent(it.maxRate)
                )}
              </TableCell>
              <TableCell className={isEditing ? "p-2" : "text-right text-xs font-semibold tabular-nums cursor-pointer hover:bg-primary/5"} onClick={() => !isEditing && canEdit && startEdit(it)}>
                {isEditing ? (
                  <Input
                    type="number"
                    min={0}
                    step={0.01}
                    value={editRow!.currentRate}
                    onChange={(e) => applyEditRow({ ...editRow!, currentRate: Number(e.target.value) || 0 })}
                    className={`h-7 text-xs tabular-nums text-right ${
                      editRow!.currentRate < editRow!.minRate || editRow!.currentRate > editRow!.maxRate
                        ? "border-red-400 focus-visible:ring-red-300"
                        : ""
                    }`}
                  />
                ) : (
                  <span className={outOfRange ? "text-red-600" : ""}>{formatPercent(it.currentRate)}</span>
                )}
                {!isEditing && outOfRange && (
                  <div className="text-[10px] text-red-600">超出建议范围</div>
                )}
              </TableCell>
              <TableCell className="p-2">
                <InlineEditableInput
                  value={editRow!.remark}
                  onCommit={(value) => updateEditField("remark", value)}
                  onPreviewChange={(value) => previewEditField("remark", value)}
                  onCancel={cancelEdit}
                  className="h-7 text-xs"
                />
              </TableCell>
            </TableRow>
          );
        })}
        {category.items.length === 0 && (
          <TableRow>
            <TableCell colSpan={6} className="h-24 text-center text-xs text-muted-foreground">
              暂无档位条目
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
    <TableContextMenu menu={menu} onClose={closeContextMenu} />
    </>
  );
};
