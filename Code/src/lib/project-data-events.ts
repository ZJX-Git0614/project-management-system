/**
 * 项目数据变更事件总线。
 *
 * 佳佳助手执行写操作（手动确认或自动执行）后，通过该事件通知当前打开的业务
 * 面板做静默刷新，避免页面继续展示陈旧数据或被本地撤销栈误覆盖。
 */
export const PROJECT_DATA_CHANGED_EVENT = "pms:project-data-changed";

export type ProjectDataScope =
  | "project"
  | "gantt"
  | "weekly-items"
  | "budget"
  | "risk-register"
  | "todo"
  | "collaboration"
  | "approval"
  | "documents"
  | "deliverables"
  | "procurement";

export interface ProjectDataChangedDetail {
  projectId: string | null;
  scopes: ProjectDataScope[];
  toolId?: string;
  source: "assistant-confirm" | "assistant-auto" | "ui";
}

export const TOOL_SCOPE_MAP: Record<string, ProjectDataScope[]> = {
  "project.status.update": ["project", "approval"],
  "approval.project-status.request": ["project", "approval"],
  "approval.wbs-baseline.request": ["gantt", "approval"],
  "approval.process": ["approval", "project", "gantt"],
  "document.revision.save": ["documents"],
  "gantt.task.create": ["gantt"],
  "gantt.task.update": ["gantt"],
  "gantt.task.progress.update": ["gantt", "approval"],
  "gantt.progress.update": ["gantt", "approval"],
  "gantt.task.schedule.update": ["gantt"],
  "gantt.task.owner.update": ["gantt"],
  "gantt.task.hierarchy.update": ["gantt"],
  "gantt.task.wrap-root-parent": ["gantt"],
  "gantt.task.delete": ["gantt", "weekly-items"],
  "gantt.task.delete.by-depth": ["gantt", "weekly-items"],
  "gantt.depth.prune": ["gantt", "weekly-items"],
  "gantt.resource.optimize": ["gantt"],
  "gantt.schedule.apply-auto": ["gantt"],
  "gantt.schedule.import": ["gantt"],
  "matter.create": ["weekly-items"],
  "matter.progress.update": ["weekly-items"],
  "matter.delete": ["weekly-items", "risk-register"],
  "weekly.status.update": ["weekly-items"],
  "weekly.item.create": ["weekly-items"],
  "weekly.item.delete": ["weekly-items", "risk-register"],
  "risk.create": ["risk-register"],
  "risk.create.from-analysis": ["risk-register"],
  "risk.delete": ["risk-register"],
  "todo.create": ["todo"],
  "todo.create.batch": ["todo"],
  "todo.complete": ["todo"],
  "todo.delete": ["todo"],
  "collaboration.thread.create": ["collaboration", "todo"],
  "collaboration.message.send": ["collaboration", "todo"],
  "collaboration.message": ["collaboration", "todo"],
};

export function scopesForAssistantTool(toolId: string): ProjectDataScope[] {
  if (TOOL_SCOPE_MAP[toolId]) return TOOL_SCOPE_MAP[toolId];
  if (toolId.startsWith("gantt.") || toolId.startsWith("schedule.")) return ["gantt"];
  if (toolId.startsWith("matter.")) return ["weekly-items"];
  // 当前白名单工具以 weekly.* 命名（matter.* 为历史别名），同样命中事项面板。
  if (toolId.startsWith("weekly.")) return ["weekly-items"];
  if (toolId.startsWith("risk.")) return ["risk-register"];
  if (toolId.startsWith("budget.")) return ["budget"];
  if (toolId.startsWith("todo.")) return ["todo"];
  if (toolId.startsWith("collaboration.")) return ["collaboration"];
  if (toolId.startsWith("approval.")) return ["approval"];
  if (toolId.startsWith("project.")) return ["project"];
  return [];
}

export function emitProjectDataChanged(detail: ProjectDataChangedDetail): void {
  if (typeof window === "undefined" || detail.scopes.length === 0) return;
  window.dispatchEvent(new CustomEvent<ProjectDataChangedDetail>(PROJECT_DATA_CHANGED_EVENT, { detail }));
}

export function subscribeProjectDataChanged(
  scopes: ProjectDataScope[],
  projectId: string | null | undefined,
  onRefresh: (detail: ProjectDataChangedDetail) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const scopeSet = new Set(scopes);
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<ProjectDataChangedDetail>).detail;
    if (!detail) return;
    if (projectId && detail.projectId && detail.projectId !== projectId) return;
    if (detail.scopes.some((scope) => scopeSet.has(scope))) {
      onRefresh(detail);
    }
  };
  window.addEventListener(PROJECT_DATA_CHANGED_EVENT, handler);
  return () => window.removeEventListener(PROJECT_DATA_CHANGED_EVENT, handler);
}
