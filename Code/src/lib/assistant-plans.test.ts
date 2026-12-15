import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userHasPermission: vi.fn(),
  proposeAssistantAction: vi.fn(),
  proposeAssistantActionFromArgs: vi.fn(),
  executeAssistantActionWithRecovery: vi.fn(),
  loadAssistantRuntimeConfig: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    assistantActionRun: { findFirst: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn(), findUnique: vi.fn() },
    assistantPlanRun: { create: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    assistantPlanStep: { create: vi.fn(), update: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn() },
  },
}));

vi.mock("@/lib/server-auth", () => ({ userHasPermission: mocks.userHasPermission }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/assistant-actions", () => ({
  isScheduleComparisonRequest: vi.fn((message: string) => /对比/u.test(message)),
  proposeAssistantAction: mocks.proposeAssistantAction,
  proposeAssistantActionFromArgs: mocks.proposeAssistantActionFromArgs,
  serializeAssistantAction: vi.fn((action: {
    id: string;
    toolId: string;
    riskLevel?: string;
    status: string;
    resultJson?: string;
    planId?: string;
    planStepId?: string;
    expiresAt?: Date;
  }) => ({
    id: action.id,
    toolId: action.toolId,
    title: `动作 ${action.toolId}`,
    description: "",
    riskLevel: action.riskLevel || "MEDIUM",
    status: action.status,
    expiresAt: action.expiresAt ? action.expiresAt.toISOString() : "2026-12-15T18:30:00.000Z",
    result: action.resultJson ? JSON.parse(action.resultJson) : {},
    planId: action.planId,
    planStepId: action.planStepId,
  })),
}));
vi.mock("@/lib/assistant-action-execution", () => ({
  executeAssistantActionWithRecovery: mocks.executeAssistantActionWithRecovery,
}));
vi.mock("@/lib/assistant-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/assistant-settings")>();
  return {
    ...actual,
    loadAssistantRuntimeConfig: mocks.loadAssistantRuntimeConfig,
  };
});

import {
  buildScheduleWorkflowSteps,
  createAssistantPlanFromProposedAction,
  deriveAssistantPlanStepOutput,
  executeAssistantActionAndAdvancePlan,
  resolveAssistantPlanTemplates,
} from "@/lib/assistant-plans";
import type { AssistantActionView } from "@/lib/assistant-actions";
import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";
import type { AuthenticatedUser } from "@/lib/server-auth";

describe("assistant domain workflow planning", () => {
  it("builds a dependency-aware plan for comparison, report, risk and remediation", () => {
    const steps = buildScheduleWorkflowSteps("分析上传的 MPP，与当前进度对比，导出冲突报告，把严重冲突转为风险并生成整改待办");

    expect(steps?.map((step) => step.toolId)).toEqual([
      "schedule.compare.file",
      "schedule.analysis.export",
      "risk.create.from-analysis",
      "todo.create.batch",
    ]);
    expect(steps?.slice(1).every((step) => step.dependsOn.includes(0))).toBe(true);
  });

  it("does not create a multi-step plan for a plain comparison", () => {
    expect(buildScheduleWorkflowSteps("对比这个计划与当前甘特任务的差异")).toBeNull();
  });
});

