import type { Prisma } from "@prisma/client";

import { ProjectStatus, type ItemHealth, type ItemPriority } from "@/domain/enums";
import {
  loadAssistantRuntimeConfig,
  type AssistantOpenAIToolSchema,
  type AssistantRuntimeConfig,
  type AssistantToolJsonSchema,
  type AssistantToolJsonSchemaProperty,
} from "@/lib/assistant-settings";
import { ITEM_HEALTH_LABEL, ITEM_PRIORITY_LABEL, PROJECT_STATUS_LABEL } from "@/lib/constants";
import { calculateEarnedValue } from "@/lib/earned-value";
import { addDaysInclusive, diffDays, resolveGanttCriticalTaskIds } from "@/lib/gantt";
import { normalizeGanttCalendarMode } from "@/lib/gantt-calendar";
import { ganttFloatDays } from "@/lib/gantt-cpm";
import { resourceScheduleAnalysis, serializeResourceConflict } from "@/lib/gantt-resource-service";
import { orderGanttTasksByHierarchy } from "@/lib/gantt-task-codes";
import { ganttTaskDepthById, serializeGanttTaskList } from "@/lib/gantt-task-service";
import { hasProjectAccess } from "@/lib/project-access";
import { prisma } from "@/lib/prisma";
import { manpowerHourlyCost, projectBudgetItemPlannedCost } from "@/lib/project-budget-cost";
import { queryRagLite } from "@/lib/raglite-client";
import { analyzeScheduleIssues } from "@/lib/schedule-analysis";
import { getCurrentScheduleSnapshot } from "@/lib/schedule-snapshot";
import { userHasPermission, type AuthenticatedUser } from "@/lib/server-auth";

export const ASSISTANT_READ_TOOL_NAMES = [
  "read.project.summary",
  "read.gantt.tasks",
  "read.schedule.analysis",
  "read.earned_value.summary",
  "read.matters.query",
  "read.risks.query",
  "read.budget.summary",
  "read.members.and_docs",
] as const;

export type AssistantReadToolName = (typeof ASSISTANT_READ_TOOL_NAMES)[number];

export type AssistantReadToolPermissionMode = "ALL" | "ANY";

export type AssistantReadToolDefinition = {
  name: AssistantReadToolName;
  label: string;
  description: string;
  /** 只读工具统一标记为 READ，不参与写操作风险分级与自动执行判定。 */
  riskLevel: "READ";
  /** 工具入口权限键；permissionMode=ALL 要求全部具备，=ANY 要求至少具备一个。 */
  permissions: readonly string[];
  permissionMode: AssistantReadToolPermissionMode;
  /**
   * 按 scope 细分的附加权限（仅 read.members.and_docs 使用）：
   * members -> project-members:view；documents / rag -> project-documents:view。
   * 每个 scope 要求的权限键需全部具备。
   */
  scopePermissions?: Readonly<Record<string, readonly string[]>>;
  parameters: AssistantToolJsonSchema;
};

export type AssistantReadToolErrorCode =
  | "TOOL_NOT_FOUND"
  | "INVALID_ARGS"
  | "PERMISSION_DENIED"
  | "PROJECT_ACCESS_DENIED"
  | "PRECONDITION_FAILED"
  | "INTERNAL_ERROR";

export type AssistantReadToolSuccess = {
  ok: true;
  toolName: AssistantReadToolName;
  riskLevel: "READ";
  data: Record<string, unknown>;
  summary: string;
};

export type AssistantReadToolFailure = {
  ok: false;
  toolName: string;
  riskLevel: "READ";
  error: string;
  errorCode: AssistantReadToolErrorCode;
  summary: string;
  validationErrors?: string[];
};

export type AssistantReadToolResult = AssistantReadToolSuccess | AssistantReadToolFailure;

export type ExecuteAssistantReadToolParams = {
  user: AuthenticatedUser;
  projectId?: string;
  toolName: string;
  args?: Record<string, unknown>;
  runtime?: AssistantRuntimeConfig;
  signal?: AbortSignal;
};

export const ASSISTANT_READ_TOOL_MAX_LIMIT = 50;
export const ASSISTANT_READ_TOOL_DEFAULT_LIMIT = 20;
export const ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES = 12 * 1024;

const RAG_QUERY_CATEGORIES = ["project-document", "project-task", "weekly-item", "risk", "budget"] as const;

class AssistantReadToolError extends Error {
  readonly errorCode: AssistantReadToolErrorCode;

  constructor(errorCode: AssistantReadToolErrorCode, message: string) {
    super(message);
    this.name = "AssistantReadToolError";
    this.errorCode = errorCode;
  }
}

const todayString = () => new Date().toISOString().slice(0, 10);

const isDateString = (value: unknown): value is string => (
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
);

const toIsoString = (value: Date | string | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

const normalizeFilterText = (value: unknown) => (
  typeof value === "string" ? value.trim() : ""
);

const uniqueNonEmpty = (values: Array<string | null | undefined>) => Array.from(new Set(
  values.map((value) => String(value ?? "").trim()).filter(Boolean),
));

const readLimit = (args: Record<string, unknown>, fallback = ASSISTANT_READ_TOOL_DEFAULT_LIMIT) => {
  const value = args.limit;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(ASSISTANT_READ_TOOL_MAX_LIMIT, Math.max(1, Math.floor(value)));
};

const readOffset = (args: Record<string, unknown>) => {
  const value = args.offset;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
};

const utf8ByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

const truncateStringsDeep = (value: unknown, maxLength: number): unknown => {
  if (typeof value === "string") {
    return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
  }
  if (Array.isArray(value)) return value.map((item) => truncateStringsDeep(item, maxLength));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, truncateStringsDeep(child, maxLength)]),
    );
  }
  return value;
};

const collectArraySizes = (
  value: unknown,
  path: Array<string | number> = [],
  results: Array<{ path: Array<string | number>; length: number; bytes: number }> = [],
) => {
  if (Array.isArray(value)) {
    if (value.length > 0) results.push({ path, length: value.length, bytes: utf8ByteLength(value) });
    value.forEach((item, index) => collectArraySizes(item, [...path, index], results));
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      collectArraySizes(child, [...path, key], results);
    }
  }
  return results;
};

const nodeAtPath = (root: unknown, path: Array<string | number>): unknown => {
  return path.reduce<unknown>((cursor, key) => {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === "number") return Array.isArray(cursor) ? cursor[key] : undefined;
    return typeof cursor === "object" ? (cursor as Record<string, unknown>)[key] : undefined;
  }, root);
};

const popAtPath = (root: Record<string, unknown>, path: Array<string | number>) => {
  if (path.length === 0) return;
  const parent = nodeAtPath(root, path.slice(0, -1));
  const key = path[path.length - 1];
  if (parent && typeof parent === "object") {
    const container = parent as Record<string, unknown>;
    const target = typeof key === "number" ? container[key] : container[key];
    if (Array.isArray(target)) target.pop();
  }
};

/**
 * 12KB 响应大小保护：按字节从大到小裁剪数组尾部，仍超限时逐步截断超长字符串，
 * 最后兜底为仅保留分页元数据的最小响应。裁剪后对分页类工具把 hasMore 置为 true 并更新 returned。
 */
export const enforceAssistantReadToolResponseLimit = <T extends Record<string, unknown>>(
  payload: T,
): { data: Record<string, unknown>; truncated: boolean } => {
  let current: Record<string, unknown> = payload;
  let truncated = false;
  const hadHasMore = typeof current.hasMore === "boolean";
  let guard = 0;
  while (utf8ByteLength(current) > ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES && guard < 5_000) {
    guard += 1;
    const arrays = collectArraySizes(current).filter((entry) => entry.length > 0);
    if (arrays.length === 0) break;
    arrays.sort((left, right) => right.bytes - left.bytes);
    popAtPath(current, arrays[0].path);
    truncated = true;
  }
  if (utf8ByteLength(current) > ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES) {
    for (const cap of [500, 200, 80, 40]) {
      current = truncateStringsDeep(current, cap) as Record<string, unknown>;
      truncated = true;
      if (utf8ByteLength(current) <= ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES) break;
    }
  }
  if (utf8ByteLength(current) > ASSISTANT_READ_TOOL_MAX_RESPONSE_BYTES) {
    const minimal: Record<string, unknown> = {
      truncated: true,
      note: "响应超过 12KB 上限，已省略大字段；请调小 limit 或使用更精确的过滤条件",
    };
    for (const key of ["total", "hasMore", "limit", "offset", "returned", "scope"]) {
      if (current[key] !== undefined) minimal[key] = current[key];
    }
    current = minimal;
    truncated = true;
  }
  if (truncated) {
    current.truncated = true;
    if (hadHasMore) current.hasMore = true;
    if (Array.isArray(current.items) && current.returned !== undefined) current.returned = current.items.length;
    if (Array.isArray(current.chunks) && current.returned !== undefined) current.returned = current.chunks.length;
  }
  return { data: current, truncated };
};

