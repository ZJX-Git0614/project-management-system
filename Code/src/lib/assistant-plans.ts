import type { AssistantActionRun, AssistantPlanRun, AssistantPlanStep } from "@prisma/client";

import { shouldAutoExecuteAssistantAction } from "@/lib/assistant-access";
import { executeAssistantActionWithRecovery } from "@/lib/assistant-action-execution";
import {
  isScheduleComparisonRequest,
  proposeAssistantAction,
  proposeAssistantActionFromArgs,
  serializeAssistantAction,
  type AssistantActionView,
} from "@/lib/assistant-actions";
import {
  getAssistantToolDefinition,
  loadAssistantRuntimeConfig,
  type AssistantRuntimeConfig,
} from "@/lib/assistant-settings";
import { prisma } from "@/lib/prisma";
import { userHasPermission, type AuthenticatedUser } from "@/lib/server-auth";

export type AssistantWorkflowStepSeed = {
  toolId: string;
  title: string;
  command: string;
  args?: Record<string, unknown>;
  dependsOn: number[];
};

export type AssistantPlanStepView = {
  id: string;
  stepIndex: number;
  toolId: string;
  title: string;
  status: string;
  riskLevel: string;
  attemptCount: number;
  maxAttempts: number;
  errorCode?: string;
  errorMessage?: string;
  verification?: Record<string, unknown>;
};

export type AssistantPlanView = {
  id: string;
  title: string;
  goal: string;
  status: string;
  currentStepIndex: number;
  expiresAt: string;
  errorCode?: string;
  errorMessage?: string;
  result?: Record<string, unknown>;
  steps: AssistantPlanStepView[];
};

export type AssistantPlanActionView = AssistantActionView & { plan?: AssistantPlanView };

const parseObject = (value: string) => {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

// ---------------------------------------------------------------------------
// P2.5 多步计划步骤间输出注入：`{{steps.0.output.createdMatterCode}}` 模板解析
// ---------------------------------------------------------------------------

export type AssistantPlanTemplateStep = {
  stepIndex?: number;
  output?: Record<string, unknown>;
};

export type AssistantPlanTemplateContext = {
  steps?: AssistantPlanTemplateStep[];
  previousStepOutputs?: Record<string, unknown>;
};

export type AssistantPlanTemplateResolution = {
  value: unknown;
  unresolved: string[];
};

const resolveTemplatePath = (source: unknown, path: string): unknown => {
  if (!path) return source;
  const segments = path.split(/[.[\]]+/).filter(Boolean);
  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (typeof current === "object") {
      if (!Object.hasOwn(current as Record<string, unknown>, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
};

const resolvePlanTemplateExpression = (
  expression: string,
  context: AssistantPlanTemplateContext,
): unknown => {
  const normalized = expression.trim().replace(/\[(\d+)\]/g, ".$1");
  const stepMatch = normalized.match(/^steps\.(\d+)\.output(?:\.(.+))?$/);
  if (stepMatch) {
    const stepIndex = Number(stepMatch[1]);
    const step = context.steps?.find((item) => item.stepIndex === stepIndex) ?? context.steps?.[stepIndex];
    const output = step?.output ?? {};
    return resolveTemplatePath(output, stepMatch[2] ?? "");
  }
  const previousMatch = normalized.match(/^(?:previousStepOutputs|previousStepOutput|previous|prev)\.(.+)$/);
  if (previousMatch) return resolveTemplatePath(context.previousStepOutputs ?? {}, previousMatch[1]);
  return undefined;
};

/**
 * 解析步骤参数中的模板引用：
 * - `{{steps.0.output.createdMatterCode}}` / `{{steps[0].output.riskId}}`
 * - `{{previousStepOutputs.xxx}}` / `{{prev.xxx}}`
 *
 * 整个字符串是单个模板且解析结果为非字符串时保留原始类型（数字/对象/数组）；
 * 无法解析的引用保留原文并记录在 `unresolved` 中，供调用方阻断该步骤。
 */
export const resolveAssistantPlanTemplates = (
  value: unknown,
  context: AssistantPlanTemplateContext,
): AssistantPlanTemplateResolution => {
  const unresolved: string[] = [];
  const resolveString = (input: string): unknown => {
    const exact = input.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
    if (exact) {
      const resolved = resolvePlanTemplateExpression(exact[1], context);
      if (resolved === undefined) {
        unresolved.push(input);
        return input;
      }
      return resolved;
    }
    return input.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, expression: string) => {
      const resolved = resolvePlanTemplateExpression(expression, context);
      if (resolved === undefined) {
        unresolved.push(match);
        return match;
      }
      return typeof resolved === "string" ? resolved : JSON.stringify(resolved);
    });
  };
  const walk = (input: unknown): unknown => {
    if (typeof input === "string") return resolveString(input);
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>).map(([key, item]) => [key, walk(item)]),
      );
    }
    return input;
  };
  return { value: walk(value), unresolved };
};

