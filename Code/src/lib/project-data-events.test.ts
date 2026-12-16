import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PROJECT_DATA_CHANGED_EVENT,
  emitProjectDataChanged,
  scopesForAssistantTool,
  subscribeProjectDataChanged,
  type ProjectDataChangedDetail,
  type ProjectDataScope,
} from "@/lib/project-data-events";

const cleanups: Array<() => void> = [];

const listen = (scopes: ProjectDataScope[], projectId: string | null | undefined, handler: (detail: ProjectDataChangedDetail) => void) => {
  const unsubscribe = subscribeProjectDataChanged(scopes, projectId, handler);
  cleanups.push(unsubscribe);
  return unsubscribe;
};

afterEach(() => {
  cleanups.splice(0).forEach((unsubscribe) => unsubscribe());
});

describe("scopesForAssistantTool", () => {
  it("maps explicit assistant tools to their affected scopes", () => {
    expect(scopesForAssistantTool("project.status.update")).toEqual(["project", "approval"]);
    expect(scopesForAssistantTool("gantt.task.delete")).toEqual(["gantt", "weekly-items"]);
    expect(scopesForAssistantTool("risk.create")).toEqual(["risk-register"]);
    expect(scopesForAssistantTool("collaboration.thread.create")).toEqual(["collaboration", "todo"]);
  });

  it("falls back to prefix based scopes for unmapped tools", () => {
    expect(scopesForAssistantTool("gantt.task.custom")).toEqual(["gantt"]);
    expect(scopesForAssistantTool("schedule.batch")).toEqual(["gantt"]);
    expect(scopesForAssistantTool("matter.import")).toEqual(["weekly-items"]);
    expect(scopesForAssistantTool("risk.link")).toEqual(["risk-register"]);
    expect(scopesForAssistantTool("budget.item.update")).toEqual(["budget"]);
    expect(scopesForAssistantTool("todo.create.from-text")).toEqual(["todo"]);
    expect(scopesForAssistantTool("collaboration.thread.close")).toEqual(["collaboration"]);
    expect(scopesForAssistantTool("project.update")).toEqual(["project"]);
  });

  it("covers current weekly.* and approval.* catalog tools so panels refresh after assistant writes", () => {
    expect(scopesForAssistantTool("weekly.status.update")).toEqual(["weekly-items"]);
    expect(scopesForAssistantTool("weekly.item.create")).toEqual(["weekly-items"]);
    expect(scopesForAssistantTool("weekly.item.delete")).toEqual(["weekly-items", "risk-register"]);
    expect(scopesForAssistantTool("approval.project-status.request")).toEqual(["project", "approval"]);
    expect(scopesForAssistantTool("approval.wbs-baseline.request")).toEqual(["gantt", "approval"]);
    expect(scopesForAssistantTool("approval.process")).toEqual(["approval", "project", "gantt"]);
    expect(scopesForAssistantTool("document.revision.save")).toEqual(["documents"]);
    expect(scopesForAssistantTool("collaboration.message")).toEqual(["collaboration", "todo"]);
    expect(scopesForAssistantTool("gantt.depth.prune")).toEqual(["gantt", "weekly-items"]);
  });

  it("returns no scopes for unknown tools so callers do not refresh blindly", () => {
    expect(scopesForAssistantTool("document.export")).toEqual([]);
  });
});

describe("project data changed event bus", () => {
  it("dispatches a typed custom event with the change detail", () => {
    const listener = vi.fn();
    window.addEventListener(PROJECT_DATA_CHANGED_EVENT, listener);
    try {
      emitProjectDataChanged({
        projectId: "project-1",
        scopes: ["gantt"],
        toolId: "gantt.task.create",
        source: "assistant-confirm",
      });
      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0] as CustomEvent<ProjectDataChangedDetail>;
      expect(event.detail).toMatchObject({
        projectId: "project-1",
        scopes: ["gantt"],
        toolId: "gantt.task.create",
        source: "assistant-confirm",
      });
    } finally {
      window.removeEventListener(PROJECT_DATA_CHANGED_EVENT, listener);
    }
  });

  it("does not dispatch when there is nothing to refresh", () => {
    const listener = vi.fn();
    window.addEventListener(PROJECT_DATA_CHANGED_EVENT, listener);
    try {
      emitProjectDataChanged({ projectId: "project-1", scopes: [], source: "assistant-auto" });
      expect(listener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(PROJECT_DATA_CHANGED_EVENT, listener);
    }
  });

  it("notifies subscribers only for matching scopes and project", () => {
    const ganttRefresh = vi.fn();
    const weeklyRefresh = vi.fn();
    listen(["gantt", "project"], "project-1", ganttRefresh);
    listen(["weekly-items"], "project-1", weeklyRefresh);

    emitProjectDataChanged({ projectId: "project-1", scopes: ["gantt"], source: "assistant-auto" });
    expect(ganttRefresh).toHaveBeenCalledTimes(1);
    expect(weeklyRefresh).not.toHaveBeenCalled();

    emitProjectDataChanged({ projectId: "project-2", scopes: ["gantt"], source: "assistant-auto" });
    expect(ganttRefresh).toHaveBeenCalledTimes(1);

    emitProjectDataChanged({ projectId: "project-1", scopes: ["weekly-items"], source: "ui" });
    expect(weeklyRefresh).toHaveBeenCalledTimes(1);
    expect(ganttRefresh).toHaveBeenCalledTimes(1);
  });

  it("lets a subscriber without a project filter accept every project", () => {
    const refresh = vi.fn();
    listen(["project"], null, refresh);
    emitProjectDataChanged({ projectId: "project-9", scopes: ["project"], source: "assistant-confirm" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops notifying after unsubscribe", () => {
    const refresh = vi.fn();
    const unsubscribe = listen(["gantt"], "project-1", refresh);
    emitProjectDataChanged({ projectId: "project-1", scopes: ["gantt"], source: "assistant-auto" });
    unsubscribe();
    emitProjectDataChanged({ projectId: "project-1", scopes: ["gantt"], source: "assistant-auto" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
