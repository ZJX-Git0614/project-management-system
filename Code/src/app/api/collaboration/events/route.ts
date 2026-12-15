import { NextRequest } from "next/server";

import {
  advanceCollaborationCursor,
  advanceCollaborationPollState,
  buildCollaborationMessageWhere,
  COLLABORATION_SSE_PAGE_SIZE,
  parseCollaborationCursor,
  sleep,
} from "@/lib/collaboration-events";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, userHasPermission } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user || !await userHasPermission(user, "collaboration-center:view")) {
    return new Response("Unauthorized", { status: 401 });
  }
  const encoder = new TextEncoder();
  const { searchParams } = req.nextUrl;
  // P0.5：复合游标 (createdAt, id)，同一毫秒内多条消息不会漏推；缺省回退最近 60 秒。
  let cursor = parseCollaborationCursor(searchParams.get("since"), searchParams.get("lastId"));
  let consecutiveEmptyPolls = 0;
  let closed = false;
  const streamAbort = new AbortController();
  const stop = () => {
    if (closed) return;
    closed = true;
    streamAbort.abort();
  };
  // 客户端关闭标签页（请求 abort）时立即中断 sleep 并退出轮询循环。
  req.signal.addEventListener("abort", stop, { once: true });
  if (req.signal.aborted) stop();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          stop();
        }
      };
      send("ready", { connectedAt: new Date().toISOString() });
      try {
        while (!closed) {
          // 先查一次再 sleep：连接建立后立即推送首包，避免首包延迟与空转轮询。
          const messages = await prisma.collaborationMessage.findMany({
            where: buildCollaborationMessageWhere(user.userId, cursor),
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: COLLABORATION_SSE_PAGE_SIZE,
          }).catch(() => []);
          if (closed) break;
          for (const message of messages) {
            send("message", message);
            cursor = advanceCollaborationCursor(cursor, message);
          }
          send("heartbeat", { at: new Date().toISOString() });
          // 自适应退避：有消息 2s；连续 5 次空轮询 4s；连续 15 次空轮询 8s。
          const pollState = advanceCollaborationPollState(messages.length, consecutiveEmptyPolls);
          consecutiveEmptyPolls = pollState.consecutiveEmptyPolls;
          await sleep(pollState.intervalMs, streamAbort.signal);
        }
      } finally {
        req.signal.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {
          // 流已由 cancel() 关闭时忽略重复 close。
        }
      }
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