/**
 * 把执行结果补充为可供下一步模板引用的 outputJson：
 * 兼容执行层 `resultJson` 里只有 `message` + `weeklyItemId/taskId/riskId` 的现状，
 * 从 message 中解析 `Matter018` / `Task3` / `Risk005` 并补充
 * `matterCode/taskCode/riskCode` 与 `createdMatterCode/createdTaskCode/createdRiskCode` 等别名。
 */
export const deriveAssistantPlanStepOutput = (toolId: string, resultJson: string): string => {
  const result = parseObject(resultJson);
  if (Object.keys(result).length === 0) return resultJson || "{}";
  const message = typeof result.message === "string" ? result.message : "";
  const codeMatch = message.match(/(?:Matter|Task|Risk|Todo)[-_]?\d+/i);
  const parsedCode = codeMatch ? codeMatch[0].replace("_", "") : "";
  const aliases: Record<string, unknown> = {};
  const setAlias = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    if (key in result || key in aliases) return;
    aliases[key] = value;
  };
  const firstId = [result.weeklyItemId, result.taskId, result.riskId, result.todoId, result.artifactId]
    .find((item) => typeof item === "string" && item);
  setAlias("createdId", firstId);
  if (toolId.startsWith("weekly.") || toolId.startsWith("matter.")) {
    const matterCode = typeof result.matterCode === "string" ? result.matterCode : parsedCode;
    if (parsedCode && typeof result.matterCode !== "string") setAlias("matterCode", parsedCode);
    setAlias("createdMatterCode", matterCode);
    setAlias("createdMatterId", result.weeklyItemId);
  }
  if (toolId.startsWith("gantt.") || toolId.startsWith("task.")) {
    const taskCode = typeof result.taskCode === "string" ? result.taskCode : parsedCode;
    if (parsedCode && typeof result.taskCode !== "string") setAlias("taskCode", parsedCode);
    setAlias("createdTaskCode", taskCode);
    setAlias("createdTaskId", result.taskId);
  }
  if (toolId.startsWith("risk.")) {
    const riskCode = typeof result.riskCode === "string" ? result.riskCode : parsedCode;
    if (parsedCode && typeof result.riskCode !== "string") setAlias("riskCode", parsedCode);
    setAlias("createdRiskCode", riskCode);
    setAlias("createdRiskId", result.riskId);
    if (Array.isArray(result.riskCodes)) {
      setAlias("createdRiskCodes", result.riskCodes);
      setAlias("createdRiskCode", result.riskCodes[0]);
    }
    if (Array.isArray(result.riskIds)) setAlias("createdRiskId", result.riskIds[0]);
  }
  if (Object.keys(aliases).length === 0) return resultJson;
  return JSON.stringify({ ...result, ...aliases });
};

