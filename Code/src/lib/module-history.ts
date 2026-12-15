export const PROJECT_MODULES = ["WEEKLY_ITEMS", "RISK_REGISTER", "PROJECT_BUDGET"] as const;

export type ProjectModule = (typeof PROJECT_MODULES)[number];

export interface ModuleHistoryEntry {
  id: string;
  label: string;
  beforeSnapshotId: string;
  afterSnapshotId: string;
  targetIds: string[];
  /** 操作前模块状态指纹（由快照接口返回，用于撤销/重做乐观锁校验；旧条目可缺省）。 */
  beforeFingerprint?: string;
  /** 操作后模块状态指纹（由快照接口返回，用于撤销/重做乐观锁校验；旧条目可缺省）。 */
  afterFingerprint?: string;
}

export interface ModuleHistoryState {
  entries: ModuleHistoryEntry[];
  cursor: number;
}

export const MODULE_HISTORY_LIMIT = 50;

/** 快照恢复乐观锁冲突（HTTP 409 + code=SNAPSHOT_CONFLICT）的统一文案与错误码。 */
export const MODULE_SNAPSHOT_CONFLICT_CODE = "SNAPSHOT_CONFLICT";
export const MODULE_SNAPSHOT_CONFLICT_MESSAGE = "当前模块数据已被其他成员或佳佳助手更新，为避免覆盖最新数据已中止撤销，请刷新后重试";

export const emptyModuleHistoryState = (): ModuleHistoryState => ({ entries: [], cursor: -1 });

export const pushModuleHistoryEntry = (
  state: ModuleHistoryState,
  entry: ModuleHistoryEntry,
): ModuleHistoryState => {
  const committed = [...state.entries.slice(0, state.cursor + 1), entry].slice(-MODULE_HISTORY_LIMIT);
  return { entries: committed, cursor: committed.length - 1 };
};

export const parseModuleHistoryState = (raw: string | null): ModuleHistoryState => {
  if (!raw) return emptyModuleHistoryState();
  try {
    const value = JSON.parse(raw) as Partial<ModuleHistoryState>;
    const entries = Array.isArray(value.entries)
      ? value.entries
        .filter((entry): entry is ModuleHistoryEntry => Boolean(
          entry
          && typeof entry === "object"
          && typeof (entry as ModuleHistoryEntry).id === "string"
          && typeof (entry as ModuleHistoryEntry).label === "string"
          && typeof (entry as ModuleHistoryEntry).beforeSnapshotId === "string"
          && typeof (entry as ModuleHistoryEntry).afterSnapshotId === "string"
          && Array.isArray((entry as ModuleHistoryEntry).targetIds),
        ))
        .map((entry) => {
          const normalized: ModuleHistoryEntry = {
            id: entry.id,
            label: entry.label,
            beforeSnapshotId: entry.beforeSnapshotId,
            afterSnapshotId: entry.afterSnapshotId,
            targetIds: entry.targetIds,
          };
          if (typeof entry.beforeFingerprint === "string" && entry.beforeFingerprint.trim()) {
            normalized.beforeFingerprint = entry.beforeFingerprint.trim();
          }
          if (typeof entry.afterFingerprint === "string" && entry.afterFingerprint.trim()) {
            normalized.afterFingerprint = entry.afterFingerprint.trim();
          }
          return normalized;
        })
        .slice(-MODULE_HISTORY_LIMIT)
      : [];
    const requestedCursor = Number.isInteger(value.cursor) ? Number(value.cursor) : entries.length - 1;
    return { entries, cursor: Math.max(-1, Math.min(requestedCursor, entries.length - 1)) };
  } catch {
    return emptyModuleHistoryState();
  }
};

/**
 * 恢复成功后用接口返回的最新 stateFingerprint 校正撤销栈：
 * - UNDO 恢复 before 快照：更新当前条目的 beforeFingerprint，并同步上一条的 afterFingerprint；
 * - REDO 恢复 after 快照：更新当前条目的 afterFingerprint，并同步下一条的 beforeFingerprint。
 * 这样连续撤销/重做时相邻操作的期望指纹始终与真实库状态一致。
 */
export const updateModuleHistoryFingerprintsAfterRestore = (
  entries: ModuleHistoryEntry[],
  entryIndex: number,
  direction: "UNDO" | "REDO",
  stateFingerprint?: string,
): ModuleHistoryEntry[] => {
  if (!stateFingerprint || entryIndex < 0 || entryIndex >= entries.length) return entries;
  return entries.map((entry, index) => {
    if (direction === "UNDO") {
      if (index === entryIndex) return { ...entry, beforeFingerprint: stateFingerprint };
      if (index === entryIndex - 1) return { ...entry, afterFingerprint: stateFingerprint };
    } else {
      if (index === entryIndex) return { ...entry, afterFingerprint: stateFingerprint };
      if (index === entryIndex + 1) return { ...entry, beforeFingerprint: stateFingerprint };
    }
    return entry;
  });
};

/** 撤销/重做接口返回 409 SNAPSHOT_CONFLICT 时用于前端识别（api-client 仅保证透传 status）。 */
export const isModuleSnapshotConflictError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; status?: unknown; message?: unknown };
  return candidate.code === MODULE_SNAPSHOT_CONFLICT_CODE
    || candidate.status === 409
    || candidate.message === MODULE_SNAPSHOT_CONFLICT_MESSAGE;
};

export const moduleHistoryStorageKey = (projectId: string, module: ProjectModule) => (
  `ceastar:module-history:v1:${projectId}:${module}`
);

export const moduleHistorySessionId = (): string => {
  const key = "ceastar:module-history-session:v1";
  const existing = window.sessionStorage.getItem(key);
  if (existing) return existing;
  const created = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.sessionStorage.setItem(key, created);
  return created;
};
