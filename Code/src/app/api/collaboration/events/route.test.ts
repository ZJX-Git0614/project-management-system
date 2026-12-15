import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  userHasPermission: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/server-auth", () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
  userHasPermission: mocks.userHasPermission,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { collaborationMessage: { findMany: mocks.findMany } },
}));

import { GET } from "./route";

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

const parseSseChunk = (chunk: string): SseEvent => {
  const event = /^event: (.+)$/m.exec(chunk)?.[1] ?? "";
  const rawData = /^data: (.+)$/m.exec(chunk)?.[1] ?? "{}";
  return { event, data: JSON.parse(rawData) as Record<string, unknown> };
};

const readEvent = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = 1_500,
): Promise<SseEvent | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out waiting for SSE event")), timeoutMs);
      }),
    ]);
    if (result.done) return null;
    return parseSseChunk(new TextDecoder().decode(result.value));
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const connect = async (query = "") => {
  const abortController = new AbortController();
  const request = new NextRequest(`http://localhost/api/collaboration/events${query}`, {
    signal: abortController.signal,
  });
  const response = await GET(request);
  return { abortController, response };
};

describe("GET /api/collaboration/events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthenticatedUser.mockResolvedValue({
      userId: "user-1",
      displayName: "张三",
      assignedRoleNames: ["项目成员"],
    });
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns 401 when unauthenticated or lacking collaboration-center:view", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    const unauthenticated = await GET(new NextRequest("http://localhost/api/collaboration/events"));
    expect(unauthenticated.status).toBe(401);

    mocks.getAuthenticatedUser.mockResolvedValue({ userId: "user-1", assignedRoleNames: [] });
    mocks.userHasPermission.mockResolvedValue(false);
    const forbidden = await GET(new NextRequest("http://localhost/api/collaboration/events"));
    expect(forbidden.status).toBe(401);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("streams ready/message/heartbeat events with the composite cursor and closes promptly on abort", async () => {
    const message = {
      id: "msg-2",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      threadId: "thread-1",
      content: "你好",
    };
    mocks.findMany.mockResolvedValue([message]);
    const { abortController, response } = await connect(
      "?since=2026-01-01T00:00:00.000Z&lastId=msg-1",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();

    expect(await readEvent(reader)).toMatchObject({
      event: "ready",
      data: { connectedAt: expect.any(String) },
    });
    expect(await readEvent(reader)).toEqual({
      event: "message",
      data: {
        ...message,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(await readEvent(reader)).toMatchObject({
      event: "heartbeat",
      data: { at: expect.any(String) },
    });

    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        thread: { participants: { some: { accountId: "user-1" } } },
        OR: [
          { createdAt: { gt: new Date("2026-01-01T00:00:00.000Z") } },
          { createdAt: new Date("2026-01-01T00:00:00.000Z"), id: { gt: "msg-1" } },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 100,
    });

    const abortedAt = Date.now();
    abortController.abort();
    expect(await readEvent(reader)).toBeNull();
    expect(Date.now() - abortedAt).toBeLessThan(1_000);
  });

  it("pushes every message that shares the same createdAt millisecond", async () => {
    const sameMillisecond = new Date("2026-01-01T00:00:00.000Z");
    mocks.findMany.mockResolvedValue([
      { id: "msg-1", createdAt: sameMillisecond, content: "第一条" },
      { id: "msg-2", createdAt: sameMillisecond, content: "第二条" },
    ]);
    const { abortController, response } = await connect(
      "?since=2026-01-01T00:00:00.000Z&lastId=msg-0",
    );
    const reader = response.body!.getReader();

    expect((await readEvent(reader))?.event).toBe("ready");
    expect(await readEvent(reader)).toMatchObject({ event: "message", data: { id: "msg-1" } });
    expect(await readEvent(reader)).toMatchObject({ event: "message", data: { id: "msg-2" } });
    expect((await readEvent(reader))?.event).toBe("heartbeat");

    abortController.abort();
    // 第二轮心跳可能已入队：持续读取直到流关闭（abort 后不应再产生新的轮询）
    let remaining = await readEvent(reader);
    while (remaining) remaining = await readEvent(reader);
    expect(remaining).toBeNull();
  });

  it("advances the (createdAt, id) cursor for the next poll after pushing messages", async () => {
    vi.useFakeTimers();
    const sameMillisecond = new Date("2026-01-01T00:00:00.000Z");
    mocks.findMany
      .mockResolvedValueOnce([{ id: "msg-2", createdAt: sameMillisecond, content: "新消息" }])
      .mockResolvedValue([]);
    const { abortController, response } = await connect(
      "?since=2026-01-01T00:00:00.000Z&lastId=msg-1",
    );
    const reader = response.body!.getReader();

    expect((await readEvent(reader))?.event).toBe("ready");
    expect((await readEvent(reader))?.event).toBe("message");
    expect((await readEvent(reader))?.event).toBe("heartbeat");

    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
    expect(mocks.findMany.mock.calls[1][0].where).toEqual({
      thread: { participants: { some: { accountId: "user-1" } } },
      OR: [
        { createdAt: { gt: sameMillisecond } },
        { createdAt: sameMillisecond, id: { gt: "msg-2" } },
      ],
    });

    abortController.abort();
    // 第二轮心跳可能已入队：持续读取直到流关闭（abort 后不应再产生新的轮询）
    let remaining = await readEvent(reader);
    while (remaining) remaining = await readEvent(reader);
    expect(remaining).toBeNull();
  });

  it("falls back to the latest 60 seconds when since is missing", async () => {
    const startedAt = Date.now();
    const { abortController, response } = await connect();
    const reader = response.body!.getReader();

    expect((await readEvent(reader))?.event).toBe("ready");
    expect((await readEvent(reader))?.event).toBe("heartbeat");

    const where = mocks.findMany.mock.calls[0][0].where as {
      OR: Array<{ createdAt: { gt: Date } }>;
    };
    expect(where.OR).toHaveLength(1);
    const lookback = startedAt - where.OR[0].createdAt.gt.getTime();
    expect(lookback).toBeGreaterThanOrEqual(59_000);
    expect(lookback).toBeLessThanOrEqual(61_000);

    abortController.abort();
    expect(await readEvent(reader)).toBeNull();
  });
});