export type AssistantPlanActionSeed = {
  toolId: string;
  title: string;
  args: Record<string, unknown>;
  command?: string;
  dependsOn?: number[];
};
const serializeStep = (step: AssistantPlanStep): AssistantPlanStepView => ({
  id: step.id,
  stepIndex: step.stepIndex,
  toolId: step.toolId,
  title: step.title,
  status: step.status,
  riskLevel: step.riskLevel,
  attemptCount: step.attemptCount,
  maxAttempts: step.maxAttempts,
  errorCode: step.errorCode || undefined,
  errorMessage: step.errorMessage || undefined,
  verification: step.verificationJson && step.verificationJson !== "{}" ? parseObject(step.verificationJson) : undefined,
});

export const serializeAssistantPlan = (
  plan: AssistantPlanRun & { steps: AssistantPlanStep[] },
): AssistantPlanView => ({
  id: plan.id,
  title: plan.title,
  goal: plan.goal,
  status: plan.status,
  currentStepIndex: plan.currentStepIndex,
  expiresAt: plan.expiresAt.toISOString(),
  errorCode: plan.errorCode || undefined,
  errorMessage: plan.errorMessage || undefined,
  result: plan.resultJson && plan.resultJson !== "{}" ? parseObject(plan.resultJson) : undefined,
  steps: [...plan.steps].sort((left, right) => left.stepIndex - right.stepIndex).map(serializeStep),
});

const loadPlanView = async (planId: string) => serializeAssistantPlan(await prisma.assistantPlanRun.findUniqueOrThrow({
  where: { id: planId },
  include: { steps: true },
}));

const attachPlan = async (action: AssistantActionView, planId?: string | null): Promise<AssistantPlanActionView> => (
  planId ? { ...action, plan: await loadPlanView(planId) } : action
);

export const buildScheduleWorkflowSteps = (message: string): AssistantWorkflowStepSeed[] | null => {
  if (!isScheduleComparisonRequest(message)) return null;
  const wantsExport = /(导出|下载|报告)/u.test(message);
  const wantsRisk = /风险/u.test(message) && /(转为|创建|登记|生成)/u.test(message);
  const wantsTodo = /(待办|整改)/u.test(message) && /(转为|创建|生成)/u.test(message);
  if (!wantsExport && !wantsRisk && !wantsTodo) return null;
  const steps: AssistantWorkflowStepSeed[] = [{
    toolId: "schedule.compare.file",
    title: "解析并对比上传计划",
    command: message,
    dependsOn: [],
  }];
  if (wantsExport) steps.push({
    toolId: "schedule.analysis.export",
    title: "导出差异与冲突报告",
    command: "导出最新计划差异、冲突和影响链报告",
    dependsOn: [0],
  });
  if (wantsRisk) steps.push({
    toolId: "risk.create.from-analysis",
    title: "将最严重冲突转为风险",
    command: "将最新计划分析中最严重的冲突创建为风险",
    dependsOn: [0],
  });
  if (wantsTodo) steps.push({
    toolId: "todo.create.batch",
    title: "生成计划整改待办",
    command: "将最新计划分析中的冲突处理建议生成整改待办",
    dependsOn: [0],
  });
  return steps.slice(0, 6);
};

