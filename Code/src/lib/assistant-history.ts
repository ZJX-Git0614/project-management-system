import { prisma } from "@/lib/prisma";

/**
 * P2.6 服务端会话真相源与滑动摘要压缩。
 *
 * - 以数据库 `AssistantChatMessage` + `AssistantActionRun` 为唯一历史真相源，加载最近 16 条消息；
 * - 把关联动作的精简摘要（已执行 / 已取消 / 待确认）拼接进历史消息内容；
 * - 总字符超过 16,000 时保留最近 6 条完整原文，更早消息折叠为一条 `[历史对话摘要]`。
 */

export const ASSISTANT_HISTORY_MESSAGE_LIMIT = 16;
export const ASSISTANT_HISTORY_CHAR_LIMIT = 16_000;
export const ASSISTANT_HISTORY_KEEP_RECENT = 6;
export const ASSISTANT_HISTORY_SUMMARY_MAX_CHARS = 3_000;

export type AssistantHistoryRole = "user" | "assistant";

export type AssistantHistoryMessage = {
  role: AssistantHistoryRole;
  content: string;
  id?: string;
  createdAt?: string;
  /** 该条历史消息末尾拼接的精简动作摘要（同样已拼进 content）。 */
  actionSummaries?: string[];
};

export type AssistantHistoryActionSnapshot = {
  id: string;
  toolId: string;
  title: string;
  description: string;
  riskLevel: string;
  status: string;
  result: Record<string, unknown>;
  errorMessage?: string;
  messageId?: string;
};

export type AssistantHistoryCompactionOptions = {
  /** 触发压缩的总字符阈值，默认 16,000。 */
  maxChars?: number;
  /** 保留完整原文的最近消息条数，默认 6。 */
  keepRecent?: number;
  /** 可选注入摘要器（例如轻量模型）；返回空字符串或抛错时回退规则摘要。 */
  summarizer?: (earlier: AssistantHistoryMessage[]) => string | Promise<string>;
};

export type LoadAssistantConversationHistoryParams = {
  userId: string;
  projectId: string;
  /** 加载消息条数上限，默认 16（clamp 到 1..50）。 */
  historyLimit?: number;
  /** 是否在超过 16,000 字符时自动压缩，默认 true。 */
  compact?: boolean;
  compactOptions?: AssistantHistoryCompactionOptions;
};

type AssistantHistoryBlockAction = {
  id?: unknown;
  toolId?: unknown;
  title?: unknown;
  description?: unknown;
  riskLevel?: unknown;
  status?: unknown;
  result?: unknown;
};

type AssistantHistoryBlock = {
  type?: unknown;
  action?: AssistantHistoryBlockAction;
};

type AssistantHistoryActionRecord = {
  id: string;
  messageId: string;
  toolId: string;
  riskLevel: string;
  status: string;
  previewJson: string;
  resultJson: string;
  errorMessage: string;
};

const stringValue = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const parseObject = (value: string | undefined): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(value || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

const parseBlocks = (value: string | undefined): AssistantHistoryBlock[] => {
  try {
    const parsed = JSON.parse(value || "[]") as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is AssistantHistoryBlock => Boolean(item) && typeof item === "object");
    }
    if (parsed && typeof parsed === "object" && "action" in parsed) return [parsed as AssistantHistoryBlock];
    return [];
  } catch {
    return [];
  }
};

const clampHistoryLimit = (value: number | undefined) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return ASSISTANT_HISTORY_MESSAGE_LIMIT;
  return Math.min(50, Math.max(1, Math.trunc(value)));
};

