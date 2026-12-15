import { describe, expect, it, vi } from "vitest";

import {
  assignMissingWeeklyMatterCodes,
  nextWeeklyMatterCode,
  renumberProjectWeeklyItemsInTx,
  renumberWeeklyMatterCodes,
  renumberWeeklyMatterCodesByProject,
  type WeeklyMatterCodeSource,
} from "@/lib/weekly-matter-codes";

const item = (overrides: Partial<WeeklyMatterCodeSource>): WeeklyMatterCodeSource => ({
  id: "weekly-1",
  matterCode: "",
  createdAt: "2026-07-01T00:00:00.000Z",
  ...overrides,
});

describe("weekly matter codes", () => {
  it("assigns Matter001-style codes to missing weekly items by creation order", () => {
    const items = assignMissingWeeklyMatterCodes([
      item({ id: "second", createdAt: "2026-07-02T00:00:00.000Z" }),
      item({ id: "first", createdAt: "2026-07-01T00:00:00.000Z" }),
    ]);

    expect(items.find((entry) => entry.id === "first")?.matterCode).toBe("Matter001");
    expect(items.find((entry) => entry.id === "second")?.matterCode).toBe("Matter002");
  });

  it("generates the next code after existing matter codes", () => {
    expect(nextWeeklyMatterCode([
      item({ id: "one", matterCode: "Matter001" }),
      item({ id: "two", matterCode: "Matter009" }),
    ])).toBe("Matter010");
  });

  it("renumbers matter codes by current sort order", () => {
    const items = renumberWeeklyMatterCodes([
      item({ id: "first", matterCode: "Matter001", sortOrder: 2 }),
      item({ id: "second", matterCode: "Matter002", sortOrder: 1 }),
    ]);

    expect(items.find((entry) => entry.id === "second")?.matterCode).toBe("Matter001");
    expect(items.find((entry) => entry.id === "first")?.matterCode).toBe("Matter002");
  });

  it("starts matter codes from one inside each project", () => {
    const items = renumberWeeklyMatterCodesByProject([
      { ...item({ id: "a-2", sortOrder: 2 }), projectId: "project-a" },
      { ...item({ id: "b-1", sortOrder: 1 }), projectId: "project-b" },
      { ...item({ id: "a-1", sortOrder: 1 }), projectId: "project-a" },
    ]);

    expect(items.find((entry) => entry.id === "a-1")?.matterCode).toBe("Matter001");
    expect(items.find((entry) => entry.id === "a-2")?.matterCode).toBe("Matter002");
    expect(items.find((entry) => entry.id === "b-1")?.matterCode).toBe("Matter001");
  });

  it("renumbers only changed rows of a project inside a transaction", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: "a", matterCode: "Matter001", sortOrder: 1, createdAt: "2026-07-01T00:00:00.000Z" },
      { id: "c", matterCode: "Matter001", sortOrder: 2, createdAt: "2026-07-02T00:00:00.000Z" },
      { id: "b", matterCode: "", sortOrder: 3, createdAt: "2026-07-03T00:00:00.000Z" },
    ]);
    const update = vi.fn().mockResolvedValue({});
    const tx = { weeklyItem: { findMany, update } } as unknown as Parameters<typeof renumberProjectWeeklyItemsInTx>[0];

    const result = await renumberProjectWeeklyItemsInTx(tx, "project-a");

    expect(findMany).toHaveBeenCalledWith({
      where: { projectId: "project-a" },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, matterCode: true, sortOrder: true, createdAt: true },
    });
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith({
      where: { id: "c" },
      data: { matterCode: "Matter002", sortOrder: 2 },
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: "b" },
      data: { matterCode: "Matter003", sortOrder: 3 },
    });
    expect(result).toEqual([
      { id: "a", matterCode: "Matter001", sortOrder: 1 },
      { id: "c", matterCode: "Matter002", sortOrder: 2 },
      { id: "b", matterCode: "Matter003", sortOrder: 3 },
    ]);
  });

  it("does not write when a project already has healthy sequential matter codes", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: "a", matterCode: "Matter001", sortOrder: 1, createdAt: "2026-07-01T00:00:00.000Z" },
      { id: "b", matterCode: "Matter002", sortOrder: 2, createdAt: "2026-07-02T00:00:00.000Z" },
    ]);
    const update = vi.fn();
    const tx = { weeklyItem: { findMany, update } } as unknown as Parameters<typeof renumberProjectWeeklyItemsInTx>[0];

    const result = await renumberProjectWeeklyItemsInTx(tx, "project-a");

    expect(update).not.toHaveBeenCalled();
    expect(result.map((entry) => entry.matterCode)).toEqual(["Matter001", "Matter002"]);
  });
});