const materializePlanStep = async (params: {
  planId: string;
  stepIndex: number;
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
}): Promise<AssistantPlanActionView | null> => {
  const [plan, step, previousSteps] = await Promise.all([
    prisma.assistantPlanRun.findUniqueOrThrow({ where: { id: params.planId } }),
    prisma.assistantPlanStep.findUniqueOrThrow({ where: { planId_stepIndex: { planId: params.planId, stepIndex: params.stepIndex } } }),
    prisma.assistantPlanStep.findMany({
      where: { planId: params.planId, stepIndex: { lt: params.stepIndex }, status: "SUCCEEDED" },
      orderBy: { stepIndex: "asc" },
      select: { stepIndex: true, outputJson: true },
    }),
  ]);
  const input = parseObject(plan.inputJson);
  const stepInput = parseObject(step.inputJson);
  const attachmentIds = Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String) : [];
  const rawArgs = stepInput.args && typeof stepInput.args === "object" && !Array.isArray(stepInput.args)
    ? stepInput.args as Record<string, unknown>
    : undefined;

  const blockStep = async (errorCode: string, errorMessage: string): Promise<null> => {
    await prisma.$transaction([
      prisma.assistantPlanStep.update({
        where: { id: step.id },
        data: { status: "BLOCKED", errorCode, errorMessage },
      }),
      prisma.assistantPlanRun.update({
        where: { id: plan.id },
        data: { status: "WAITING_INPUT", currentStepIndex: step.stepIndex, errorCode, errorMessage },
      }),
    ]);
    return null;
  };

  let action: AssistantActionView | null = null;
  let resolvedArgs: Record<string, unknown> | undefined;

  if (rawArgs) {
    // P2.5：解析 `{{steps.N.output.xxx}}` / `{{previousStepOutputs.xxx}}` 模板引用，注入前置步骤 outputJson。
    const templateContext: AssistantPlanTemplateContext = {
      steps: previousSteps.map((previous) => ({
        stepIndex: previous.stepIndex,
        output: parseObject(previous.outputJson),
      })),
    };
    const resolved = resolveAssistantPlanTemplates(rawArgs, templateContext);
    if (resolved.unresolved.length > 0) {
      return blockStep(
        "INPUT_REQUIRED",
        `前置步骤输出缺少模板引用字段：${resolved.unresolved.join("、")}，无法生成该步骤参数`,
      );
    }
    resolvedArgs = resolved.value && typeof resolved.value === "object" && !Array.isArray(resolved.value)
      ? resolved.value as Record<string, unknown>
      : {};
    // P2.4：结构化 args 直通（禁止再从中文 command 正则提取参数）。
    const structured = await proposeAssistantActionFromArgs({
      user: params.user,
      projectId: params.projectId,
      runtime: params.runtime,
      toolId: step.toolId,
      args: resolvedArgs,
      reasonSummary: `多步计划第 ${step.stepIndex + 1} 步：${step.title}`,
      planStepId: step.id,
      planId: plan.id,
    });
    if (!structured.ok) {
      const message = structured.validationErrors && structured.validationErrors.length > 0
        ? structured.validationErrors.join("；")
        : structured.error || "步骤参数校验失败";
      return blockStep("INPUT_REQUIRED", message);
    }
    action = structured.action;
  } else {
    // 兼容旧工作流：无结构化 args 的步骤仍走 command 正则解析兜底。
    action = await proposeAssistantAction({
      message: step.command,
      projectId: params.projectId,
      user: params.user,
      runtime: params.runtime,
      attachmentIds: step.stepIndex === 0 ? attachmentIds : [],
      expectedToolId: step.toolId,
      plannedArgs: undefined,
    });
  }
  if (!action) {
    return blockStep("INPUT_REQUIRED", "当前数据不足以生成该步骤的安全操作预览");
  }

  const stepInputJson = rawArgs
    ? JSON.stringify({ command: step.command, args: resolvedArgs, templateArgs: rawArgs })
    : JSON.stringify({ command: step.command, args: stepInput.args });
  await prisma.$transaction([
    prisma.assistantActionRun.update({
      where: { id: action.id },
      data: { planId: plan.id, planStepId: step.id },
    }),
    prisma.assistantPlanStep.update({
      where: { id: step.id },
      data: { status: "PROPOSED", inputJson: stepInputJson, errorCode: "", errorMessage: "" },
    }),
    prisma.assistantPlanRun.update({
      where: { id: plan.id },
      data: { status: "AWAITING_APPROVAL", currentStepIndex: step.stepIndex, errorCode: "", errorMessage: "" },
    }),
  ]);
  return attachPlan({ ...action, planId: plan.id, planStepId: step.id }, plan.id);
};