describe("assistant plan step template resolution", () => {
  it("resolves steps.N.output templates (exact, embedded and nested) and preserves raw types", () => {
    const context = {
      steps: [
        {
          stepIndex: 0,
          output: {
            weeklyItemId: "weekly-1",
            createdMatterCode: "Matter018",
            count: 3,
            items: [{ riskCode: "Risk005" }],
            raw: { nested: true },
          },
        },
      ],
    };

    const resolved = resolveAssistantPlanTemplates({
      weeklyItemId: "{{steps.0.output.weeklyItemId}}",
      riskName: "{{steps.0.output.createdMatterCode}} 接口联调延期",
      limit: "{{steps.0.output.count}}",
      label: "共 {{steps.0.output.count}} 条",
      riskCode: "{{steps[0].output.items[0].riskCode}}",
      raw: "{{steps.0.output.raw}}",
      plain: "无需替换",
      list: ["{{steps.0.output.weeklyItemId}}", 2],
    }, context);

    expect(resolved.unresolved).toEqual([]);
    expect(resolved.value).toEqual({
      weeklyItemId: "weekly-1",
      riskName: "Matter018 接口联调延期",
      limit: 3,
      label: "共 3 条",
      riskCode: "Risk005",
      raw: { nested: true },
      plain: "无需替换",
      list: ["weekly-1", 2],
    });
  });

  it("supports previousStepOutputs/prev and reports unresolved templates", () => {
    const ok = resolveAssistantPlanTemplates(
      { matterCode: "{{previousStepOutputs.createdMatterCode}}", riskCode: "{{prev.riskCode}}" },
      { previousStepOutputs: { createdMatterCode: "Matter020", riskCode: "Risk009" } },
    );
    expect(ok.unresolved).toEqual([]);
    expect(ok.value).toEqual({ matterCode: "Matter020", riskCode: "Risk009" });

    const missing = resolveAssistantPlanTemplates(
      { weeklyItemId: "{{steps.1.output.weeklyItemId}}", title: "{{steps.0.output.missing}} suffix" },
      { steps: [{ stepIndex: 0, output: { createdMatterCode: "Matter018" } }] },
    );
    expect(missing.unresolved).toEqual([
      "{{steps.1.output.weeklyItemId}}",
      "{{steps.0.output.missing}}",
    ]);
    expect(missing.value).toEqual({
      weeklyItemId: "{{steps.1.output.weeklyItemId}}",
      title: "{{steps.0.output.missing}} suffix",
    });
  });
});

describe("assistant plan step output derivation", () => {
  it("derives createdMatterCode/createdMatterId from weekly.item.create execution results", () => {
    const output = JSON.parse(deriveAssistantPlanStepOutput("weekly.item.create", JSON.stringify({
      message: "已创建 Matter018 接口联调延期",
      weeklyItemId: "weekly-1",
      navigateUrl: "/weekly-items",
    }))) as Record<string, unknown>;

    expect(output.matterCode).toBe("Matter018");
    expect(output.createdMatterCode).toBe("Matter018");
    expect(output.createdMatterId).toBe("weekly-1");
    expect(output.createdId).toBe("weekly-1");
    expect(output.weeklyItemId).toBe("weekly-1");

    // 派生结果可直接被下一步模板引用（说明书示例：{{steps.0.output.createdMatterCode}}）
    const resolved = resolveAssistantPlanTemplates(
      { title: "{{steps.0.output.createdMatterCode}} 延期风险", weeklyItemId: "{{steps.0.output.createdMatterId}}" },
      { steps: [{ stepIndex: 0, output }] },
    );
    expect(resolved.unresolved).toEqual([]);
    expect(resolved.value).toEqual({ title: "Matter018 延期风险", weeklyItemId: "weekly-1" });
  });

  it("derives taskCode and riskCode aliases from execution messages", () => {
    const taskOutput = JSON.parse(deriveAssistantPlanStepOutput("gantt.task.create", JSON.stringify({
      message: "已新增 Task3 联调任务",
      taskId: "task-1",
    }))) as Record<string, unknown>;
    expect(taskOutput).toMatchObject({
      taskCode: "Task3",
      createdTaskCode: "Task3",
      createdTaskId: "task-1",
      createdId: "task-1",
    });

    const riskOutput = JSON.parse(deriveAssistantPlanStepOutput("risk.create", JSON.stringify({
      message: "风险已创建",
      riskId: "risk-1",
      riskCode: "Risk005",
    }))) as Record<string, unknown>;
    expect(riskOutput).toMatchObject({
      createdRiskCode: "Risk005",
      createdRiskId: "risk-1",
      createdId: "risk-1",
    });

    const batchOutput = JSON.parse(deriveAssistantPlanStepOutput("risk.create.batch", JSON.stringify({
      message: "已创建 2 条风险",
      riskIds: ["risk-1", "risk-2"],
      riskCodes: ["Risk005", "Risk006"],
    }))) as Record<string, unknown>;
    expect(batchOutput).toMatchObject({
      createdRiskCodes: ["Risk005", "Risk006"],
      createdRiskCode: "Risk005",
      createdRiskId: "risk-1",
    });
  });

  it("keeps empty results untouched", () => {
    expect(deriveAssistantPlanStepOutput("risk.create", "{}")).toBe("{}");
    expect(deriveAssistantPlanStepOutput("weekly.item.create", "")).toBe("{}");
  });
});

