import { describe, expect, it } from "vitest";

import {
  emptyModuleHistoryState,
  isModuleSnapshotConflictError,
  parseModuleHistoryState,
  pushModuleHistoryEntry,
  updateModuleHistoryFingerprintsAfterRestore,
  type ModuleHistoryEntry,
} from "@/lib/module-history";

const entry = (index: number): ModuleHistoryEntry => ({
  id: `entry-${index}`,
  label: `operation-${index}`,
  beforeSnapshotId: `before-${index}`,
  afterSnapshotId: `after-${index}`,
  targetIds: [`target-${index}`],
});

describe("module history", () => {
  it("drops the redo branch after a new operation", () => {
    const state = {
      entries: [entry(1), entry(2), entry(3)],
      cursor: 0,
    };

    expect(pushModuleHistoryEntry(state, entry(4))).toEqual({
      entries: [entry(1), entry(4)],
      cursor: 1,
    });
  });

  it("keeps only the most recent fifty entries", () => {
    const state = Array.from({ length: 55 }, (_, index) => index + 1)
      .reduce((current, index) => pushModuleHistoryEntry(current, entry(index)), emptyModuleHistoryState());

    expect(state.entries).toHaveLength(50);
    expect(state.entries[0].id).toBe("entry-6");
    expect(state.cursor).toBe(49);
  });

  it("parses valid session state and rejects malformed entries", () => {
    expect(parseModuleHistoryState(JSON.stringify({
      entries: [entry(1), { id: "broken" }],
      cursor: 20,
    }))).toEqual({ entries: [entry(1)], cursor: 0 });
    expect(parseModuleHistoryState("not json")).toEqual(emptyModuleHistoryState());
  });

  it("keeps optional fingerprints for new entries and stays compatible with old entries", () => {
    const fingerprinted: ModuleHistoryEntry = {
      ...entry(1),
      beforeFingerprint: "before-fp-1",
      afterFingerprint: "after-fp-1",
    };
    const parsed = parseModuleHistoryState(JSON.stringify({
      entries: [
        fingerprinted,
        entry(2),
        { ...entry(3), beforeFingerprint: "", afterFingerprint: 123 },
      ],
      cursor: 2,
    }));

    expect(parsed.entries[0]).toEqual(fingerprinted);
    // 旧条目缺指纹仍可解析
    expect(parsed.entries[1]).toEqual(entry(2));
    // 非法指纹类型/空串被忽略，不污染撤销栈
    expect(parsed.entries[2]).toEqual(entry(3));
    expect(parsed.cursor).toBe(2);
  });

  it("updates restored entry fingerprints and keeps neighbouring entries consistent", () => {
    const entries: ModuleHistoryEntry[] = [
      { ...entry(1), beforeFingerprint: "before-1", afterFingerprint: "after-1" },
      { ...entry(2), beforeFingerprint: "before-2", afterFingerprint: "after-2" },
    ];

    const afterUndo = updateModuleHistoryFingerprintsAfterRestore(entries, 1, "UNDO", "state-after-undo");
    expect(afterUndo[1]).toMatchObject({ beforeFingerprint: "state-after-undo", afterFingerprint: "after-2" });
    expect(afterUndo[0]).toMatchObject({ beforeFingerprint: "before-1", afterFingerprint: "state-after-undo" });

    const afterRedo = updateModuleHistoryFingerprintsAfterRestore(entries, 0, "REDO", "state-after-redo");
    expect(afterRedo[0]).toMatchObject({ beforeFingerprint: "before-1", afterFingerprint: "state-after-redo" });
    expect(afterRedo[1]).toMatchObject({ beforeFingerprint: "state-after-redo", afterFingerprint: "after-2" });

    // 旧服务端未返回指纹时不改动条目
    expect(updateModuleHistoryFingerprintsAfterRestore(entries, 0, "UNDO", undefined)).toBe(entries);
    expect(updateModuleHistoryFingerprintsAfterRestore(entries, 99, "UNDO", "fp")).toBe(entries);
  });

  it("recognizes SNAPSHOT_CONFLICT errors from status or code", () => {
    expect(isModuleSnapshotConflictError({ status: 409 })).toBe(true);
    expect(isModuleSnapshotConflictError({ code: "SNAPSHOT_CONFLICT" })).toBe(true);
    expect(isModuleSnapshotConflictError(Object.assign(new Error("conflict"), { status: 409 }))).toBe(true);
    expect(isModuleSnapshotConflictError({ status: 400 })).toBe(false);
    expect(isModuleSnapshotConflictError(new Error("boom"))).toBe(false);
    expect(isModuleSnapshotConflictError(null)).toBe(false);
  });
});
