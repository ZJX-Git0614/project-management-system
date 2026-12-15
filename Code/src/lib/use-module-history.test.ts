import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock("@/lib/api-client", () => ({ api: { post: mocks.post } }));

import {
  MODULE_SNAPSHOT_CONFLICT_MESSAGE,
  moduleHistoryStorageKey,
} from "@/lib/module-history";
import { useModuleHistory } from "@/lib/use-module-history";

const setupSnapshotResponses = () => {
  let snapshotCalls = 0;
  mocks.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
    if (url.endsWith("/snapshots")) {
      snapshotCalls += 1;
      return snapshotCalls === 1
        ? { snapshotId: "before-1", createdAt: "2026-01-01T00:00:00.000Z", stateFingerprint: "fp-before" }
        : { snapshotId: "after-1", createdAt: "2026-01-01T00:00:01.000Z", stateFingerprint: "fp-after" };
    }
    if (url.endsWith("/restore")) {
      return {
        message: String(body.actionLabel ?? ""),
        restoredCount: 1,
        warnings: [],
        stateFingerprint: body.snapshotId === "before-1" ? "fp-before" : "fp-after",
      };
    }
    throw new Error(`unexpected URL: ${url}`);
  });
};

const restoreCalls = () => mocks.post.mock.calls.filter(([url]) => String(url).endsWith("/restore"));

describe("useModuleHistory optimistic-lock fingerprints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("stores before/after fingerprints and sends them as expectedFingerprint on undo/redo", async () => {
    setupSnapshotResponses();
    const onRestored = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useModuleHistory({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      enabled: true,
      onRestored,
      onError,
    }));

    await act(async () => {
      await result.current.runWithHistory("新增事项", ["item-1"], async () => "created");
    });
    expect(result.current.undoEntry).toMatchObject({
      label: "新增事项",
      beforeFingerprint: "fp-before",
      afterFingerprint: "fp-after",
      targetIds: ["item-1"],
    });
    expect(result.current.redoEntry).toBeUndefined();

    await act(async () => {
      await result.current.undo();
    });
    // UNDO 恢复到 before 快照，期望当前库仍是 after 状态
    expect(restoreCalls().at(-1)?.[1]).toEqual({
      module: "WEEKLY_ITEMS",
      snapshotId: "before-1",
      actionLabel: "撤销：新增事项",
      expectedFingerprint: "fp-after",
    });
    expect(onRestored).toHaveBeenCalledWith(["item-1"]);
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.undoEntry).toBeUndefined();
    expect(result.current.redoEntry).toMatchObject({
      beforeFingerprint: "fp-before",
      afterFingerprint: "fp-after",
    });

    await act(async () => {
      await result.current.redo();
    });
    // REDO 恢复到 after 快照，期望当前库仍是 before 状态
    expect(restoreCalls().at(-1)?.[1]).toEqual({
      module: "WEEKLY_ITEMS",
      snapshotId: "after-1",
      actionLabel: "重做：新增事项",
      expectedFingerprint: "fp-before",
    });
    expect(result.current.redoEntry).toBeUndefined();
    expect(result.current.undoEntry).toMatchObject({
      beforeFingerprint: "fp-before",
      afterFingerprint: "fp-after",
    });
  });

  it("keeps the undo stack unadvanced and reports the conflict when the server returns 409", async () => {
    setupSnapshotResponses();
    const onRestored = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useModuleHistory({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      enabled: true,
      onRestored,
      onError,
    }));

    await act(async () => {
      await result.current.runWithHistory("新增事项", ["item-1"], async () => "created");
    });
    const beforeUndo = result.current.undoEntry;
    mocks.post.mockImplementationOnce(async () => {
      throw Object.assign(new Error(MODULE_SNAPSHOT_CONFLICT_MESSAGE), { status: 409 });
    });

    await act(async () => {
      await result.current.undo();
    });

    expect(onError).toHaveBeenCalledWith("撤销失败", MODULE_SNAPSHOT_CONFLICT_MESSAGE);
    expect(onRestored).not.toHaveBeenCalled();
    // 栈指针保持在原条目，不前进到 redo
    expect(result.current.undoEntry).toEqual(beforeUndo);
    expect(result.current.redoEntry).toBeUndefined();
  });

  it("fills the conflict message when the error only carries status 409", async () => {
    setupSnapshotResponses();
    const onError = vi.fn();
    const { result } = renderHook(() => useModuleHistory({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      enabled: true,
      onRestored: vi.fn(),
      onError,
    }));

    await act(async () => {
      await result.current.runWithHistory("新增事项", ["item-1"], async () => "created");
    });
    mocks.post.mockImplementationOnce(async () => {
      throw Object.assign(new Error(""), { status: 409 });
    });

    await act(async () => {
      await result.current.undo();
    });

    expect(onError).toHaveBeenCalledWith("撤销失败", MODULE_SNAPSHOT_CONFLICT_MESSAGE);
  });

  it("omits expectedFingerprint for legacy entries without fingerprints", async () => {
    const storageKey = moduleHistoryStorageKey("project-1", "WEEKLY_ITEMS");
    window.sessionStorage.setItem(storageKey, JSON.stringify({
      entries: [{
        id: "legacy-entry",
        label: "旧操作",
        beforeSnapshotId: "legacy-before",
        afterSnapshotId: "legacy-after",
        targetIds: ["w-1"],
      }],
      cursor: 0,
    }));
    mocks.post.mockResolvedValue({
      message: "撤销：旧操作",
      restoredCount: 1,
      warnings: [],
      stateFingerprint: "fp-restored",
    });
    const onRestored = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useModuleHistory({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      enabled: true,
      onRestored,
      onError,
    }));

    await act(async () => {
      await result.current.undo();
    });

    const payload = restoreCalls().at(-1)?.[1] as Record<string, unknown>;
    expect(payload).toMatchObject({
      module: "WEEKLY_ITEMS",
      snapshotId: "legacy-before",
      actionLabel: "撤销：旧操作",
    });
    expect(payload).not.toHaveProperty("expectedFingerprint");
    expect(onRestored).toHaveBeenCalledWith(["w-1"]);
    expect(onError).not.toHaveBeenCalled();
    // 恢复成功后用新指纹补齐栈条目，下一次重做可参与乐观锁校验
    expect(result.current.redoEntry).toMatchObject({ beforeFingerprint: "fp-restored" });
  });

  it("clearHistory empties the in-memory stack and removes the sessionStorage entry", async () => {
    setupSnapshotResponses();
    const storageKey = moduleHistoryStorageKey("project-1", "WEEKLY_ITEMS");
    const { result } = renderHook(() => useModuleHistory({
      projectId: "project-1",
      module: "WEEKLY_ITEMS",
      enabled: true,
      onRestored: vi.fn(),
      onError: vi.fn(),
    }));

    await act(async () => {
      await result.current.runWithHistory("新增事项", ["item-1"], async () => "created");
    });
    expect(window.sessionStorage.getItem(storageKey)).not.toBeNull();
    expect(result.current.undoEntry).toBeDefined();

    act(() => {
      result.current.clearHistory();
    });

    expect(result.current.undoEntry).toBeUndefined();
    expect(result.current.redoEntry).toBeUndefined();
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
  });
});