export const createAssistantWorkflowPlanFromSteps = async (params: {
  message: string;
  projectId: string;
  user: AuthenticatedUser;
  runtime: AssistantRuntimeConfig;
  attachmentIds?: string[];
  title: string;
  steps: AssistantWorkflowStepSeed[];
}): Promise<{ plan: AssistantPlanView; action: AssistantPlanActionView } | null> => {
  if (!params.runtime.agentEnabled || !params.projectId) return null;
  const seeds = params.steps.slice(0, 6);
  if (seeds.length < 2) return null;
  const enabled = new Set(params.runtime.agentEnabledToolIds);
  if (seeds.some((step) => !enabled.has(step.toolId))) return null;
  const permissions = Array.from(new Set(seeds.flatMap((step) => getAssistantToolDefinition(step.toolId)?.permissions ?? [])));
  if (!(await Promise.all(permissions.map((permission) => userHasPermission(params.user, permission)))).every(Boolean)) return null;
  const expiresAt = new Date(Date.now() + params.runtime.agentActionExpiryMinutes * 60_000);
  const plan = await prisma.assistantPlanRun.create({
    data: {
      userId: params.user.userId,
      username: params.user.username,
      displayName: params.user.displayName,
      projectId: params.projectId,
      title: params.title.slice(0, 100),
      goal: params.message,
      status: "RUNNING",
      inputJson: JSON.stringify({ attachmentIds: params.attachmentIds }),
      expiresAt,
      steps: {
        create: seeds.map((step, stepIndex) => {
          const tool = getAssistantToolDefinition(step.toolId)!;
          return {
            stepIndex,
            toolId: step.toolId,
            title: step.title,
            command: step.command,
            inputJson: JSON.stringify({ command: step.command, args: step.args }),
            riskLevel: tool.riskLevel,
            dependsOnJson: JSON.stringify(step.dependsOn),
            maxAttempts: tool.retryPolicy.maxAttempts,
          };
        }),
      },
    },
    include: { steps: true },
  });
  const action = await materializePlanStep({ ...params, planId: plan.id, stepIndex: 0 });
  if (!action) return null;
  return { plan: await loadPlanView(plan.id), action };
};

/**
 * P2.5：ReAct Agent Loop 在“需用户确认”的写调用后仍有后续依赖写步骤时，创建多步计划。
 * 第一个动作已由 `proposeAssistantActionFromArgs` 落库为 PROPOSED，这里创建
 * AssistantPlanRun + AssistantPlanStep 并回写 planId/planStepId；后续步骤以结构化 args
 * 存入 inputJson，等待 `executeAssistantActionAndAdvancePlan` 推进时做模板解析与提案。
 */