const validateSchemaValue = (
  schema: AssistantToolJsonSchemaProperty,
  value: unknown,
  path: string,
): string[] => {
  const errors: string[] = [];
  if (schema.type === "string") {
    if (typeof value !== "string") return [`参数 ${path} 必须为字符串`];
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`参数 ${path} 内容过短`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`参数 ${path} 内容过长`);
    if (schema.enum && !schema.enum.includes(value)) errors.push(`参数 ${path} 必须为以下值之一：${schema.enum.join("、")}`);
    return errors;
  }
  if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return [`参数 ${path} 必须为数字`];
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`参数 ${path} 小于允许值 ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`参数 ${path} 大于允许值 ${schema.maximum}`);
    return errors;
  }
  if (schema.type === "boolean") {
    return typeof value === "boolean" ? errors : [`参数 ${path} 必须为布尔值`];
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return [`参数 ${path} 必须为数组`];
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`参数 ${path} 数量不足`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`参数 ${path} 数量过多`);
    if (schema.items) {
      value.forEach((item, index) => {
        errors.push(...validateSchemaValue(schema.items!, item, `${path}[${index}]`));
      });
    }
    return errors;
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`参数 ${path} 必须为对象`];
    return errors;
  }
  return errors;
};

const validateReadToolArgs = (schema: AssistantToolJsonSchema, args: Record<string, unknown>): string[] => {
  const errors: string[] = [];
  const declared = new Set(Object.keys(schema.properties));
  const unknownKeys = Object.keys(args).filter((key) => !declared.has(key));
  if (unknownKeys.length > 0) errors.push(`工具参数包含未声明字段：${unknownKeys.join("、")}`);
  for (const name of schema.required) {
    if (args[name] === undefined || args[name] === null) errors.push(`工具参数缺少必填字段：${name}`);
  }
  for (const [name, schemaProperty] of Object.entries(schema.properties)) {
    const value = args[name];
    if (value === undefined || value === null) continue;
    errors.push(...validateSchemaValue(schemaProperty, value, name));
  }
  return errors;
};

const preprocessReadToolArgs = (rawArgs: Record<string, unknown>) => {
  const args: Record<string, unknown> = { ...rawArgs };
  let limitClamped = false;
  if (typeof args.limit === "number" && Number.isFinite(args.limit)) {
    const clamped = Math.min(ASSISTANT_READ_TOOL_MAX_LIMIT, Math.max(1, Math.floor(args.limit)));
    if (clamped !== args.limit) limitClamped = true;
    args.limit = clamped;
  }
  if (typeof args.offset === "number" && Number.isFinite(args.offset) && args.offset > 0) {
    args.offset = Math.floor(args.offset);
  }
  return { args, limitClamped };
};

const ganttTaskReadInclude = {
  ownerMember: {
    select: { id: true, accountId: true, personName: true, roleName: true },
  },
  ownerLinks: {
    orderBy: { createdAt: "asc" as const },
    include: {
      projectMember: {
        select: { id: true, accountId: true, personName: true, roleName: true },
      },
    },
  },
  predecessorDependencies: {
    orderBy: { createdAt: "asc" as const },
    include: {
      predecessorTask: {
        select: { id: true, taskCode: true, taskName: true },
      },
    },
  },
} satisfies Prisma.ProjectGanttTaskInclude;

type ReadToolHandlerContext = {
  user: AuthenticatedUser;
  projectId: string;
  args: Record<string, unknown>;
  runtime?: AssistantRuntimeConfig;
  signal?: AbortSignal;
  limit: number;
  offset: number;
};

type ReadToolHandlerResult = {
  data: Record<string, unknown>;
  summary: string;
};

type ReadToolHandler = (context: ReadToolHandlerContext) => Promise<ReadToolHandlerResult>;

const ownerNamesByTaskId = (
  tasks: Array<{ id: string; ownerMembers?: Array<{ personName?: string | null }>; ownerMember?: { personName?: string | null } | null }>,
) => {
  const map = new Map<string, string>();
  tasks.forEach((task) => {
    const owners = uniqueNonEmpty([
      ...(task.ownerMembers ?? []).map((owner) => owner.personName),
      task.ownerMember?.personName,
    ]);
    map.set(task.id, owners.join("、"));
  });
  return map;
};

const readProjectSummary: ReadToolHandler = async ({ user, projectId }) => {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      name: true,
      code: true,
      clientName: true,
      amountWan: true,
      deviceCount: true,
      startDate: true,
      expectedEndDate: true,
      status: true,
      ganttCalendarMode: true,
      ganttRevision: true,
      ganttBaselineVersion: true,
      ganttBaselineState: true,
      ganttBaselinePublishedAt: true,
      createdAt: true,
      updatedAt: true,
      budgetSetting: { select: { contractAmount: true } },
    },
  });
  if (!project) throw new AssistantReadToolError("PRECONDITION_FAILED", "项目不存在");

  const [canViewContract, canViewBudget] = await Promise.all([
    userHasPermission(user, "project-info:core-view"),
    userHasPermission(user, "project-budget:view"),
  ]);
  const today = todayString();
  const [
    members,
    tasks,
    overdueTasks,
    incompleteTasks,
    milestones,
    matters,
    incompleteMatters,
    risks,
    highRisks,
    documents,
    openTodos,
    pendingApprovals,
    budgetCategories,
    budgetItems,
    latestAnalysisRun,
  ] = await Promise.all([
    prisma.projectMember.count({ where: { projectId } }),
    prisma.projectGanttTask.count({ where: { projectId } }),
    prisma.projectGanttTask.count({
      where: { projectId, progress: { lt: 100 }, finishDate: { not: "", lt: today } },
    }),
    prisma.projectGanttTask.count({ where: { projectId, progress: { lt: 100 } } }),
    prisma.projectGanttTask.count({ where: { projectId, isMilestone: true } }),
    prisma.weeklyItem.count({ where: { projectId } }),
    prisma.weeklyItem.count({ where: { projectId, progress: { lt: 100 } } }),
    prisma.riskRegisterItem.count({ where: { projectId } }),
    prisma.riskRegisterItem.count({ where: { projectId, level: "高" } }),
    prisma.projectDocumentFile.count({ where: { projectId } }),
    prisma.todoItem.count({
      where: {
        projectId,
        status: "OPEN",
        OR: [
          { targetAccountId: user.userId },
          {
            targetAccountId: null,
            OR: [
              { targetPersonName: "" },
              { targetPersonName: user.displayName },
              { targetPersonName: null },
            ],
          },
        ],
      },
    }),
    prisma.approvalWorkflowInstance.count({
      where: {
        projectId,
        status: "PENDING",
        OR: [
          { requesterAccountId: user.userId },
          {
            nodes: {
              some: {
                status: "PENDING",
                assignments: { some: { accountId: user.userId, status: "PENDING" } },
              },
            },
          },
        ],
      },
    }),
    canViewBudget ? prisma.projectBudgetCategory.count({ where: { projectId } }) : Promise.resolve(undefined),
    canViewBudget ? prisma.projectBudgetItem.count({ where: { projectId } }) : Promise.resolve(undefined),
    prisma.scheduleAnalysisRun
      .findFirst({
        where: { projectId },
        orderBy: { createdAt: "desc" },
        select: { id: true, sourceFileName: true, statusDate: true, status: true, createdAt: true },
      })
      .catch(() => null),
  ]);

  const statusLabel = PROJECT_STATUS_LABEL[project.status as ProjectStatus] ?? project.status;
  const contractAmount = project.budgetSetting?.contractAmount ?? (project.amountWan ?? 0) * 10_000;
  const data: Record<string, unknown> = {
    project: {
      id: project.id,
      name: project.name,
      code: project.code,
      clientName: project.clientName,
      status: project.status,
      statusLabel,
      startDate: project.startDate,
      expectedEndDate: project.expectedEndDate,
      ganttCalendarMode: project.ganttCalendarMode,
      ganttRevision: project.ganttRevision,
      ganttBaselineVersion: project.ganttBaselineVersion,
      ganttBaselineState: project.ganttBaselineState,
      ganttBaselinePublishedAt: toIsoString(project.ganttBaselinePublishedAt),
      deviceCount: project.deviceCount,
      createdAt: toIsoString(project.createdAt),
      updatedAt: toIsoString(project.updatedAt),
      ...(canViewContract
        ? { amountWan: project.amountWan, contractAmount }
        : { contractAmountHidden: true }),
    },
    counts: {
      members,
      tasks,
      overdueTasks,
      incompleteTasks,
      milestones,
      matters,
      incompleteMatters,
      risks,
      highRisks,
      documents,
      openTodos,
      pendingApprovals,
      ...(canViewBudget
        ? { budgetCategories: budgetCategories ?? 0, budgetItems: budgetItems ?? 0 }
        : {}),
    },
    latestAnalysis: latestAnalysisRun
      ? {
          id: latestAnalysisRun.id,
          sourceFileName: latestAnalysisRun.sourceFileName,
          statusDate: latestAnalysisRun.statusDate,
          status: latestAnalysisRun.status,
          createdAt: toIsoString(latestAnalysisRun.createdAt),
        }
      : null,
    generatedAt: new Date().toISOString(),
  };
  const summary = `项目概况：${project.name}（${statusLabel}），任务 ${tasks} 条（延期 ${overdueTasks}），事项 ${matters} 条（未完成 ${incompleteMatters}），风险 ${risks} 条（高 ${highRisks}），成员 ${members} 人，文档 ${documents} 份`;
  return { data, summary };
};

const readGanttTasks: ReadToolHandler = async ({ projectId, args, limit, offset }) => {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ganttCalendarMode: true },
  });
  if (!project) throw new AssistantReadToolError("PRECONDITION_FAILED", "项目不存在");
  const tasks = await prisma.projectGanttTask.findMany({
    where: { projectId },
    orderBy: [{ sortOrder: "asc" }, { startDate: "asc" }, { createdAt: "asc" }],
    include: ganttTaskReadInclude,
  });
  const ordered = orderGanttTasksByHierarchy(tasks);
  const serialized = serializeGanttTaskList(ordered);
  const calendarMode = normalizeGanttCalendarMode(project.ganttCalendarMode);
  const criticalTaskIds = resolveGanttCriticalTaskIds(serialized, calendarMode);
  const depths = ganttTaskDepthById(tasks);
  const codeById = new Map(tasks.map((task) => [task.id, task.taskCode || ""]));
  const ownerById = ownerNamesByTaskId(serialized);
  const today = todayString();

  const keyword = normalizeFilterText(args.keyword).toLocaleLowerCase("zh-CN");
  const ownerName = normalizeFilterText(args.ownerName).toLocaleLowerCase("zh-CN");
  const status = typeof args.status === "string" ? args.status : "ALL";
  const depth = typeof args.depth === "number" && Number.isFinite(args.depth) ? Math.floor(args.depth) : null;
  const taskCodeFilter = Array.isArray(args.taskCodes)
    ? new Set(args.taskCodes.map((value) => String(value).trim().toLocaleLowerCase("en-US")).filter(Boolean))
    : null;

  const rows = serialized.map((task) => {
    const displayOwner = ownerById.get(task.id) ?? "";
    const plannedEnd = task.finishDate || (task.startDate ? addDaysInclusive(task.startDate, task.durationDays) : "");
    return { task, displayOwner, plannedEnd };
  }).filter(({ task, displayOwner, plannedEnd }) => {
    const taskDepth = depths.get(task.id) ?? 1;
    if (status === "DELAYED" && !(task.progress < 100 && plannedEnd && plannedEnd < today)) return false;
    if (status === "INCOMPLETE" && !(task.progress < 100)) return false;
    if (status === "MILESTONE" && !task.isMilestone) return false;
    if (depth !== null && taskDepth !== depth) return false;
    if (taskCodeFilter && !taskCodeFilter.has(String(task.taskCode || "").toLocaleLowerCase("en-US"))) return false;
    if (ownerName && !displayOwner.toLocaleLowerCase("zh-CN").includes(ownerName)) return false;
    if (keyword) {
      const haystack = [task.taskCode, task.taskName, task.taskDescription, displayOwner]
        .join(" ")
        .toLocaleLowerCase("zh-CN");
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const total = rows.length;
  const page = rows.slice(offset, offset + limit);
  const items = page.map(({ task, displayOwner }) => ({
    id: task.id,
    taskCode: task.taskCode || "",
    taskName: task.taskName,
    ownerName: displayOwner,
    startDate: task.startDate,
    finishDate: task.finishDate,
    progress: task.progress,
    durationDays: task.durationDays,
    parentCode: task.parentId ? (codeById.get(task.parentId) ?? "") : null,
    isCritical: criticalTaskIds.has(task.id),
  }));
  const hasMore = offset + items.length < total;
  const data: Record<string, unknown> = {
    total,
    hasMore,
    limit,
    offset,
    returned: items.length,
    items,
  };
  const summary = `甘特任务：共 ${total} 条，返回 ${items.length} 条${hasMore ? "（还有更多）" : ""}`;
  return { data, summary };
};

type ParsedScheduleIssue = {
  ruleId?: unknown;
  severity?: unknown;
  taskIds?: unknown;
  taskCodes?: unknown;
  message?: unknown;
  facts?: unknown;
  expected?: unknown;
  impactTaskIds?: unknown;
  suggestion?: unknown;
};

const severityRank = (value: unknown) => {
  const normalized = String(value ?? "").toUpperCase();
  if (normalized === "ERROR") return 0;
  if (normalized === "WARNING") return 1;
  return 2;
};

const readScheduleAnalysis: ReadToolHandler = async ({ user, projectId, args }) => {
  const statusDate = todayString();
  const includeResourceConflicts = args.includeResourceConflicts !== false;
  const includeBaselineDrift = args.includeBaselineDrift !== false;
  const [project, snapshot, resourceAnalysis, latestRun] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
        status: true,
        startDate: true,
        expectedEndDate: true,
        ganttCalendarMode: true,
        ganttRevision: true,
        ganttBaselineVersion: true,
        ganttBaselineState: true,
        ganttBaselinePublishedAt: true,
      },
    }),
    getCurrentScheduleSnapshot(projectId, statusDate).catch(() => null),
    includeResourceConflicts ? resourceScheduleAnalysis(projectId).catch(() => null) : Promise.resolve(null),
    prisma.scheduleAnalysisRun
      .findFirst({ where: { projectId }, orderBy: { createdAt: "desc" } })
      .catch(() => null),
  ]);
  if (!project) throw new AssistantReadToolError("PRECONDITION_FAILED", "项目不存在");

  const tasks = await prisma.projectGanttTask.findMany({
    where: { projectId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: ganttTaskReadInclude,
  });
  const serialized = serializeGanttTaskList(tasks);
  const ownerById = ownerNamesByTaskId(serialized);
  const calendarMode = normalizeGanttCalendarMode(project.ganttCalendarMode);
  const criticalTaskIds = resolveGanttCriticalTaskIds(serialized, calendarMode);

  const criticalTasks = tasks
    .filter((task) => criticalTaskIds.has(task.id))
    .map((task) => ({
      id: task.id,
      taskCode: task.taskCode || "",
      taskName: task.taskName,
      ownerName: ownerById.get(task.id) ?? "",
      startDate: task.startDate,
      finishDate: task.finishDate,
      durationDays: task.durationDays,
      progress: task.progress,
      scheduleStatus: task.scheduleStatus,
      totalFloatDays: ganttFloatDays(task.totalFloatMinutes),
      earlyStartDate: task.earlyStartDate,
      earlyFinishDate: task.earlyFinishDate,
      lateStartDate: task.lateStartDate,
      lateFinishDate: task.lateFinishDate,
    }))
    .sort((left, right) => (
      (left.totalFloatDays ?? Number.MAX_SAFE_INTEGER) - (right.totalFloatDays ?? Number.MAX_SAFE_INTEGER)
      || left.startDate.localeCompare(right.startDate)
      || left.taskCode.localeCompare(right.taskCode)
    ));
  const criticalTaskTotal = criticalTasks.length;

  const overdueRows = tasks
    .filter((task) => task.progress < 100 && task.finishDate && task.finishDate < statusDate)
    .map((task) => ({
      id: task.id,
      taskCode: task.taskCode || "",
      taskName: task.taskName,
      ownerName: ownerById.get(task.id) ?? "",
      finishDate: task.finishDate,
      progress: task.progress,
      overdueDays: Math.max(0, diffDays(task.finishDate, statusDate)),
      isMilestone: task.isMilestone,
    }))
    .sort((left, right) => right.overdueDays - left.overdueDays || left.finishDate.localeCompare(right.finishDate));
  const overdueMilestones = overdueRows.filter((row) => row.isMilestone).length;

  const baselineRows = tasks.flatMap((task) => {
    if (!task.baselineStartDate && !task.baselineFinishDate) return [];
    const startDriftDays = task.baselineStartDate && task.startDate
      ? diffDays(task.baselineStartDate, task.startDate)
      : null;
    const finishDriftDays = task.baselineFinishDate && task.finishDate
      ? diffDays(task.baselineFinishDate, task.finishDate)
      : null;
    const maxDelayDays = Math.max(0, startDriftDays ?? 0, finishDriftDays ?? 0);
    return [{
      id: task.id,
      taskCode: task.taskCode || "",
      taskName: task.taskName,
      ownerName: ownerById.get(task.id) ?? "",
      baselineStartDate: task.baselineStartDate,
      startDate: task.startDate,
      startDriftDays,
      baselineFinishDate: task.baselineFinishDate,
      finishDate: task.finishDate,
      finishDriftDays,
      maxDelayDays,
    }];
  });
  const driftedBaselineRows = baselineRows
    .filter((row) => row.maxDelayDays > 0)
    .sort((left, right) => right.maxDelayDays - left.maxDelayDays || left.taskCode.localeCompare(right.taskCode));
  const baselineDrift = includeBaselineDrift
    ? {
        baselineVersion: project.ganttBaselineVersion,
        baselineState: project.ganttBaselineState,
        baselinePublishedAt: toIsoString(project.ganttBaselinePublishedAt),
        taskCountWithBaseline: baselineRows.length,
        driftedTaskCount: driftedBaselineRows.length,
        maxDelayDays: driftedBaselineRows[0]?.maxDelayDays ?? 0,
        topDrifts: driftedBaselineRows.slice(0, 10),
      }
    : null;

  const liveIssues = snapshot ? analyzeScheduleIssues(snapshot.tasks, statusDate) : [];
  const sortedLiveIssues = [...liveIssues]
    .sort((left, right) => severityRank(left.severity) - severityRank(right.severity))
    .slice(0, 8);

  const isAdmin = user.assignedRoleNames.includes("管理员");
  const resourceConflicts = resourceAnalysis
    ? resourceAnalysis.result.conflicts.map((conflict) => (
        serializeResourceConflict(conflict, resourceAnalysis.context.summaries, isAdmin)
      ))
    : [];
  const resourceOptimization: Record<string, unknown> = resourceAnalysis
    ? {
        revision: resourceAnalysis.context.currentProject.ganttRevision,
        snapshotHash: resourceAnalysis.result.snapshotHash,
        conflictCount: resourceAnalysis.result.conflicts.length,
        candidates: resourceAnalysis.result.candidates.map((candidate) => ({
          kind: candidate.kind,
          changeCount: candidate.changes.length,
          totalShiftDays: candidate.metrics.totalShiftDays,
          completionDate: candidate.metrics.completionDate || null,
          remainingConflictCount: candidate.remainingConflicts.length,
        })),
      }
    : {
        revision: project.ganttRevision,
        snapshotHash: null,
        conflictCount: null,
        candidates: [],
        note: includeResourceConflicts
          ? "资源冲突分析暂不可用，无法给出 gantt.resource.optimize 所需的 snapshotHash"
          : "调用时 includeResourceConflicts=false，未计算资源冲突与 snapshotHash；如需应用自动排期，请保持 includeResourceConflicts=true 重新调用",
      };

  let latestAnalysisRun: Record<string, unknown> | null = null;
  if (latestRun) {
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(latestRun.resultJson || "{}");
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    const rawIssues = Array.isArray(parsed.issues)
      ? (parsed.issues as ParsedScheduleIssue[]).filter((issue) => issue && typeof issue === "object")
      : [];
    const sortedIssues = [...rawIssues].sort((left, right) => severityRank(left.severity) - severityRank(right.severity));
    latestAnalysisRun = {
      id: latestRun.id,
      sourceFileName: latestRun.sourceFileName,
      statusDate: latestRun.statusDate,
      status: latestRun.status,
      createdAt: toIsoString(latestRun.createdAt),
      summary: parsed.summary && typeof parsed.summary === "object" && !Array.isArray(parsed.summary)
        ? parsed.summary
        : {},
      issueTotal: rawIssues.length,
      issues: sortedIssues.slice(0, 5),
    };
  }

  const data: Record<string, unknown> = {
    statusDate,
    project: {
      id: project.id,
      name: project.name,
      status: project.status,
      startDate: project.startDate,
      expectedEndDate: project.expectedEndDate,
      ganttCalendarMode: project.ganttCalendarMode,
      revision: project.ganttRevision,
      ganttBaselineVersion: project.ganttBaselineVersion,
      ganttBaselineState: project.ganttBaselineState,
      ganttBaselinePublishedAt: toIsoString(project.ganttBaselinePublishedAt),
    },
    criticalTasks: criticalTasks.slice(0, 15),
    criticalTaskTotal,
    overdue: {
      count: overdueRows.length,
      milestoneCount: overdueMilestones,
      items: overdueRows.slice(0, 10),
    },
    resourceConflicts: resourceConflicts.slice(0, 10),
    resourceConflictTotal: resourceConflicts.length,
    resourceOptimization,
    baselineDrift,
    liveIssues: sortedLiveIssues,
    liveIssueTotal: liveIssues.length,
    latestAnalysisRun,
  };
  const snapshotHash = resourceAnalysis?.result.snapshotHash;
  const summary = [
    `计划分析：关键路径任务 ${Math.min(criticalTaskTotal, 15)}/${criticalTaskTotal}`,
    `延期任务 ${overdueRows.length} 条`,
    `资源冲突 ${resourceConflicts.length} 组`,
    `基线偏差 ${driftedBaselineRows.length} 条`,
    `实时问题 ${liveIssues.length} 个`,
    `WBS 修订号 ${project.ganttRevision}`,
    snapshotHash ? `快照 ${snapshotHash}` : "",
  ].filter(Boolean).join("，");
  return { data, summary };
};

const readEarnedValueSummary: ReadToolHandler = async ({ projectId, args }) => {
  const requestedDate = normalizeFilterText(args.statusDate);
  if (requestedDate && !isDateString(requestedDate)) {
    throw new AssistantReadToolError("INVALID_ARGS", "statusDate 必须为 yyyy-MM-dd 格式");
  }
  const statusDate = requestedDate || todayString();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, amountWan: true },
  });
  if (!project) throw new AssistantReadToolError("PRECONDITION_FAILED", "项目不存在");

  const [tasks, budgetItems] = await Promise.all([
    prisma.projectGanttTask.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.projectBudgetItem.findMany({
      where: { projectId },
      orderBy: [{ category: { sortOrder: "asc" } }, { sortOrder: "asc" }],
      include: { category: { select: { name: true, kind: true } } },
    }),
  ]);

  // 与 GET /api/projects/[id]/earned-value 保持同一成本分摊口径（复用 lib/earned-value 与 lib/project-budget-cost）。
  const contractAmount = Math.max(0, (project.amountWan ?? 0) * 10_000);
  const normalizedBudgetItems = budgetItems.map((item) => {
    const costInput = { ...item, kind: item.category.kind };
    return {
      id: item.id,
      title: item.title || item.person || item.groupName || item.category.name,
      categoryName: item.category.name,
      kind: item.category.kind,
      plannedCost: projectBudgetItemPlannedCost(costInput, contractAmount),
      hourlyCost: manpowerHourlyCost(costInput),
      plannedWorkHours: item.category.kind === "MANPOWER"
        ? Math.max(0, item.personMonths) * 21.75 * 8
        : 0,
    };
  });
  const budgetById = new Map(normalizedBudgetItems.map((item) => [item.id, item]));
  const parentIds = new Set(tasks.map((task) => task.parentId).filter((value): value is string => Boolean(value)));
  const leafTasks = tasks.filter((task) => !parentIds.has(task.id));
  const linkedTaskIdsByBudgetItem = new Map<string, string[]>();
  leafTasks.forEach((task) => {
    if (!task.budgetItemId || !budgetById.has(task.budgetItemId)) return;
    linkedTaskIdsByBudgetItem.set(task.budgetItemId, [
      ...(linkedTaskIdsByBudgetItem.get(task.budgetItemId) ?? []),
      task.id,
    ]);
  });
  const linkedBudgetIds = new Set(linkedTaskIdsByBudgetItem.keys());
  const unlinkedBudgetTotal = normalizedBudgetItems
    .filter((item) => !linkedBudgetIds.has(item.id))
    .reduce((sum, item) => sum + item.plannedCost, 0);
  const unlinkedTasks = leafTasks.filter((task) => !task.budgetItemId && !(task.budgetAtCompletion && task.budgetAtCompletion > 0));
  const taskWeight = (task: typeof tasks[number]) => Math.max(0, task.estimatedWorkHours ?? 0) || Math.max(1, task.durationDays) * 8;
  const unlinkedWeightTotal = unlinkedTasks.reduce((sum, task) => sum + taskWeight(task), 0);
  const manpowerItems = normalizedBudgetItems.filter((item) => item.kind === "MANPOWER" && item.hourlyCost > 0);
  const manpowerPlannedHours = manpowerItems.reduce((sum, item) => sum + item.plannedWorkHours, 0);
  const blendedHourlyCost = manpowerPlannedHours > 0
    ? manpowerItems.reduce((sum, item) => sum + item.plannedCost, 0) / manpowerPlannedHours
    : 0;

  const analysisTasks = tasks.map((task) => {
    const includeInTotals = !parentIds.has(task.id);
    const linkedBudget = task.budgetItemId ? budgetById.get(task.budgetItemId) : undefined;
    const linkedTasks = linkedBudget ? linkedTaskIdsByBudgetItem.get(linkedBudget.id) ?? [] : [];
    const linkedWeightTotal = linkedTasks.reduce((sum, taskId) => {
      const linkedTask = leafTasks.find((item) => item.id === taskId);
      return sum + (linkedTask ? taskWeight(linkedTask) : 0);
    }, 0);
    const allocatedBudget = linkedBudget && includeInTotals
      ? linkedBudget.plannedCost * taskWeight(task) / Math.max(linkedWeightTotal, taskWeight(task))
      : includeInTotals && unlinkedTasks.some((item) => item.id === task.id)
        ? unlinkedBudgetTotal * taskWeight(task) / Math.max(unlinkedWeightTotal, taskWeight(task))
        : 0;
    const budgetAtCompletion = task.budgetAtCompletion && task.budgetAtCompletion > 0
      ? task.budgetAtCompletion
      : allocatedBudget;
    const actualCost = task.actualCost && task.actualCost > 0
      ? task.actualCost
      : linkedBudget?.kind === "MANPOWER" && linkedBudget.hourlyCost > 0
        ? (task.actualWorkHours ?? 0) * linkedBudget.hourlyCost
        : !linkedBudget && blendedHourlyCost > 0
          ? (task.actualWorkHours ?? 0) * blendedHourlyCost
          : 0;
    return { ...task, budgetAtCompletion, actualCost, includeInTotals };
  });
  const analysis = calculateEarnedValue(analysisTasks, statusDate);
  const summary = analysis.summary;
  const scheduleAssessment = summary.spi === null
    ? "进度偏差无法计算（PV 为 0）"
    : summary.spi < 0.95
      ? `进度落后（SPI=${summary.spi.toFixed(2)} < 0.95）`
      : summary.spi > 1.05
        ? `进度超前（SPI=${summary.spi.toFixed(2)} > 1.05）`
        : `进度基本符合计划（SPI=${summary.spi.toFixed(2)}）`;
  const costAssessment = summary.cpi === null
    ? "成本偏差无法计算（AC 为 0）"
    : summary.cpi < 0.95
      ? `成本超支（CPI=${summary.cpi.toFixed(2)} < 0.95）`
      : summary.cpi > 1.05
        ? `成本节约（CPI=${summary.cpi.toFixed(2)} > 1.05）`
        : `成本基本符合预算（CPI=${summary.cpi.toFixed(2)}）`;
  const data: Record<string, unknown> = {
    statusDate,
    project: { id: project.id, name: project.name },
    pv: summary.pv,
    ev: summary.ev,
    ac: summary.ac,
    sv: summary.sv,
    cv: summary.cv,
    spi: summary.spi,
    cpi: summary.cpi,
    bac: summary.bac,
    etc: summary.typical.etc,
    eac: summary.typical.eac,
    vac: summary.typical.vac,
    tcpi: summary.tcpiBac,
    forecast: {
      typical: summary.typical,
      atypical: summary.atypical,
    },
    progress: {
      plannedProgress: summary.plannedProgress,
      actualProgress: summary.actualProgress,
      workBasisHours: summary.workBasisHours,
      plannedWorkHours: summary.plannedWorkHours,
      earnedWorkHours: summary.earnedWorkHours,
      actualWorkHours: summary.actualWorkHours,
    },
    taskCount: analysis.rows.length,
    assessment: {
      schedule: scheduleAssessment,
      cost: costAssessment,
      conclusion: `${scheduleAssessment}；${costAssessment}`,
    },
  };
  const summaryText = `挣值分析：PV=${summary.pv.toFixed(2)}，EV=${summary.ev.toFixed(2)}，AC=${summary.ac.toFixed(2)}，SV=${summary.sv.toFixed(2)}，CV=${summary.cv.toFixed(2)}，SPI=${summary.spi === null ? "N/A" : summary.spi.toFixed(2)}，CPI=${summary.cpi === null ? "N/A" : summary.cpi.toFixed(2)}；${scheduleAssessment}；${costAssessment}`;
  return { data, summary: summaryText };
};

const readMattersQuery: ReadToolHandler = async ({ projectId, args, limit, offset }) => {
  const keyword = normalizeFilterText(args.keyword);
  const owner = normalizeFilterText(args.owner);
  const priority = normalizeFilterText(args.priority);
  const health = normalizeFilterText(args.health);
  const onlyOpen = args.onlyOpen === true;
  const startDate = normalizeFilterText(args.startDate);
  const endDate = normalizeFilterText(args.endDate);
  if (startDate && !isDateString(startDate)) throw new AssistantReadToolError("INVALID_ARGS", "startDate 必须为 yyyy-MM-dd 格式");
  if (endDate && !isDateString(endDate)) throw new AssistantReadToolError("INVALID_ARGS", "endDate 必须为 yyyy-MM-dd 格式");

  const and: Prisma.WeeklyItemWhereInput[] = [];
  if (keyword) {
    and.push({
      OR: [
        { matterCode: { contains: keyword, mode: "insensitive" } },
        { title: { contains: keyword, mode: "insensitive" } },
        { description: { contains: keyword, mode: "insensitive" } },
        { owner: { contains: keyword, mode: "insensitive" } },
        { issueAndAction: { contains: keyword, mode: "insensitive" } },
      ],
    });
  }
  if (owner) and.push({ owner: { contains: owner, mode: "insensitive" } });
  if (priority) and.push({ priority });
  if (health) and.push({ health });
  if (onlyOpen) and.push({ progress: { lt: 100 } });
  if (startDate && endDate) and.push({ dueDate: { gte: startDate, lte: endDate } });
  else if (startDate) and.push({ dueDate: { gte: startDate } });
  else if (endDate) and.push({ dueDate: { not: "", lte: endDate } });
  const where: Prisma.WeeklyItemWhereInput = { projectId, ...(and.length > 0 ? { AND: and } : {}) };

  const [total, rows] = await Promise.all([
    prisma.weeklyItem.count({ where }),
    prisma.weeklyItem.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      skip: offset,
      take: limit,
      include: {
        ganttTask: { select: { taskCode: true } },
        ganttTaskLinks: { include: { ganttTask: { select: { taskCode: true } } } },
        riskItems: { select: { riskCode: true } },
        riskLinks: { include: { riskItem: { select: { riskCode: true } } } },
      },
    }),
  ]);
  const items = rows.map((row) => {
    const linkedTaskCodes = uniqueNonEmpty([
      ...row.ganttTaskLinks.map((link) => link.ganttTask?.taskCode),
      ...(row.ganttTaskLinks.length === 0 ? [row.ganttTask?.taskCode] : []),
    ]);
    const linkedRiskCodes = uniqueNonEmpty([
      ...row.riskLinks.map((link) => link.riskItem?.riskCode),
      ...(row.riskLinks.length === 0 ? row.riskItems.map((risk) => risk.riskCode) : []),
    ]);
    return {
      id: row.id,
      matterCode: row.matterCode,
      title: row.title,
      owner: row.owner,
      dueDate: row.dueDate,
      progress: row.progress,
      health: row.health,
      healthLabel: ITEM_HEALTH_LABEL[row.health as ItemHealth] ?? row.health,
      priority: row.priority,
      priorityLabel: ITEM_PRIORITY_LABEL[row.priority as ItemPriority] ?? row.priority,
      linkedTaskCodes,
      linkedRiskCodes,
    };
  });
  const hasMore = offset + items.length < total;
  const data: Record<string, unknown> = {
    total,
    hasMore,
    limit,
    offset,
    returned: items.length,
    items,
  };
  return { data, summary: `事项：共 ${total} 条，返回 ${items.length} 条${hasMore ? "（还有更多）" : ""}` };
};

const readRisksQuery: ReadToolHandler = async ({ projectId, args, limit, offset }) => {
  const keyword = normalizeFilterText(args.keyword);
  const level = normalizeFilterText(args.level);
  const status = normalizeFilterText(args.status);
  const owner = normalizeFilterText(args.owner);
  const and: Prisma.RiskRegisterItemWhereInput[] = [];
  if (keyword) {
    and.push({
      OR: [
        { riskCode: { contains: keyword, mode: "insensitive" } },
        { riskName: { contains: keyword, mode: "insensitive" } },
        { category: { contains: keyword, mode: "insensitive" } },
        { trigger: { contains: keyword, mode: "insensitive" } },
        { response: { contains: keyword, mode: "insensitive" } },
        { owner: { contains: keyword, mode: "insensitive" } },
      ],
    });
  }
  if (level) and.push({ level });
  if (status) and.push({ status });
  if (owner) and.push({ owner: { contains: owner, mode: "insensitive" } });
  const where: Prisma.RiskRegisterItemWhereInput = { projectId, ...(and.length > 0 ? { AND: and } : {}) };

  const [total, rows] = await Promise.all([
    prisma.riskRegisterItem.count({ where }),
    prisma.riskRegisterItem.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      skip: offset,
      take: limit,
      include: {
        weeklyItem: { select: { matterCode: true } },
        weeklyItemLinks: { include: { weeklyItem: { select: { matterCode: true } } } },
      },
    }),
  ]);
  const items = rows.map((row) => ({
    id: row.id,
    riskCode: row.riskCode,
    riskName: row.riskName,
    level: row.level,
    status: row.status,
    owner: row.owner,
    mitigationPlan: row.response,
    linkedMatterCodes: uniqueNonEmpty([
      ...row.weeklyItemLinks.map((link) => link.weeklyItem?.matterCode),
      ...(row.weeklyItemLinks.length === 0 ? [row.weeklyItem?.matterCode] : []),
    ]),
  }));
  const hasMore = offset + items.length < total;
  const data: Record<string, unknown> = {
    total,
    hasMore,
    limit,
    offset,
    returned: items.length,
    items,
  };
  return { data, summary: `风险：共 ${total} 条，返回 ${items.length} 条${hasMore ? "（还有更多）" : ""}` };
};

const readBudgetSummary: ReadToolHandler = async ({ user, projectId, args }) => {
  const categoryName = normalizeFilterText(args.categoryName);
  const keyword = normalizeFilterText(args.keyword);
  const includeItems = args.includeItems === true;
  const limit = readLimit(args);

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      name: true,
      amountWan: true,
      budgetSetting: { select: { contractAmount: true, profitTargetRate: true } },
    },
  });
  if (!project) throw new AssistantReadToolError("PRECONDITION_FAILED", "项目不存在");
  const [canViewContract, categories] = await Promise.all([
    userHasPermission(user, "project-info:core-view"),
    prisma.projectBudgetCategory.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: { items: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
    }),
  ]);
  const contractAmount = project.budgetSetting?.contractAmount ?? (project.amountWan ?? 0) * 10_000;
  const itemTitle = (item: { title: string; person: string; groupName: string }, categoryNameFallback: string) => (
    item.title || item.person || item.groupName || categoryNameFallback
  );
  const categoryNameFilter = categoryName.toLocaleLowerCase("zh-CN");
  const keywordFilter = keyword.toLocaleLowerCase("zh-CN");
  const matchesKeyword = (values: Array<string | null | undefined>) => (
    !keywordFilter || values.some((value) => String(value ?? "").toLocaleLowerCase("zh-CN").includes(keywordFilter))
  );

  const categorySummaries = categories
    .filter((category) => !categoryNameFilter || category.name.toLocaleLowerCase("zh-CN").includes(categoryNameFilter))
    .map((category) => {
      const subtotal = category.items.reduce(
        (sum, item) => sum + projectBudgetItemPlannedCost({ ...item, kind: category.kind }, contractAmount),
        0,
      );
      return {
        id: category.id,
        name: category.name,
        kind: category.kind,
        itemCount: category.items.length,
        subtotal,
      };
    });
  const totalBudget = categories.reduce((sum, category) => (
    sum + category.items.reduce(
      (categorySum, item) => categorySum + projectBudgetItemPlannedCost({ ...item, kind: category.kind }, contractAmount),
      0,
    )
  ), 0);
  const filteredSubtotal = categorySummaries.reduce((sum, category) => sum + category.subtotal, 0);

  const flatItems = categories
    .filter((category) => !categoryNameFilter || category.name.toLocaleLowerCase("zh-CN").includes(categoryNameFilter))
    .flatMap((category) => category.items
      .filter((item) => {
        const title = itemTitle(item, category.name);
        return matchesKeyword([title, item.person, item.groupName, item.remark, category.name]);
      })
      .map((item) => ({
        id: item.id,
        categoryId: category.id,
        categoryName: category.name,
        kind: category.kind,
        title: itemTitle(item, category.name),
        person: item.person,
        remark: item.remark,
        currentRate: item.currentRate,
        subtotal: projectBudgetItemPlannedCost({ ...item, kind: category.kind }, contractAmount),
      })));
  const itemTotal = flatItems.length;
  const pageItems = includeItems ? flatItems.slice(0, limit) : [];
  const hasMore = includeItems && pageItems.length < itemTotal;

  const data: Record<string, unknown> = {
    project: { id: project.id, name: project.name },
    contractAmount: canViewContract ? contractAmount : null,
    contractAmountHidden: !canViewContract,
    contractAmountUnit: "元",
    profitTargetRate: canViewContract ? project.budgetSetting?.profitTargetRate ?? null : null,
    totalBudget,
    filteredSubtotal,
    categories: categorySummaries,
    includeItems,
    itemTotal,
    limit,
    hasMore,
    returned: pageItems.length,
    items: pageItems,
  };
  const summary = `预算：${categorySummaries.length} 个分类，合计 ${totalBudget.toFixed(2)} 元，明细 ${itemTotal} 条${includeItems ? `，返回 ${pageItems.length} 条` : ""}${canViewContract ? "" : "（合同金额已按权限隐藏）"}`;
  return { data, summary };
};

const readMembersAndDocs: ReadToolHandler = async ({ projectId, args, runtime, signal, limit, offset }) => {
  const scope = normalizeFilterText(args.scope);
  const query = normalizeFilterText(args.query);

  if (scope === "members") {
    const where: Prisma.ProjectMemberWhereInput = {
      projectId,
      ...(query
        ? {
            OR: [
              { personName: { contains: query, mode: "insensitive" } },
              { roleName: { contains: query, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.projectMember.count({ where }),
      prisma.projectMember.findMany({
        where,
        orderBy: [{ roleName: "asc" }, { personName: "asc" }],
        skip: offset,
        take: limit,
        select: {
          id: true,
          personName: true,
          roleName: true,
          accountId: true,
          capacityHoursPerDay: true,
          maxConcurrentAssignments: true,
        },
      }),
    ]);
    const items = rows.map((row) => ({
      memberId: row.id,
      personName: row.personName,
      roleName: row.roleName,
      accountId: row.accountId,
      capacityHoursPerDay: row.capacityHoursPerDay,
      maxConcurrentAssignments: row.maxConcurrentAssignments,
    }));
    const hasMore = offset + items.length < total;
    return {
      data: { scope, total, hasMore, limit, offset, returned: items.length, items },
      summary: `项目成员：共 ${total} 人，返回 ${items.length} 人${hasMore ? "（还有更多）" : ""}`,
    };
  }

  if (scope === "documents") {
    const where: Prisma.ProjectDocumentFileWhereInput = {
      projectId,
      ...(query
        ? {
            OR: [
              { originalName: { contains: query, mode: "insensitive" } },
              { directoryKey: { contains: query, mode: "insensitive" } },
              { uploadedBy: { contains: query, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [total, rows, directoryRows] = await Promise.all([
      prisma.projectDocumentFile.count({ where }),
      prisma.projectDocumentFile.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: offset,
        take: limit,
        select: {
          id: true,
          originalName: true,
          directoryKey: true,
          mimeType: true,
          sizeBytes: true,
          uploadedBy: true,
          createdAt: true,
        },
      }),
      prisma.projectDocumentFile.findMany({
        where: query ? { projectId } : where,
        select: { directoryKey: true },
      }),
    ]);
    const directoryCounts = new Map<string, number>();
    directoryRows.forEach((row) => {
      directoryCounts.set(row.directoryKey, (directoryCounts.get(row.directoryKey) ?? 0) + 1);
    });
    const directories = [...directoryCounts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, 20)
      .map(([directoryKey, count]) => ({ directoryKey, count }));
    const items = rows.map((row) => ({
      documentId: row.id,
      name: row.originalName,
      directoryKey: row.directoryKey,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      uploadedBy: row.uploadedBy,
      createdAt: toIsoString(row.createdAt),
    }));
    const hasMore = offset + items.length < total;
    return {
      data: { scope, total, hasMore, limit, offset, returned: items.length, directories, items },
      summary: `项目文档：共 ${total} 份，返回 ${items.length} 份${hasMore ? "（还有更多）" : ""}`,
    };
  }

  if (scope === "rag") {
    if (!query) throw new AssistantReadToolError("INVALID_ARGS", "scope=rag 时必须提供 query 检索关键词");
    let resolvedRuntime = runtime;
    if (!resolvedRuntime) {
      try {
        resolvedRuntime = await loadAssistantRuntimeConfig();
      } catch {
        resolvedRuntime = undefined;
      }
    }
    const available = Boolean(
      resolvedRuntime?.retrievalEnabled
      && resolvedRuntime?.ragliteBaseUrl
      && resolvedRuntime?.embeddingProvider,
    );
    if (!available || !resolvedRuntime) {
      return {
        data: {
          scope,
          query,
          available: false,
          total: 0,
          hasMore: false,
          limit,
          returned: 0,
          chunks: [],
          note: "当前未启用或未配置知识库检索（RAGLite），无法检索项目知识库片段",
        },
        summary: "知识库检索未启用或未配置",
      };
    }
    const result = await queryRagLite(
      { query, projectId, categories: [...RAG_QUERY_CATEGORIES] },
      resolvedRuntime,
      signal,
    );
    if (!result) {
      return {
        data: {
          scope,
          query,
          available: false,
          total: 0,
          hasMore: false,
          limit,
          returned: 0,
          chunks: [],
          note: "知识库检索服务不可用或调用失败",
        },
        summary: "知识库检索不可用",
      };
    }
    const chunks = (result.chunks ?? []).map((chunk) => ({
      content: chunk.content,
      metadata: chunk.metadata ?? {},
    }));
    const pageChunks = chunks.slice(0, limit);
    const hasMore = pageChunks.length < chunks.length;
    return {
      data: {
        scope,
        query,
        available: true,
        total: chunks.length,
        hasMore,
        limit,
        returned: pageChunks.length,
        ...(result.answer ? { answer: result.answer } : {}),
        chunks: pageChunks,
      },
      summary: `知识库检索：命中 ${chunks.length} 个片段，返回 ${pageChunks.length} 个${hasMore ? "（还有更多）" : ""}`,
    };
  }

  throw new AssistantReadToolError("INVALID_ARGS", "scope 必须为 members、documents 或 rag 之一");
};

const offsetSchema: AssistantToolJsonSchemaProperty = {
  type: "number",
  description: "分页偏移量，从 0 开始，默认 0",
  minimum: 0,
};

const limitSchema: AssistantToolJsonSchemaProperty = {
  type: "number",
  description: "返回条数上限，默认 20，最大 50（超过 50 自动按 50 处理）",
  minimum: 1,
  maximum: 50,
};

export const ASSISTANT_READ_TOOLS: readonly AssistantReadToolDefinition[] = [
  {
    name: "read.project.summary",
    label: "项目概况",
    description: "读取当前项目的基本信息、状态、时间范围与各模块统计计数（合同金额仅对具备 project-info:core-view 权限的账号展示；预算计数仅对具备 project-budget:view 的账号展示）。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["project-info:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "项目 ID（可选；默认使用当前会话项目，若提供必须与当前项目一致）",
          minLength: 1,
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.gantt.tasks",
    label: "甘特任务查询",
    description: "按关键词、负责人、状态、层级或任务编号分页查询甘特任务，返回任务 ID、Task 编号、任务名称、负责人、计划起止日期、进度、父任务编号与是否关键路径任务。返回 total/hasMore；单次最多 50 条且响应不超过 12KB。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["project-gantt:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "按任务编号、任务名称、描述或负责人模糊匹配" },
        ownerName: { type: "string", description: "按负责人姓名（含父任务负责人汇总）模糊匹配" },
        status: {
          type: "string",
          enum: ["ALL", "DELAYED", "INCOMPLETE", "MILESTONE"],
          description: "任务状态筛选：ALL 全部 / DELAYED 已延期未完成 / INCOMPLETE 未完成 / MILESTONE 里程碑",
        },
        depth: { type: "number", description: "按 WBS 层级过滤（1 为一级任务）", minimum: 1, maximum: 20 },
        taskCodes: {
          type: "array",
          items: { type: "string" },
          description: "按任务编号（Task 编号，如 Task2.1）精确过滤",
          minItems: 1,
          maxItems: 50,
        },
        limit: limitSchema,
        offset: offsetSchema,
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.schedule.analysis",
    label: "计划分析观察",
    description: "读取当前计划的进度分析观察：关键路径任务 Top 15、延期/超期汇总、资源冲突列表、基线偏差摘要、实时计划问题以及最新一次计划分析记录（含可用于 risk.create.from-analysis / todo.create.batch / schedule.analysis.export 的 analysisRunId 与问题清单），并返回 gantt.resource.optimize 所需的 revision 与 snapshotHash。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["project-gantt:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        includeResourceConflicts: {
          type: "boolean",
          description: "是否计算资源冲突与自动排期快照（默认 true；关闭后 resourceOptimization.snapshotHash 为空）",
        },
        includeBaselineDrift: {
          type: "boolean",
          description: "是否计算基线偏差摘要（默认 true）",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.earned_value.summary",
    label: "挣值分析摘要",
    description: "读取项目挣值分析摘要：PV、EV、AC、SV、CV、SPI、CPI、BAC、EAC、ETC、VAC、TCPI 与进度/成本偏差定性。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["earned-value:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        statusDate: {
          type: "string",
          description: "挣值计算的状态日期，格式 yyyy-MM-dd；默认今天",
          minLength: 10,
          maxLength: 10,
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.matters.query",
    label: "项目事项查询",
    description: "分页查询项目事项（Matter），可按关键词、负责人、优先级、健康度、是否未完成与截止日期范围过滤，返回事项 ID、Matter 编号、标题、负责人、截止日期、进度、健康度以及关联的 Task/Risk 编号。返回 total/hasMore；只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["weekly-items:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "按 Matter 编号、标题、描述、负责人或问题措施模糊匹配" },
        owner: { type: "string", description: "按负责人姓名模糊匹配" },
        priority: {
          type: "string",
          enum: ["LOW", "NORMAL", "HIGH", "URGENT"],
          description: "优先级筛选：LOW 低 / NORMAL 普通 / HIGH 高 / URGENT 紧急",
        },
        health: {
          type: "string",
          enum: ["HEALTHY", "AT_RISK", "OFF_TRACK", "UNKNOWN"],
          description: "健康度筛选：HEALTHY 健康 / AT_RISK 有风险 / OFF_TRACK 偏离 / UNKNOWN 未知",
        },
        onlyOpen: { type: "boolean", description: "是否只看未完成事项（progress < 100）" },
        startDate: {
          type: "string",
          description: "截止日期下界，格式 yyyy-MM-dd（按 dueDate 过滤）",
          minLength: 10,
          maxLength: 10,
        },
        endDate: {
          type: "string",
          description: "截止日期上界，格式 yyyy-MM-dd（按 dueDate 过滤）",
          minLength: 10,
          maxLength: 10,
        },
        limit: limitSchema,
        offset: offsetSchema,
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.risks.query",
    label: "风险查询",
    description: "分页查询风险登记册，可按关键词、等级、跟踪状态、负责人过滤，返回风险 ID、Risk 编号、名称、等级、状态、负责人、应对措施及关联事项编号。返回 total/hasMore；只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["risk-register:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "按 Risk 编号、风险名称、类别、触发条件、应对措施或负责人模糊匹配" },
        level: {
          type: "string",
          enum: ["高", "中", "低"],
          description: "风险等级筛选",
        },
        status: {
          type: "string",
          enum: ["识别中", "跟踪中", "处理中", "已关闭"],
          description: "风险跟踪状态筛选",
        },
        owner: { type: "string", description: "按责任人姓名模糊匹配" },
        limit: limitSchema,
        offset: offsetSchema,
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.budget.summary",
    label: "预算摘要",
    description: "读取项目预算分类汇总与明细（合同金额仅对具备 project-info:core-view 权限的账号展示），支持按分类名称、关键词过滤并分页返回预算明细。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["project-budget:view"],
    permissionMode: "ALL",
    parameters: {
      type: "object",
      properties: {
        categoryName: { type: "string", description: "按预算分类名称模糊过滤" },
        keyword: { type: "string", description: "按预算明细标题、人员、组别、备注或分类名称模糊过滤" },
        includeItems: { type: "boolean", description: "是否返回预算明细条目（默认 false，仅返回分类汇总）" },
        limit: limitSchema,
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "read.members.and_docs",
    label: "成员/文档/知识库",
    description: "读取项目组成员（scope=members，需要 project-members:view）、项目文档目录（scope=documents，需要 project-documents:view），或检索项目知识库片段（scope=rag，需要 project-documents:view）。只读，不修改任何数据。",
    riskLevel: "READ",
    permissions: ["project-members:view", "project-documents:view"],
    permissionMode: "ANY",
    scopePermissions: {
      members: ["project-members:view"],
      documents: ["project-documents:view"],
      rag: ["project-documents:view"],
    },
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["members", "documents", "rag"],
          description: "查询范围：members 项目成员 / documents 项目文档目录 / rag 项目知识库检索",
        },
        query: {
          type: "string",
          description: "members 按姓名/角色过滤，documents 按文件名/目录/上传人过滤，rag 为检索关键词（scope=rag 时必填）",
          maxLength: 200,
        },
        limit: limitSchema,
      },
      required: ["scope"],
      additionalProperties: false,
    },
  },
];

const READ_TOOL_HANDLERS: Record<AssistantReadToolName, ReadToolHandler> = {
  "read.project.summary": readProjectSummary,
  "read.gantt.tasks": readGanttTasks,
  "read.schedule.analysis": readScheduleAnalysis,
  "read.earned_value.summary": readEarnedValueSummary,
  "read.matters.query": readMattersQuery,
  "read.risks.query": readRisksQuery,
  "read.budget.summary": readBudgetSummary,
  "read.members.and_docs": readMembersAndDocs,
};

export const isAssistantReadToolName = (value: unknown): value is AssistantReadToolName => (
  typeof value === "string" && (ASSISTANT_READ_TOOL_NAMES as readonly string[]).includes(value)
);

export const listAssistantReadTools = (): readonly AssistantReadToolDefinition[] => ASSISTANT_READ_TOOLS;

export const getAssistantReadTool = (toolName: string): AssistantReadToolDefinition | null => (
  ASSISTANT_READ_TOOLS.find((tool) => tool.name === toolName) ?? null
);

export const getAssistantReadToolOpenAISchemas = (): AssistantOpenAIToolSchema[] => (
  ASSISTANT_READ_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
);

const checkBaseToolPermissions = async (
  user: AuthenticatedUser,
  tool: AssistantReadToolDefinition,
): Promise<string | null> => {
  const checks = await Promise.all(tool.permissions.map(async (permission) => ({
    permission,
    granted: await userHasPermission(user, permission),
  })));
  const granted = checks.filter((item) => item.granted).map((item) => item.permission);
  const missing = checks.filter((item) => !item.granted).map((item) => item.permission);
  if (tool.permissionMode === "ANY") {
    if (granted.length > 0) return null;
    return `当前账号缺少调用 ${tool.name} 所需的模块权限（需要 ${tool.permissions.join(" 或 ")} 之一）`;
  }
  if (missing.length === 0) return null;
  return `当前账号缺少调用 ${tool.name} 所需的模块权限：${missing.join("、")}`;
};

const checkReadToolScopePermissions = async (
  user: AuthenticatedUser,
  tool: AssistantReadToolDefinition,
  args: Record<string, unknown>,
): Promise<string | null> => {
  if (!tool.scopePermissions) return null;
  const scope = typeof args.scope === "string" ? args.scope : "";
  const required = tool.scopePermissions[scope];
  if (!required || required.length === 0) return null;
  const checks = await Promise.all(required.map(async (permission) => ({
    permission,
    granted: await userHasPermission(user, permission),
  })));
  const missing = checks.filter((item) => !item.granted).map((item) => item.permission);
  if (missing.length === 0) return null;
  return `当前账号缺少查看范围 ${scope} 所需的模块权限：${missing.join("、")}`;
};

const failure = (
  toolName: string,
  errorCode: AssistantReadToolErrorCode,
  error: string,
  validationErrors?: string[],
): AssistantReadToolFailure => ({
  ok: false,
  toolName,
  riskLevel: "READ",
  error,
  errorCode,
  summary: `只读工具 ${toolName} 调用失败：${error}`,
  ...(validationErrors && validationErrors.length > 0 ? { validationErrors } : {}),
});

/**
 * 统一只读工具执行入口：权限（项目访问 + 功能权限树）→ 参数强校验/分页上限 → 只读查询 → 12KB 保护。
 * 绝不写库；任何失败均返回结构化结果而不是抛异常。
 */
export const executeAssistantReadTool = async (
  params: ExecuteAssistantReadToolParams,
): Promise<AssistantReadToolResult> => {
  const tool = getAssistantReadTool(params.toolName);
  if (!tool) {
    return failure(params.toolName, "TOOL_NOT_FOUND", `不支持的只读工具：${params.toolName}`);
  }
  if (!params.user?.userId) {
    return failure(tool.name, "PROJECT_ACCESS_DENIED", "缺少有效的当前用户信息");
  }
  const rawArgs = params.args ?? {};
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return failure(tool.name, "INVALID_ARGS", "工具参数必须是 JSON 对象", ["工具参数必须是 JSON 对象"]);
  }
  const argProjectId = typeof rawArgs.projectId === "string" ? rawArgs.projectId.trim() : "";
  const contextProjectId = String(params.projectId ?? "").trim();
  if (argProjectId && contextProjectId && argProjectId !== contextProjectId) {
    return failure(
      tool.name,
      "INVALID_ARGS",
      "args.projectId 与当前会话项目不一致，只允许读取当前项目数据",
      ["args.projectId 与当前会话项目不一致"],
    );
  }
  const projectId = contextProjectId || argProjectId;
  if (!projectId) {
    return failure(tool.name, "INVALID_ARGS", "缺少项目编号 projectId", ["缺少项目编号 projectId"]);
  }

  if (!(await hasProjectAccess(params.user, projectId))) {
    return failure(tool.name, "PROJECT_ACCESS_DENIED", "当前账号无权访问该项目");
  }

  const basePermissionError = await checkBaseToolPermissions(params.user, tool);
  if (basePermissionError) {
    return failure(tool.name, "PERMISSION_DENIED", basePermissionError);
  }

  const { args } = preprocessReadToolArgs(rawArgs);
  const validationErrors = validateReadToolArgs(tool.parameters, args);
  if (validationErrors.length > 0) {
    return failure(tool.name, "INVALID_ARGS", validationErrors.join("；"), validationErrors);
  }

  const scopePermissionError = await checkReadToolScopePermissions(params.user, tool, args);
  if (scopePermissionError) {
    return failure(tool.name, "PERMISSION_DENIED", scopePermissionError);
  }

  try {
    const result = await READ_TOOL_HANDLERS[tool.name]({
      user: params.user,
      projectId,
      args,
      runtime: params.runtime,
      signal: params.signal,
      limit: readLimit(args),
      offset: readOffset(args),
    });
    const enforced = enforceAssistantReadToolResponseLimit(result.data);
    return {
      ok: true,
      toolName: tool.name,
      riskLevel: "READ",
      data: enforced.data,
      summary: result.summary,
    };
  } catch (error) {
    if (error instanceof AssistantReadToolError) {
      return failure(tool.name, error.errorCode, error.message);
    }
    const message = error instanceof Error ? error.message : "未知错误";
    return failure(tool.name, "INTERNAL_ERROR", `读取项目数据失败：${message.slice(0, 300)}`);
  }
};
