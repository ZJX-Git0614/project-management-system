import {
  callAssistantProviderWithTools,
} from "@/lib/assistant-provider-client";
import type {
  AssistantAgentActionView,
  AssistantAgentExecuteActionResult,
  AssistantAgentLoopDeps,
  AssistantAgentProposeActionResult,
  AssistantAgentReadToolResult,
  AssistantAgentToolDescriptor,
} from "@/lib/assistant-agent-loop";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

/**
 * P2.5 Agent Loop 默认依赖装配（生产环境接线）。
 *
 * 负责把 ReAct 循环与真实的 Provider Client / 8 个 Read Tools / 有权限且启用的 Write Tools /
 * proposeAssistantActionFromArgs / 执行层（executeAssistantActionAndAdvancePlan）/ 服务端历史连接起来。
 * 循环本身只依赖 `AssistantAgentLoopDeps` 接口，单元测试通过注入替身即可完全离线运行。
 *
 * 所有重型模块（read-tools / assistant-actions / assistant-plans / prisma）均按需动态 import，
 * 避免纯文本问答或单测加载无关依赖。
 */

type ReadToolSchemaLike = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};

type WriteToolSchemaLike = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};

const toParametersRecord = (parameters: unknown): Record<string, unknown> => (
  parameters && typeof parameters === "object" && !Array.isArray(parameters)
    ? parameters as Record<string, unknown>
    : { type: "object", properties: {} }
);

/** 8 个 Read Tools 的 OpenAI tools 定义（name/description/parameters）。 */
export const listReadToolDescriptors = async (): Promise<AssistantAgentToolDescriptor[]> => {
  const { getAssistantReadToolOpenAISchemas } = await import("@/lib/assistant-read-tools");
  const schemas = getAssistantReadToolOpenAISchemas() as unknown as ReadToolSchemaLike[];
  return schemas.map((schema) => ({
    name: schema.function.name,
    kind: "READ" as const,
    description: schema.function.description,
    parameters: toParametersRecord(schema.function.parameters),
  }));
};

/**
 * 当前用户有权限且运行时已启用的 Write Tools 定义。
 * - getAssistantWriteToolOpenAISchemas(runtime) 只按 agentEnabledToolIds 过滤；
 * - 这里再按工具 permissions（ALL）叠加 userHasPermission，并对权限键查询做单次缓存。
 */
export const listWriteToolDescriptors = async (params: {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
}): Promise<AssistantAgentToolDescriptor[]> => {
  // 管理员停用 Agent 模式时不向模型下发任何写工具（只读问答仍可用），
  // 与 proposeAssistantActionFromArgs 的 RUNTIME_DISABLED 校验保持一致。
  if (!params.runtime.agentEnabled) return [];
  const [{ getAssistantToolDefinition, getAssistantWriteToolOpenAISchemas }, { userHasPermission }] = await Promise.all([
    import("@/lib/assistant-settings"),
    import("@/lib/server-auth"),
  ]);
  const permissionCache = new Map<string, boolean>();
  const hasPermission = async (permission: string) => {
    if (!permissionCache.has(permission)) {
      permissionCache.set(permission, await userHasPermission(params.user, permission).catch(() => false));
    }
    return permissionCache.get(permission) ?? false;
  };

  const schemas = getAssistantWriteToolOpenAISchemas(params.runtime) as unknown as WriteToolSchemaLike[];
  const descriptors: AssistantAgentToolDescriptor[] = [];
  for (const schema of schemas) {
    const definition = getAssistantToolDefinition(schema.function.name);
    if (!definition) continue;
    const permissions = definition.permissions ?? [];
    let allowed = true;
    for (const permission of permissions) {
      if (!(await hasPermission(permission))) {
        allowed = false;
        break;
      }
    }
    if (!allowed) continue;
    descriptors.push({
      name: schema.function.name,
      kind: "WRITE",
      description: schema.function.description,
      parameters: toParametersRecord(schema.function.parameters),
      label: definition.label,
      riskLevel: definition.riskLevel,
    });
  }
  return descriptors;
};