describe("assistant multi-step plan creation from proposed actions", () => {
  const user = {
    userId: "user-1",
    username: "tester",
    displayName: "测试员",
    assignedRoleNames: ["项目经理"],
    assistantAccessMode: "REQUEST_APPROVAL",
  } as unknown as AuthenticatedUser;
  const runtime = {
    agentEnabled: true,
    agentEnabledToolIds: ["weekly.item.create", "risk.create"],
    agentActionExpiryMinutes: 15,
  } as unknown as AssistantRuntimeConfig;
  const firstAction: AssistantActionView = {
    id: "action-1",
    toolId: "weekly.item.create",
    title: "新增项目事项",
    description: "创建事项「接口联调延期」，负责人 李工",
    riskLevel: "MEDIUM",
    status: "PROPOSED",
    expiresAt: "2026-12-15T18:30:00.000Z",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.prisma) => Promise<unknown>) => callback(mocks.prisma));
    mocks.prisma.assistantActionRun.findFirst.mockResolvedValue({ id: "action-1" });
    mocks.prisma.assistantActionRun.update.mockResolvedValue({});
    mocks.prisma.assistantPlanRun.create.mockResolvedValue({ id: "plan-1" });
    mocks.prisma.assistantPlanStep.create
      .mockResolvedValueOnce({ id: "step-0" })
      .mockResolvedValueOnce({ id: "step-1" });
    mocks.prisma.assistantPlanRun.findUniqueOrThrow.mockResolvedValue({
      id: "plan-1",
      title: "多步写操作计划",
      goal: "创建事项并登记风险",
      status: "AWAITING_APPROVAL",
      currentStepIndex: 0,
      expiresAt: new Date("2026-12-15T18:30:00.000Z"),
      resultJson: "{}",
      errorCode: "",
      errorMessage: "",
      steps: [
        {
          id: "step-0",
          stepIndex: 0,
          toolId: "weekly.item.create",
          title: "新增项目事项",
          status: "PROPOSED",
          riskLevel: "MEDIUM",
          attemptCount: 0,
          maxAttempts: 1,
          verificationJson: "{}",
          errorCode: "",
          errorMessage: "",
        },
        {
          id: "step-1",
          stepIndex: 1,
          toolId: "risk.create",
          title: "登记项目风险",
          status: "PENDING",
          riskLevel: "MEDIUM",
          attemptCount: 0,
          maxAttempts: 1,
          verificationJson: "{}",
          errorCode: "",
          errorMessage: "",
        },
      ],
    });
  });

  it("creates AssistantPlanRun/PlanStep, persists structured args and attaches the first action", async () => {
    const result = await createAssistantPlanFromProposedAction({
      user,
      projectId: "project-1",
      runtime,
      title: "多步写操作计划",
      goal: "创建事项并登记风险",
      firstAction,
      firstActionArgs: { title: "接口联调延期", owner: "李工" },
      firstActionCommand: "weekly.item.create",
      remainingSteps: [
        {
          toolId: "risk.create",
          title: "登记项目风险",
          args: { riskName: "{{steps.0.output.createdMatterCode}} 延期" },
          dependsOn: [0],
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.plan.status).toBe("AWAITING_APPROVAL");
    expect(result?.plan.steps).toHaveLength(2);
    expect(result?.action).toMatchObject({
      id: "action-1",
      planId: "plan-1",
      planStepId: "step-0",
      status: "PROPOSED",
    });
    expect(result?.action.plan?.id).toBe("plan-1");

    const planCreate = mocks.prisma.assistantPlanRun.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(planCreate.data).toMatchObject({
      userId: "user-1",
      projectId: "project-1",
      title: "多步写操作计划",
      goal: "创建事项并登记风险",
      status: "AWAITING_APPROVAL",
      currentStepIndex: 0,
    });

    const stepCreates = mocks.prisma.assistantPlanStep.create.mock.calls.map((call) => (call[0] as { data: Record<string, unknown> }).data);
    expect(stepCreates).toHaveLength(2);
    expect(stepCreates[0]).toMatchObject({
      planId: "plan-1",
      stepIndex: 0,
      toolId: "weekly.item.create",
      status: "PROPOSED",
      riskLevel: "MEDIUM",
    });
    expect(JSON.parse(String(stepCreates[0].inputJson))).toEqual({
      command: "weekly.item.create",
      args: { title: "接口联调延期", owner: "李工" },
    });
    expect(stepCreates[1]).toMatchObject({
      planId: "plan-1",
      stepIndex: 1,
      toolId: "risk.create",
      status: "PENDING",
      dependsOnJson: "[0]",
    });
    expect(JSON.parse(String(stepCreates[1].inputJson))).toEqual({
      command: "登记项目风险",
      args: { riskName: "{{steps.0.output.createdMatterCode}} 延期" },
    });
    expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
      where: { id: "action-1" },
      data: { planId: "plan-1", planStepId: "step-0" },
    });
  });

  it("returns null when there are no remaining steps or no usable step tools", async () => {
    const empty = await createAssistantPlanFromProposedAction({
      user,
      projectId: "project-1",
      runtime,
      title: "多步写操作计划",
      goal: "goal",
      firstAction,
      firstActionArgs: {},
      remainingSteps: [],
    });
    expect(empty).toBeNull();
    expect(mocks.prisma.assistantPlanRun.create).not.toHaveBeenCalled();

    const disabled = await createAssistantPlanFromProposedAction({
      user,
      projectId: "project-1",
      runtime: { ...runtime, agentEnabledToolIds: ["weekly.item.create"] } as AssistantRuntimeConfig,
      title: "多步写操作计划",
      goal: "goal",
      firstAction,
      firstActionArgs: {},
      remainingSteps: [{ toolId: "risk.create", title: "登记项目风险", args: { riskName: "x" } }],
    });
    expect(disabled).toBeNull();
    expect(mocks.prisma.assistantPlanRun.create).not.toHaveBeenCalled();
  });

  it("returns null when the first action does not belong to the current user/project", async () => {
    mocks.prisma.assistantActionRun.findFirst.mockResolvedValue(null);

    const result = await createAssistantPlanFromProposedAction({
      user,
      projectId: "project-1",
      runtime,
      title: "多步写操作计划",
      goal: "goal",
      firstAction,
      firstActionArgs: {},
      remainingSteps: [{ toolId: "risk.create", title: "登记项目风险", args: { riskName: "x" } }],
    });

    expect(result).toBeNull();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("assistant plan execution with outputJson -> nextStep template injection (P2.5)", () => {
  const user = {
    userId: "user-1",
    username: "tester",
    displayName: "测试员",
    assignedRoleNames: ["项目经理"],
    assistantAccessMode: "REQUEST_APPROVAL",
  } as unknown as AuthenticatedUser;
  const runtime = {
    agentEnabled: true,
    agentEnabledToolIds: ["weekly.item.create", "risk.create"],
    agentActionExpiryMinutes: 15,
    temperature: 0.2,
    maxTokens: 1024,
  } as unknown as AssistantRuntimeConfig;

  const step0ResultJson = JSON.stringify({
    message: "已创建 Matter018 接口联调延期",
    weeklyItemId: "weekly-1",
    navigateUrl: "/weekly-items",
  });
  const derivedStep0Output = deriveAssistantPlanStepOutput("weekly.item.create", step0ResultJson);

  const buildStep0Row = (status = "SUCCEEDED", outputJson = derivedStep0Output) => ({
    id: "step-0",
    stepIndex: 0,
    toolId: "weekly.item.create",
    title: "新增项目事项",
    command: "weekly.item.create",
    status,
    riskLevel: "MEDIUM",
    dependsOnJson: "[]",
    inputJson: "{}",
    outputJson,
    attemptCount: 1,
    maxAttempts: 1,
    verificationJson: "{}",
    errorCode: "",
    errorMessage: "",
  });
  const step1Row = {
    id: "step-1",
    stepIndex: 1,
    toolId: "risk.create",
    title: "登记项目风险",
    command: "登记项目风险",
    status: "PENDING",
    riskLevel: "MEDIUM",
    dependsOnJson: "[0]",
    inputJson: JSON.stringify({ command: "登记项目风险", args: { riskName: "{{steps.0.output.createdMatterCode}} 延期" } }),
    outputJson: "{}",
    attemptCount: 0,
    maxAttempts: 1,
    verificationJson: "{}",
    errorCode: "",
    errorMessage: "",
  };
  const planRow = {
    id: "plan-1",
    title: "多步写操作计划",
    goal: "创建事项并登记风险",
    status: "AWAITING_APPROVAL",
    currentStepIndex: 0,
    inputJson: "{}",
    resultJson: "{}",
    traceJson: "[]",
    errorCode: "",
    errorMessage: "",
    expiresAt: new Date("2026-12-15T18:30:00.000Z"),
    steps: [buildStep0Row(), step1Row],
  };
  const initialActionRow = {
    id: "action-0",
    toolId: "weekly.item.create",
    riskLevel: "MEDIUM",
    status: "PROPOSED",
    resultJson: "{}",
    planId: "plan-1",
    planStepId: "step-0",
    projectId: "project-1",
    userId: "user-1",
    expiresAt: new Date("2026-12-15T18:30:00.000Z"),
    confirmedAt: null,
    executedAt: null,
    errorCode: "",
    errorMessage: "",
  };
  const completedActionRow = {
    ...initialActionRow,
    status: "SUCCEEDED",
    resultJson: step0ResultJson,
    confirmedAt: new Date("2026-12-15T18:05:00.000Z"),
    executedAt: new Date("2026-12-15T18:05:01.000Z"),
  };
  const proposedNextAction = {
    id: "action-1",
    toolId: "risk.create",
    title: "登记项目风险",
    description: "创建风险「Matter018 延期」",
    riskLevel: "MEDIUM",
    status: "PROPOSED",
    expiresAt: "2026-12-15T18:30:00.000Z",
  };

  let planViewCalls = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    planViewCalls = 0;
    mocks.userHasPermission.mockResolvedValue(true);
    mocks.loadAssistantRuntimeConfig.mockResolvedValue(runtime);
    mocks.prisma.$transaction.mockImplementation(async (arg: unknown) => (
      typeof arg === "function"
        ? (arg as (tx: unknown) => Promise<unknown>)(mocks.prisma)
        : Promise.all(arg as Promise<unknown>[])
    ));
    mocks.prisma.assistantActionRun.update.mockResolvedValue({});
    mocks.prisma.assistantPlanRun.update.mockResolvedValue({});
    mocks.prisma.assistantPlanStep.update.mockResolvedValue({});
    mocks.prisma.assistantPlanStep.findUniqueOrThrow.mockImplementation(async (args: { where: { planId_stepIndex: { stepIndex: number } } }) => (
      args.where.planId_stepIndex.stepIndex === 0 ? buildStep0Row() : step1Row
    ));
    mocks.prisma.assistantPlanStep.findMany.mockImplementation(async (args: { where?: { status?: string } }) => (
      args?.where?.status === "SUCCEEDED"
        ? [{ stepIndex: 0, outputJson: derivedStep0Output }]
        : [buildStep0Row(), step1Row]
    ));
    mocks.prisma.assistantPlanRun.findUniqueOrThrow.mockImplementation(async (args: { include?: unknown }) => {
      if (!args?.include) return planRow;
      planViewCalls += 1;
      return {
        ...planRow,
        steps: [buildStep0Row(), { ...step1Row, status: planViewCalls === 1 ? "PENDING" : "PROPOSED" }],
      };
    });
    mocks.executeAssistantActionWithRecovery.mockResolvedValue(completedActionRow);
    mocks.proposeAssistantActionFromArgs.mockResolvedValue({ ok: true, action: proposedNextAction });
  });

  it("resolves {{steps.0.output.createdMatterCode}}, proposes step 1 via structured args and pauses for confirmation", async () => {
    const result = await executeAssistantActionAndAdvancePlan(initialActionRow as never, user);

    expect(mocks.executeAssistantActionWithRecovery).toHaveBeenCalledWith(initialActionRow, user);
    expect(mocks.proposeAssistantAction).not.toHaveBeenCalled();
    expect(mocks.proposeAssistantActionFromArgs).toHaveBeenCalledWith(expect.objectContaining({
      user,
      projectId: "project-1",
      runtime,
      toolId: "risk.create",
      args: { riskName: "Matter018 延期" },
      planId: "plan-1",
      planStepId: "step-1",
    }));

    // 步骤 0 的 outputJson 已持久化结构化结果及 createdMatterCode 等别名
    const stepUpdates = mocks.prisma.assistantPlanStep.update.mock.calls.map((call) => call[0] as { where: { id: string }; data: Record<string, unknown> });
    const syncStep0 = stepUpdates.find((call) => call.where.id === "step-0");
    expect(syncStep0?.data.status).toBe("SUCCEEDED");
    expect(JSON.parse(String(syncStep0?.data.outputJson))).toMatchObject({
      message: "已创建 Matter018 接口联调延期",
      weeklyItemId: "weekly-1",
      matterCode: "Matter018",
      createdMatterCode: "Matter018",
      createdMatterId: "weekly-1",
      createdId: "weekly-1",
    });

    // 步骤 1 落库的是模板解析后的结构化参数，同时保留原始模板便于追溯
    const materializedStep1 = stepUpdates.find((call) => call.where.id === "step-1" && call.data.status === "PROPOSED");
    expect(JSON.parse(String(materializedStep1?.data.inputJson))).toEqual({
      command: "登记项目风险",
      args: { riskName: "Matter018 延期" },
      templateArgs: { riskName: "{{steps.0.output.createdMatterCode}} 延期" },
    });
    expect(mocks.prisma.assistantActionRun.update).toHaveBeenCalledWith({
      where: { id: "action-1" },
      data: { planId: "plan-1", planStepId: "step-1" },
    });

    // REQUEST_APPROVAL：下一步生成提案后暂停，返回 nextAction 供前端确认
    expect(result.nextAction).toMatchObject({
      id: "action-1",
      toolId: "risk.create",
      status: "PROPOSED",
      planId: "plan-1",
      planStepId: "step-1",
    });
    expect(result.nextAction?.plan?.id).toBe("plan-1");
    expect(result.plan?.id).toBe("plan-1");
    expect(result.action).toMatchObject({ id: "action-0", status: "SUCCEEDED", planId: "plan-1" });
    expect(result.action.result).toMatchObject({ message: "已创建 Matter018 接口联调延期", weeklyItemId: "weekly-1" });
  });

  it("blocks the next step with a clear error when a template reference cannot be resolved", async () => {
    const incompleteResultJson = JSON.stringify({ message: "已创建事项", weeklyItemId: "weekly-1" });
    const incompleteOutput = deriveAssistantPlanStepOutput("weekly.item.create", incompleteResultJson);
    mocks.executeAssistantActionWithRecovery.mockResolvedValue({
      ...completedActionRow,
      resultJson: incompleteResultJson,
    });
    mocks.prisma.assistantPlanStep.findMany.mockImplementation(async (args: { where?: { status?: string } }) => (
      args?.where?.status === "SUCCEEDED"
        ? [{ stepIndex: 0, outputJson: incompleteOutput }]
        : [buildStep0Row("SUCCEEDED", incompleteOutput), step1Row]
    ));

    const result = await executeAssistantActionAndAdvancePlan(initialActionRow as never, user);

    expect(mocks.proposeAssistantActionFromArgs).not.toHaveBeenCalled();
    const stepUpdates = mocks.prisma.assistantPlanStep.update.mock.calls.map((call) => call[0] as { where: { id: string }; data: Record<string, unknown> });
    const blocked = stepUpdates.find((call) => call.where.id === "step-1");
    expect(blocked?.data).toMatchObject({
      status: "BLOCKED",
      errorCode: "INPUT_REQUIRED",
    });
    expect(String(blocked?.data.errorMessage)).toContain("{{steps.0.output.createdMatterCode}}");
    expect(mocks.prisma.assistantPlanRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "plan-1" },
      data: expect.objectContaining({ status: "WAITING_INPUT", currentStepIndex: 1, errorCode: "INPUT_REQUIRED" }),
    }));
    expect(result.nextAction).toBeUndefined();
    expect(result.plan?.id).toBe("plan-1");
  });
});