const truncateText = (value: string, maxLength: number) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 1))}…`;
};

const extractQuotedTitle = (value: string | undefined) => {
  if (!value) return "";
  const match = value.match(/[「“"]([^」”"]{1,100})[」”"]/u);
  return match ? match[1].trim() : "";
};

const normalizeBlockAction = (
  blockAction: AssistantHistoryBlockAction,
  dbAction?: AssistantHistoryActionRecord,
): AssistantHistoryActionSnapshot | null => {
  const id = stringValue(blockAction.id) || dbAction?.id || "";
  const toolId = dbAction?.toolId || stringValue(blockAction.toolId);
  if (!toolId && !id) return null;
  const preview = dbAction ? parseObject(dbAction.previewJson) : {};
  const dbResult = dbAction ? parseObject(dbAction.resultJson) : {};
  const blockResult = blockAction.result && typeof blockAction.result === "object" && !Array.isArray(blockAction.result)
    ? blockAction.result as Record<string, unknown>
    : {};
  return {
    id,
    toolId: toolId || "unknown",
    title: stringValue(preview.title) || stringValue(blockAction.title),
    description: stringValue(preview.description) || stringValue(blockAction.description),
    riskLevel: dbAction?.riskLevel || stringValue(blockAction.riskLevel),
    status: dbAction?.status || stringValue(blockAction.status),
    result: Object.keys(dbResult).length > 0 ? dbResult : blockResult,
    errorMessage: dbAction?.errorMessage || undefined,
    messageId: dbAction?.messageId || undefined,
  };
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ENTITY_CODE_PATTERN = /(?:Matter|Task|Risk|Todo)[-_]?\d+/i;

const extractActionEntityCode = (action: AssistantHistoryActionSnapshot) => {
  const result = action.result ?? {};
  for (const key of ["matterCode", "taskCode", "riskCode", "code"]) {
    const value = result[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  for (const key of ["riskCodes", "taskCodes", "matterCodes"]) {
    const value = result[key];
    if (Array.isArray(value)) {
      const codes = value.map((item) => stringValue(item)).filter(Boolean).slice(0, 5);
      if (codes.length > 0) return codes.join("、");
    }
  }
  const message = typeof result.message === "string" ? result.message : "";
  const match = message.match(ENTITY_CODE_PATTERN);
  return match ? match[0] : "";
};

const extractActionEntityTitle = (action: AssistantHistoryActionSnapshot, code: string) => {
  const result = action.result ?? {};
  for (const key of ["title", "taskName", "riskName", "name", "matterTitle", "itemTitle", "fileName"]) {
    const value = result[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
  }
  const message = typeof result.message === "string" ? result.message.trim() : "";
  if (code && message) {
    const tail = message.replace(new RegExp(`^.*?${escapeRegExp(code)}\\s*[：:，,]?\\s*`, "i"), "").trim();
    if (tail && tail !== message && tail.length <= 80 && !/^[，,。；;]/.test(tail)) return tail;
  }
  const quotedDescription = extractQuotedTitle(action.description);
  if (quotedDescription) return quotedDescription;
  const quotedTitle = extractQuotedTitle(action.title);
  if (quotedTitle) return quotedTitle;
  return "";
};

const extractActionTarget = (action: AssistantHistoryActionSnapshot) => {
  const quoted = extractQuotedTitle(action.description) || extractQuotedTitle(action.title);
  if (quoted) return quoted;
  const codeMatch = (action.description || action.title || "").match(ENTITY_CODE_PATTERN);
  if (codeMatch) return codeMatch[0];
  return action.title || "";
};

/**
 * 把一条动作记录（已执行 / 待确认 / 已取消 / 已过期 / 失败）压缩为一行可供模型理解的历史摘要。
 *
 * 示例：
 * - `[已执行工具 weekly.item.create -> 成功，生成 Matter018「接口联调延期」]`
 * - `[提案 gantt.task.delete -> 用户已取消]`
 */
export const buildAssistantActionHistorySummary = (action: AssistantHistoryActionSnapshot): string => {
  const toolId = action.toolId || "unknown";
  const status = String(action.status || "").toUpperCase();
  if (status === "SUCCEEDED") {
    const code = extractActionEntityCode(action);
    const title = extractActionEntityTitle(action, code);
    if (code) {
      return `[已执行工具 ${toolId} -> 成功，生成 ${code}${title ? `「${title}」` : ""}]`;
    }
    if (title) return `[已执行工具 ${toolId} -> 成功，${title}]`;
    const message = typeof action.result?.message === "string" ? action.result.message.trim() : "";
    return `[已执行工具 ${toolId} -> 成功${message ? `，${truncateText(message, 60)}` : ""}]`;
  }
  if (status === "CANCELLED") return `[提案 ${toolId} -> 用户已取消]`;
  if (status === "EXPIRED") return `[提案 ${toolId} -> 已过期]`;
  if (status === "FAILED") {
    const reason = truncateText(action.errorMessage || extractActionTarget(action), 80);
    return `[提案 ${toolId} -> 执行失败${reason ? `：${reason}` : ""}]`;
  }
  if (status === "PROPOSED" || status === "EXECUTING" || status === "CONFIRMED") {
    const target = truncateText(extractActionTarget(action), 80);
    return `[提案 ${toolId} -> 待用户确认${target ? `：${target}` : ""}]`;
  }
  return `[提案 ${toolId} -> ${status || "未知状态"}]`;
};

const DECISION_PATTERN = /(记住|不要|不得|禁止|必须|只能|改为|改成|调整为|确认|取消|同意|拒绝|负责人|截止|优先级|优先|约束|要求|以后都|每次|只需要|保留|删除)/u;

const splitSentences = (content: string) => content
  .split(/[。！？!?；;\n]+/u)
  .map((sentence) => sentence.replace(/\s+/g, " ").trim())
  .filter(Boolean);

const HISTORY_SUMMARY_ACTION_PATTERN = /^\[(?:已执行工具|提案)\s/;

const uniquePush = (list: string[], seen: Set<string>, value: string, limit: number) => {
  const normalized = value.trim();
  if (!normalized || seen.has(normalized) || list.length >= limit) return;
  seen.add(normalized);
  list.push(normalized);
};

/**
 * 规则提取型历史摘要：抽取关键实体 ID、已执行/提案动作、用户决策与约束、早期用户请求。
 * 纯函数、确定性，供 `compactAssistantHistory` 默认使用，也便于单测。
 */
export const buildRuleBasedHistorySummary = (messages: AssistantHistoryMessage[]): string => {
  const codes: string[] = [];
  const seenCodes = new Set<string>();
  const actionLines: string[] = [];
  const seenActions = new Set<string>();
  const decisions: string[] = [];
  const seenDecisions = new Set<string>();
  const topics: string[] = [];
  const seenTopics = new Set<string>();
  let userCount = 0;
  let assistantCount = 0;

  for (const message of messages) {
    if (message.role === "user") userCount += 1;
    else assistantCount += 1;
    for (const match of message.content.match(/(?:Matter|Task|Risk|Todo)[-_]?\d+/gi) ?? []) {
      uniquePush(codes, seenCodes, match, 24);
    }
    for (const summary of message.actionSummaries ?? []) {
      const singleLine = summary.replace(/\s+/g, " ").trim();
      if (singleLine) uniquePush(actionLines, seenActions, truncateText(singleLine, 140), 16);
    }
    for (const line of message.content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (HISTORY_SUMMARY_ACTION_PATTERN.test(trimmed)) {
        uniquePush(actionLines, seenActions, truncateText(trimmed, 140), 16);
      }
    }
    if (message.role === "user") {
      uniquePush(topics, seenTopics, truncateText(message.content, 80), 10);
      for (const sentence of splitSentences(message.content)) {
        if (DECISION_PATTERN.test(sentence)) {
          uniquePush(decisions, seenDecisions, truncateText(sentence, 110), 12);
        }
      }
    }
  }

  const lines: string[] = [];
  lines.push(`[历史对话摘要]`);
  lines.push(`- 早期对话：共 ${messages.length} 条（用户 ${userCount} 条 / 助手 ${assistantCount} 条），已折叠压缩，最近对话保留原文。`);
  if (codes.length > 0) lines.push(`- 关键实体 ID：${codes.join("、")}`);
  if (actionLines.length > 0) {
    lines.push("- 已执行/提案动作：");
    for (const action of actionLines) lines.push(`  - ${action}`);
  }
  if (decisions.length > 0) {
    lines.push("- 用户决策与约束：");
    for (const decision of decisions) lines.push(`  - ${decision}`);
  }
  if (topics.length > 0) {
    lines.push("- 早期用户请求：");
    for (const topic of topics) lines.push(`  - ${topic}`);
  }
  const text = lines.join("\n");
  return text.length > ASSISTANT_HISTORY_SUMMARY_MAX_CHARS
    ? `${text.slice(0, ASSISTANT_HISTORY_SUMMARY_MAX_CHARS - 1)}…`
    : text;
};

/**
 * 滑动摘要压缩：当历史消息总字符数超过阈值时，保留最近 N 条完整原文，把更早消息折叠为一条
 * `[历史对话摘要]`（assistant 角色，便于直接作为 ProviderChatMessage[] 使用）。
 */
export const compactAssistantHistory = async (
  messages: AssistantHistoryMessage[],
  options: AssistantHistoryCompactionOptions = {},
): Promise<AssistantHistoryMessage[]> => {
  const maxChars = Math.max(100, Math.trunc(options.maxChars ?? ASSISTANT_HISTORY_CHAR_LIMIT));
  const keepRecent = Math.max(1, Math.trunc(options.keepRecent ?? ASSISTANT_HISTORY_KEEP_RECENT));
  const totalChars = messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
  if (totalChars <= maxChars) return messages;
  if (messages.length <= keepRecent) return messages;

  const splitIndex = messages.length - keepRecent;
  const earlier = messages.slice(0, splitIndex);
  const recent = messages.slice(splitIndex);

  let summaryText = "";
  if (options.summarizer) {
    try {
      summaryText = String((await options.summarizer(earlier)) || "").trim();
    } catch {
      summaryText = "";
    }
  }
  if (!summaryText) summaryText = buildRuleBasedHistorySummary(earlier);
  const summaryContent = summaryText.startsWith("[历史对话摘要]")
    ? summaryText
    : `[历史对话摘要]\n${summaryText}`;
  const summaryMessage: AssistantHistoryMessage = {
    role: "assistant",
    content: summaryContent,
  };
  return [summaryMessage, ...recent.map((message) => ({ ...message }))];
};

/**
 * 从数据库加载最近会话历史（默认 16 条），拼接关联动作摘要，并按 16,000 字符阈值自动压缩。
 * 无 DB 记录时返回空数组，由 chat route 决定是否回退前端 history。
 */
export const loadAssistantConversationHistory = async (
  params: LoadAssistantConversationHistoryParams,
): Promise<AssistantHistoryMessage[]> => {
  const userId = String(params.userId || "").trim();
  const projectId = String(params.projectId ?? "").trim();
  if (!userId) return [];
  const take = clampHistoryLimit(params.historyLimit);

  const rows = await prisma.assistantChatMessage.findMany({
    where: { userId, projectId },
    orderBy: { createdAt: "desc" },
    take,
  });
  if (rows.length === 0) return [];

  // Prisma 查询为倒序，统一转为时间正序；同一时间戳保持原始相对顺序。
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const diff = left.row.createdAt.getTime() - right.row.createdAt.getTime();
      return diff !== 0 ? diff : right.index - left.index;
    })
    .map((item) => item.row);

  const blocksByMessageId = new Map<string, AssistantHistoryBlock[]>();
  const blockActionIds = new Set<string>();
  for (const row of ordered) {
    const blocks = parseBlocks(row.blocks);
    blocksByMessageId.set(row.id, blocks);
    for (const block of blocks) {
      const actionId = stringValue(block.action?.id);
      if (actionId) blockActionIds.add(actionId);
    }
  }

  const assistantMessageIds = ordered.filter((row) => row.role === "assistant").map((row) => row.id);
  const orConditions: Array<Record<string, unknown>> = [];
  if (assistantMessageIds.length > 0) orConditions.push({ messageId: { in: assistantMessageIds } });
  if (blockActionIds.size > 0) orConditions.push({ id: { in: Array.from(blockActionIds) } });

  const actionRows: AssistantHistoryActionRecord[] = orConditions.length > 0
    ? await prisma.assistantActionRun.findMany({
        where: { userId, OR: orConditions },
        orderBy: { createdAt: "asc" },
      })
    : [];
  const actionById = new Map(actionRows.map((action) => [action.id, action]));

  const actionsByMessageId = new Map<string, Map<string, AssistantHistoryActionSnapshot>>();
  for (const row of ordered) {
    if (row.role !== "assistant") continue;
    const actionMap = new Map<string, AssistantHistoryActionSnapshot>();
    for (const block of blocksByMessageId.get(row.id) ?? []) {
      if (!block.action) continue;
      const blockActionId = stringValue(block.action.id);
      const snapshot = normalizeBlockAction(block.action, blockActionId ? actionById.get(blockActionId) : undefined);
      if (snapshot) actionMap.set(snapshot.id || `block-${actionMap.size}`, snapshot);
    }
    actionsByMessageId.set(row.id, actionMap);
  }
  for (const actionRow of actionRows) {
    if (!actionRow.messageId) continue;
    const actionMap = actionsByMessageId.get(actionRow.messageId);
    if (!actionMap) continue;
    const snapshot = normalizeBlockAction({ id: actionRow.id }, actionRow);
    if (snapshot) actionMap.set(actionRow.id, snapshot);
  }

  const messages: AssistantHistoryMessage[] = ordered.map((row) => {
    const isAssistant = row.role === "assistant";
    const actions = isAssistant ? Array.from(actionsByMessageId.get(row.id)?.values() ?? []) : [];
    const summaries = actions
      .map((action) => buildAssistantActionHistorySummary(action))
      .filter((summary) => summary.length > 0);
    const baseContent = (row.content || "").trim();
    const content = summaries.length > 0
      ? `${baseContent}${baseContent ? "\n\n" : ""}${summaries.join("\n")}`
      : baseContent;
    return {
      role: isAssistant ? "assistant" as const : "user" as const,
      content,
      ...(row.id ? { id: row.id } : {}),
      ...(row.createdAt ? { createdAt: row.createdAt.toISOString() } : {}),
      ...(summaries.length > 0 ? { actionSummaries: summaries } : {}),
    };
  });

  if (params.compact === false) return messages;
  return compactAssistantHistory(messages, params.compactOptions);
};