export const createAssistantPlanFromProposedAction = async (params: {
  user: AuthenticatedUser;
  projectId: string;
  runtime: AssistantRuntimeConfig;
  title: string;
  goal: string;
  firstAction: AssistantActionView;
  firstActionArgs: Record<string, unknown>;
  firstActionCommand?: string;
  remainingSteps: AssistantPlanActionSeed[];
}): Promise<{ plan: AssistantPlanView; action: AssistantPlanActionView } | null> => {
  if (!params.runtime.agentEnabled || !params.projectId) return null;
  const existingAction = await prisma.assistantActionRun.findFirst({
    where: { id: params.firstAction.id, userId: params.user.userId, projectId: params.projectId },
    select: { id: true },
  });
  if (!existingAction) return null;

  const enabled = new Set(params.runtime.agentEnabledToolIds);
  const candidateSteps = params.remainingSteps.slice(0, 5);
  const validSteps: AssistantPlanActionSeed[] = [];
  for (const seed of candidateSteps) {
    const tool = getAssistantToolDefinition(seed.toolId);
    if (!tool || !enabled.has(seed.toolId)) continue;
    const permitted = (await Promise.all(tool.permissions.map((permission) => userHasPermission(params.user, permission)))).every(Boolean);
    if (!permitted) continue;
    validSteps.push(seed);
  }
  if (validSteps.length === 0) return null;

  const expiresAt = new Date(Date.now() + params.runtime.agentActionExpiryMinutes * 60_000);
  const firstTool = getAssistantToolDefinition(params.firstAction.toolId);
  const firstTitle = (params.firstAction.title || firstTool?.label || params.firstAction.toolId).slice(0, 100);
  const firstCommand = params.firstActionCommand || params.firstAction.description || params.firstAction.title || params.firstAction.toolId;
  const created = await prisma.$transaction(async (tx) => {
    const plan = await tx.assistantPlanRun.create({
      data: {
        userId: params.user.userId,
        username: params.user.username,
        displayName: params.user.displayName,
        projectId: params.projectId,
        title: params.title.slice(0, 100),
        goal: params.goal,
        status: "AWAITING_APPROVAL",
        currentStepIndex: 0,
        inputJson: JSON.stringify({ source: "REACT_AGENT_LOOP" }),
        expiresAt,
      },
    });
    const firstStep = await tx.assistantPlanStep.create({
      data: {
        planId: plan.id,
        stepIndex: 0,
        toolId: params.firstAction.toolId,
        title: firstTitle,
        command: firstCommand,
        inputJson: JSON.stringify({ command: firstCommand, args: params.firstActionArgs }),
        status: "PROPOSED",
        riskLevel: params.firstAction.riskLevel || firstTool?.riskLevel || "MEDIUM",
        dependsOnJson: "[]",
        maxAttempts: firstTool?.retryPolicy.maxAttempts ?? 1,
      },
    });
    for (let offset = 0; offset < validSteps.length; offset += 1) {
      const seed = validSteps[offset];
      const tool = getAssistantToolDefinition(seed.toolId)!;
      const command = seed.command || seed.title || tool.label;
      await tx.assistantPlanStep.create({
        data: {
          planId: plan.id,
          stepIndex: offset + 1,
          toolId: seed.toolId,
          title: (seed.title || tool.label).slice(0, 100),
          command,
          inputJson: JSON.stringify({ command, args: seed.args }),
          status: "PENDING",
          riskLevel: tool.riskLevel,
          dependsOnJson: JSON.stringify(seed.dependsOn && seed.dependsOn.length > 0 ? seed.dependsOn : [0]),
          maxAttempts: tool.retryPolicy.maxAttempts,
        },
      });
    }
    await tx.assistantActionRun.update({
      where: { id: params.firstAction.id },
      data: { planId: plan.id, planStepId: firstStep.id },
    });
    return { planId: plan.id, firstStepId: firstStep.id };
  });
  const plan = await loadPlanView(created.planId);
  return {
    plan,
    action: {
      ...params.firstAction,
      planId: created.planId,
      planStepId: created.firstStepId,
      plan,
    },
  };
};

export const createAssistantWorkflowPlan = async (params: {
  message: string;
  projectId: string;
  user: AuthenticatedUser;
  runtime: AssistantRuntimeConfig;
  attachmentIds?: string[];
}): Promise<{ plan: AssistantPlanView; action: AssistantPlanActionView } | null> => {
  const steps = buildScheduleWorkflowSteps(params.message);
  if (!steps || (params.attachmentIds ?? []).length !== 1) return null;
  return createAssistantWorkflowPlanFromSteps({ ...params, title: "计划差异分析与处置", steps });
};