const executeReadTool: AssistantAgentLoopDeps["executeReadTool"] = async (params): Promise<AssistantAgentReadToolResult> => {
  const { executeAssistantReadTool } = await import("@/lib/assistant-read-tools");
  const result = await executeAssistantReadTool({
    user: params.user,
    projectId: params.projectId,
    toolName: params.toolName,
    args: params.args,
    runtime: params.runtime,
    signal: params.signal,
  });
  if (result.ok) {
    return {
      ok: true,
      toolName: result.toolName,
      data: result.data,
      summary: result.summary,
    };
  }
  return {
    ok: false,
    toolName: result.toolName,
    error: result.error,
    errorCode: result.errorCode,
    summary: result.summary,
  };
};

const proposeActionFromArgs: AssistantAgentLoopDeps["proposeActionFromArgs"] = async (params): Promise<AssistantAgentProposeActionResult> => {
  const { proposeAssistantActionFromArgs } = await import("@/lib/assistant-actions");
  const result = await proposeAssistantActionFromArgs({
    user: params.user,
    projectId: params.projectId,
    runtime: params.runtime,
    toolId: params.toolId,
    args: params.args,
    reasonSummary: params.reasonSummary,
    planStepId: params.planStepId,
    planId: params.planId,
  });
  return result;
};

/**
 * 自动执行写操作：
 * - 通过 AssistantActionRun 主键读取落库的 PROPOSED 动作（含 argsJson/planId/planStepId）；
 * - 调用 executeAssistantActionAndAdvancePlan（内部对非计划动作等价于 executeAssistantAction）；
 * - 多步计划下一动作需确认时返回 nextAction/plan 供循环暂停输出确认卡；
 * - 执行失败时读取最新动作状态并返回 error，由循环回喂模型或向用户说明。
 */
const executeAction: AssistantAgentLoopDeps["executeAction"] = async (params): Promise<AssistantAgentExecuteActionResult> => {
  const [{ prisma }, { serializeAssistantAction }, { executeAssistantActionAndAdvancePlan }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/assistant-actions"),
    import("@/lib/assistant-plans"),
  ]);
  const pending = await prisma.assistantActionRun.findUniqueOrThrow({ where: { id: params.action.id } });
  try {
    const execution = await executeAssistantActionAndAdvancePlan(pending, params.user);
    return {
      action: execution.action as AssistantAgentActionView,
      nextAction: execution.nextAction as AssistantAgentActionView | undefined,
      plan: execution.plan,
    };
  } catch (error) {
    const failed = await prisma.assistantActionRun.findUnique({ where: { id: params.action.id } }).catch(() => null);
    const failedView = failed
      ? serializeAssistantAction(failed) as AssistantAgentActionView
      : { ...params.action, status: "FAILED" };
    return {
      action: failedView,
      error: error instanceof Error ? error.message : "写操作执行失败",
    };
  }
};

const createPlan: NonNullable<AssistantAgentLoopDeps["createPlan"]> = async (params) => {
  const { createAssistantPlanFromProposedAction } = await import("@/lib/assistant-plans");
  return createAssistantPlanFromProposedAction({
    user: params.user,
    projectId: params.projectId,
    runtime: params.runtime,
    title: params.title,
    goal: params.goal,
    firstAction: params.firstAction,
    firstActionArgs: params.firstActionArgs,
    firstActionCommand: params.firstActionCommand,
    remainingSteps: params.remainingSteps,
  });
};

const loadHistory: NonNullable<AssistantAgentLoopDeps["loadHistory"]> = async (params) => {
  const { loadAssistantConversationHistory } = await import("@/lib/assistant-history");
  return loadAssistantConversationHistory({
    userId: params.user.userId,
    projectId: params.projectId,
    historyLimit: params.historyLimit,
  });
};

/** 创建一组完整的生产默认依赖，供 `runAssistantAgentLoop` 在未注入替身时使用。 */
export const createDefaultAssistantAgentLoopDeps = (): AssistantAgentLoopDeps => ({
  callProvider: (params) => callAssistantProviderWithTools(params),
  listReadTools: () => listReadToolDescriptors(),
  listWriteTools: (params) => listWriteToolDescriptors(params),
  executeReadTool,
  proposeActionFromArgs: proposeActionFromArgs,
  executeAction,
  createPlan,
  loadHistory,
});
