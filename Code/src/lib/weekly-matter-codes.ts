import type { Prisma } from "@prisma/client";

export type WeeklyMatterCodeSource = {
  id: string;
  matterCode: string;
  sortOrder?: number;
  createdAt: Date | string;
};

export type ProjectWeeklyMatterCodeSource = WeeklyMatterCodeSource & {
  projectId: string;
};

const MATTER_CODE_PREFIX = "Matter";
const MATTER_CODE_PATTERN = /^Matter(\d+)$/;

const formatMatterCode = (value: number) => (
  `${MATTER_CODE_PREFIX}${String(value).padStart(3, "0")}`
);

const parseMatterCode = (matterCode?: string | null) => {
  const match = matterCode?.match(MATTER_CODE_PATTERN);
  return match ? Number(match[1]) : null;
};

const byCreatedAtThenId = (a: WeeklyMatterCodeSource, b: WeeklyMatterCodeSource) => {
  const createdAtCompare = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  return createdAtCompare || a.id.localeCompare(b.id);
};

const bySortOrderThenCreatedAt = (a: WeeklyMatterCodeSource, b: WeeklyMatterCodeSource) => {
  const sortCompare = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
  return sortCompare || byCreatedAtThenId(a, b);
};

export const nextWeeklyMatterCode = (items: WeeklyMatterCodeSource[]) => {
  const maxCode = items.reduce((max, item) => {
    const value = parseMatterCode(item.matterCode);
    return value === null ? max : Math.max(max, value);
  }, 0);
  return formatMatterCode(maxCode + 1);
};

export const assignMissingWeeklyMatterCodes = <T extends WeeklyMatterCodeSource>(items: T[]) => {
  const usedCodes = new Set(
    items
      .map((item) => item.matterCode)
      .filter((matterCode) => parseMatterCode(matterCode) !== null)
  );
  let nextValue = 1;
  const nextUnusedCode = () => {
    while (usedCodes.has(formatMatterCode(nextValue))) nextValue += 1;
    const code = formatMatterCode(nextValue);
    usedCodes.add(code);
    nextValue += 1;
    return code;
  };

  const codeById = new Map<string, string>();
  [...items].sort(byCreatedAtThenId).forEach((item) => {
    if (parseMatterCode(item.matterCode) === null) {
      codeById.set(item.id, nextUnusedCode());
    }
  });

  return items.map((item) => (
    codeById.has(item.id) ? { ...item, matterCode: codeById.get(item.id)! } : item
  ));
};

export const renumberWeeklyMatterCodes = <T extends WeeklyMatterCodeSource>(items: T[]) => {
  const codeById = new Map<string, string>();
  [...items].sort(bySortOrderThenCreatedAt).forEach((item, index) => {
    codeById.set(item.id, formatMatterCode(index + 1));
  });

  return items.map((item) => ({ ...item, matterCode: codeById.get(item.id)! }));
};

export const renumberWeeklyMatterCodesByProject = <T extends ProjectWeeklyMatterCodeSource>(items: T[]) => {
  const itemsByProject = new Map<string, T[]>();
  items.forEach((item) => {
    const projectItems = itemsByProject.get(item.projectId) ?? [];
    projectItems.push(item);
    itemsByProject.set(item.projectId, projectItems);
  });

  const codeById = new Map<string, string>();
  itemsByProject.forEach((projectItems) => {
    renumberWeeklyMatterCodes(projectItems).forEach((item) => {
      codeById.set(item.id, item.matterCode);
    });
  });

  return items.map((item) => ({ ...item, matterCode: codeById.get(item.id)! }));
};

export type RenumberedWeeklyItem = {
  id: string;
  matterCode: string;
  sortOrder: number;
};

/**
 * 写侧事务辅助：对指定项目全量事项按 (sortOrder ASC, createdAt ASC, id ASC) 重新编号。
 *
 * 只能在已持有项目写锁（acquireProjectWriteLock）的写事务末尾调用；
 * GET 等只读接口严禁调用，避免读请求产生写库副作用。
 * 仅更新 matterCode / sortOrder 实际发生变化的记录，正常项目不会被改写。
 */
export const renumberProjectWeeklyItemsInTx = async (
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<RenumberedWeeklyItem[]> => {
  const items = await tx.weeklyItem.findMany({
    where: { projectId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, matterCode: true, sortOrder: true, createdAt: true },
  });

  const normalized = items.map((item, index) => ({
    id: item.id,
    matterCode: formatMatterCode(index + 1),
    sortOrder: index + 1,
    previousMatterCode: item.matterCode,
    previousSortOrder: item.sortOrder,
  }));

  for (const item of normalized) {
    if (item.matterCode === item.previousMatterCode && item.sortOrder === item.previousSortOrder) continue;
    await tx.weeklyItem.update({
      where: { id: item.id },
      data: { matterCode: item.matterCode, sortOrder: item.sortOrder },
    });
  }

  return normalized.map(({ id, matterCode, sortOrder }) => ({ id, matterCode, sortOrder }));
};