export const resumeAssistantWorkflowPlan = async (params: {
  message: string;
  projectId: string;
  user: AuthenticatedUser;
  runtime: AssistantRuntimeConfig;
  attachmentIds?: string[];
}): Promise<{ plan: AssistantPlanView; action: AssistantPlanActionView } | null> => {
  const plan = await prisma.assistantPlanRun.findFirst({
    where: {
      userId: params.user.userId,
      projectId: params.projectId,
      status: "WAITING_INPUT",
      expiresAt: { gt: new Date() },
    },
    orderBy: { updatedAt: "desc" },
    include: { steps: { orderBy: { stepIndex: "asc" } } },
  });
  if (!plan) return null;
  const step = plan.steps.find((item) => item.status === "BLOCKED" && item.stepIndex === plan.currentStepIndex);
  if (!step) return null;
  const existingInput = parseObject(plan.inputJson);
  const attachmentIds = (params.attachmentIds ?? []).length > 0
    ? params.attachmentIds
    : Array.isArray(existingInput.attachmentIds) ? existingInput.attachmentIds.map(String) : [];
  await prisma.$transaction([
    prisma.assistantPlanStep.update({
      where: { id: step.id },
      data: { status: "PENDING", command: params.message, errorCode: "", errorMessage: "" },
    }),
    prisma.assistantPlanRun.update({
      where: { id: plan.id },
      data: { status: "RUNNING", goal: `${plan.goal}\n补充：${params.message}`, inputJson: JSON.stringify({ ...existingInput, attachmentIds }), errorCode: "", errorMessage: "" },
    }),
  ]);
  const action = await materializePlanStep({ ...params, planId: plan.id, stepIndex: step.stepIndex });
  if (!action) return null;
  return { plan: await loadPlanView(plan.id), action };
};

const synchronizePlanStep = async (action: AssistantActionRun) => {
  if (!action.planId || !action.planStepId) return;
  const result = parseObject(action.resultJson);
  const verification = result.verification && typeof result.verification === "object"
    ? result.verification as Record<string, unknown>
    : { kind: getAssistantToolDefinition(action.toolId)?.verifier || "RESULT_PRESENT", passed: action.status === "SUCCEEDED" };
  await prisma.assistantPlanStep.update({
    where: { id: action.planStepId },
    data: {
      status: action.status,
      // P2.5：持久化结构化结果并补充 createdMatterCode/createdTaskCode/createdRiskCode 等别名，供下一步 inputJson 模板引用。
      outputJson: deriveAssistantPlanStepOutput(action.toolId, action.resultJson),
      verificationJson: JSON.stringify(verification),
      attemptCount: { increment: 1 },
      errorCode: action.errorCode,
      errorMessage: action.errorMessage,
      startedAt: action.confirmedAt,
      completedAt: action.executedAt,
    },
  });
};

const completePlanIfDone = async (planId: string) => {
  const plan = await prisma.assistantPlanRun.findUniqueOrThrow({ where: { id: planId }, include: { steps: true } });
  if (!plan.steps.every((step) => step.status === "SUCCEEDED")) return false;
  const evidence = plan.steps.sort((left, right) => left.stepIndex - right.stepIndex).map((step) => ({
    stepIndex: step.stepIndex,
    toolId: step.toolId,
    verification: parseObject(step.verificationJson),
  }));
  await prisma.assistantPlanRun.update({
    where: { id: plan.id },
    data: {
      status: "SUCCEEDED",
      completedAt: new Date(),
      resultJson: JSON.stringify({ message: "领域 Agent 计划已完成", verification: { passed: true, steps: evidence } }),
      traceJson: JSON.stringify(evidence),
      errorCode: "",
      errorMessage: "",
    },
  });
  return true;
};

const nextRunnableStep = async (planId: string) => {
  const steps = await prisma.assistantPlanStep.findMany({ where: { planId }, orderBy: { stepIndex: "asc" } });
  const succeeded = new Set(steps.filter((step) => step.status === "SUCCEEDED").map((step) => step.stepIndex));
  return steps.find((step) => {
    if (step.status !== "PENDING") return false;
    const dependencies = JSON.parse(step.dependsOnJson || "[]") as number[];
    return dependencies.every((dependency) => succeeded.has(dependency));
  }) ?? null;
};

