import { afterEach, describe, expect, it, vi } from "vitest";

import {
  advanceCollaborationCursor,
  advanceCollaborationPollState,
  buildCollaborationMessageWhere,
  COLLABORATION_SSE_BASE_INTERVAL_MS,
  COLLABORATION_SSE_DEFAULT_LOOKBACK_MS,
  COLLABORATION_SSE_DEGRADED_INTERVAL_MS,
  COLLABORATION_SSE_MAX_INTERVAL_MS,
  nextCollaborationPollInterval,
  parseCollaborationCursor,
  sleep,
} from "@/lib/collaboration-events";

describe("collaboration SSE cursor", () => {
  it("parses ?since=<ISO>&lastId=<cuid> into a composite cursor", () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const cursor = parseCollaborationCursor("2026-01-01T00:00:00.000Z", " msg-1 ", now);

    expect(cursor).toEqual({
      cursorTime: new Date("2026-01-01T00:00:00.000Z"),
      cursorId: "msg-1",
    });
  });

  it("keeps cursorId empty when lastId is missing", () => {
    const cursor = parseCollaborationCursor("2026-01-01T00:00:00.000Z", null, new Date());
    expect(cursor.cursorId).toBe("");
    expect(cursor.cursorTime.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("falls back to the latest 60 seconds and ignores lastId when since is missing or invalid", () => {
    const now = new Date("2026-01-02T00:00:00.000Z");

    expect(parseCollaborationCursor(null, "msg-1", now)).toEqual({
      cursorTime: new Date(now.getTime() - COLLABORATION_SSE_DEFAULT_LOOKBACK_MS),
      cursorId: "",
    });
    expect(parseCollaborationCursor("not-a-date", "msg-1", now)).toEqual({
      cursorTime: new Date(now.getTime() - COLLABORATION_SSE_DEFAULT_LOOKBACK_MS),
      cursorId: "",
    });
  });

  it("builds the composite (createdAt, id) where clause for both cursor branches", () => {
    const cursor = {
      cursorTime: new Date("2026-01-01T00:00:00.000Z"),
      cursorId: "msg-1",
    };

    expect(buildCollaborationMessageWhere("user-1", cursor)).toEqual({
      thread: { participants: { some: { accountId: "user-1" } } },
      OR: [
        { createdAt: { gt: new Date("2026-01-01T00:00:00.000Z") } },
        { createdAt: new Date("2026-01-01T00:00:00.000Z"), id: { gt: "msg-1" } },
      ],
    });
  });

  it("only adds the id tie-breaker branch when cursorId is present", () => {
    const cursorTime = new Date("2026-01-01T00:00:00.000Z");
    const where = buildCollaborationMessageWhere("user-1", { cursorTime, cursorId: "" });

    expect(where.OR).toEqual([{ createdAt: { gt: cursorTime } }]);
  });

  it("advances cursor across messages in the same millisecond without skipping any", () => {
    const sameMillisecond = new Date("2026-01-01T00:00:00.123Z");
    let cursor = { cursorTime: sameMillisecond, cursorId: "msg-1" };

    const messagesAtSameMs = [
      { id: "msg-1", createdAt: sameMillisecond },
      { id: "msg-2", createdAt: sameMillisecond },
      { id: "msg-3", createdAt: sameMillisecond },
    ];
    for (const message of messagesAtSameMs.slice(1)) {
      cursor = advanceCollaborationCursor(cursor, message);
    }

    expect(cursor).toEqual({ cursorTime: sameMillisecond, cursorId: "msg-3" });
    // 同一毫秒内的后续消息按 id 升序，全部会被下一次查询的 id > msg-3 分支覆盖
    expect(buildCollaborationMessageWhere("user-1", cursor).OR).toEqual([
      { createdAt: { gt: sameMillisecond } },
      { createdAt: sameMillisecond, id: { gt: "msg-3" } },
    ]);
  });

  it("never moves the cursor backwards in time and always advances to the returned message id", () => {
    const cursor = {
      cursorTime: new Date("2026-01-01T00:00:02.000Z"),
      cursorId: "msg-5",
    };

    expect(advanceCollaborationCursor(cursor, {
      id: "msg-4",
      createdAt: new Date("2026-01-01T00:00:01.000Z"),
    })).toEqual(cursor);
    expect(advanceCollaborationCursor(cursor, {
      id: "msg-3",
      createdAt: new Date("2026-01-01T00:00:02.000Z"),
    })).toEqual({
      cursorTime: new Date("2026-01-01T00:00:02.000Z"),
      cursorId: "msg-3",
    });
    expect(advanceCollaborationCursor(cursor, {
      id: "msg-6",
      createdAt: new Date("2026-01-01T00:00:02.000Z"),
    })).toEqual({
      cursorTime: new Date("2026-01-01T00:00:02.000Z"),
      cursorId: "msg-6",
    });
  });
});

describe("collaboration SSE adaptive polling", () => {
  it("resets to 2000ms when messages arrive and backs off on consecutive empty polls", () => {
    expect(nextCollaborationPollInterval(0)).toBe(COLLABORATION_SSE_BASE_INTERVAL_MS);
    expect(nextCollaborationPollInterval(1)).toBe(2_000);
    expect(nextCollaborationPollInterval(4)).toBe(2_000);
    expect(nextCollaborationPollInterval(5)).toBe(COLLABORATION_SSE_DEGRADED_INTERVAL_MS);
    expect(nextCollaborationPollInterval(14)).toBe(4_000);
    expect(nextCollaborationPollInterval(15)).toBe(COLLABORATION_SSE_MAX_INTERVAL_MS);
    expect(nextCollaborationPollInterval(100)).toBe(8_000);
  });

  it("advances empty-poll state and resets on non-empty polls", () => {
    expect(advanceCollaborationPollState(0, 0)).toEqual({ consecutiveEmptyPolls: 1, intervalMs: 2_000 });
    expect(advanceCollaborationPollState(0, 4)).toEqual({ consecutiveEmptyPolls: 5, intervalMs: 4_000 });
    expect(advanceCollaborationPollState(0, 14)).toEqual({ consecutiveEmptyPolls: 15, intervalMs: 8_000 });
    expect(advanceCollaborationPollState(3, 14)).toEqual({ consecutiveEmptyPolls: 0, intervalMs: 2_000 });
  });
});

describe("collaboration SSE interruptible sleep", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves after the requested delay and cleans up its timer", async () => {
    vi.useFakeTimers();
    let settled = false;
    const pending = sleep(2_000).then(() => { settled = true; });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves immediately on abort and clears the pending timer and listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    let settled = false;
    const pending = sleep(8_000, controller.signal).then(() => { settled = true; });

    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await pending;

    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("resolves immediately without creating a timer when the signal is already aborted", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();

    await sleep(8_000, controller.signal);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes the abort listener after a normal timeout", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const pending = sleep(1_000, controller.signal);

    await vi.advanceTimersByTimeAsync(1_000);
    await pending;

    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});