export const executeAssistantActionAndAdvancePlan = async (
  initialAction: AssistantActionRun,
  user: AuthenticatedUser,
): Promise<{ action: AssistantPlanActionView; nextAction?: AssistantPlanActionView; plan?: AssistantPlanView }> => {
  let action = initialAction;
  let lastCompleted = initialAction;
  while (true) {
    try {
      lastCompleted = await executeAssistantActionWithRecovery(action, user);
    } catch (error) {
      const failed = await prisma.assistantActionRun.findUniqueOrThrow({ where: { id: action.id } });
      await synchronizePlanStep(failed);
      if (failed.planId) {
        const waitingForInput = failed.errorCode === "INPUT_REQUIRED";
        if (waitingForInput && failed.planStepId) {
          await prisma.assistantPlanStep.update({
            where: { id: failed.planStepId },
            data: { status: "BLOCKED", completedAt: null },
          });
        }
        await prisma.assistantPlanRun.update({
          where: { id: failed.planId },
          data: {
            status: waitingForInput ? "WAITING_INPUT" : "FAILED",
            errorCode: failed.errorCode || "BUSINESS_RULE",
            errorMessage: failed.errorMessage || (error instanceof Error ? error.message : "执行失败"),
          },
        });
      }
      throw error;
    }
    await synchronizePlanStep(lastCompleted);
    if (!lastCompleted.planId) {
      return { action: serializeAssistantAction(lastCompleted) };
    }
    if (lastCompleted.status !== "SUCCEEDED") {
      const status = lastCompleted.status === "CANCELLED" ? "CANCELLED" : "FAILED";
      await prisma.assistantPlanRun.update({
        where: { id: lastCompleted.planId },
        data: {
          status,
          completedAt: new Date(),
          errorCode: lastCompleted.errorCode || lastCompleted.status,
          errorMessage: lastCompleted.errorMessage || `步骤状态：${lastCompleted.status}`,
        },
      });
      const plan = await loadPlanView(lastCompleted.planId);
      return { action: { ...serializeAssistantAction(lastCompleted), plan }, plan };
    }
    if (await completePlanIfDone(lastCompleted.planId)) {
      const plan = await loadPlanView(lastCompleted.planId);
      return { action: { ...serializeAssistantAction(lastCompleted), plan }, plan };
    }
    const next = await nextRunnableStep(lastCompleted.planId);
    if (!next) {
      const plan = await loadPlanView(lastCompleted.planId);
      return { action: { ...serializeAssistantAction(lastCompleted), plan }, plan };
    }
    const runtime = await loadAssistantRuntimeConfig();
    const nextActionView = await materializePlanStep({
      planId: lastCompleted.planId,
      stepIndex: next.stepIndex,
      user,
      projectId: lastCompleted.projectId,
      runtime,
    });
    const plan = await loadPlanView(lastCompleted.planId);
    if (!nextActionView) return { action: { ...serializeAssistantAction(lastCompleted), plan }, plan };
    if (!shouldAutoExecuteAssistantAction(user.assistantAccessMode, nextActionView.riskLevel)) {
      return { action: { ...serializeAssistantAction(lastCompleted), plan }, nextAction: { ...nextActionView, plan }, plan };
    }
    action = await prisma.assistantActionRun.findUniqueOrThrow({ where: { id: nextActionView.id } });
  }
};

export const cancelAssistantPlanAction = async (action: AssistantActionRun) => {
  if (!action.planId || !action.planStepId) return;
  await prisma.$transaction([
    prisma.assistantPlanStep.update({ where: { id: action.planStepId }, data: { status: "CANCELLED", completedAt: new Date() } }),
    prisma.assistantPlanRun.update({ where: { id: action.planId }, data: { status: "CANCELLED", completedAt: new Date() } }),
  ]);
};
