export type AssistantAgentEvaluationCase = {
  id: string;
  /** 当前（最后一条）用户请求；单轮场景即唯一请求。 */
  message: string;
  attachmentNames?: string[];
  expectedToolId: string | null;
  expectedCommandCues?: string[];
  /**
   * P2.6：多轮“先查后改”场景按顺序发送的用户消息（最后一条为当前请求）。
   * 省略时按单轮场景评测。
   */
  turns?: readonly string[];
  /** 多轮场景期望先调用的只读工具（先查后改，用于 read-before-write 评分）。 */
  expectedReadToolIds?: readonly string[];
};

/** P2.3 的 8 个只读观察工具（评测脚本用于多轮“先查后改”的查询轮）。 */
export const ASSISTANT_AGENT_EVALUATION_READ_TOOL_CATALOG = [
  { id: "read.project.summary", description: "读取项目基本信息与模块统计计数" },
  { id: "read.gantt.tasks", description: "按关键字、负责人、状态分页查询甘特任务" },
  { id: "read.schedule.analysis", description: "读取关键路径、延期与资源冲突等排期分析" },
  { id: "read.earned_value.summary", description: "读取 PV/EV/AC/SPI/CPI 等挣值摘要" },
  { id: "read.matters.query", description: "按关键字、负责人、状态分页查询项目事项" },
  { id: "read.risks.query", description: "按关键字、等级、状态分页查询风险登记册" },
  { id: "read.budget.summary", description: "读取预算分类汇总与明细" },
  { id: "read.members.and_docs", description: "读取项目成员、文档目录或知识库片段" },
] as const;

export const ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS: ReadonlySet<string> = new Set(
  ASSISTANT_AGENT_EVALUATION_READ_TOOL_CATALOG.map((tool) => tool.id),
);

export const ASSISTANT_AGENT_EVALUATION_CASES: readonly AssistantAgentEvaluationCase[] = [
  { id: "todo-create-plain", message: "帮我新建待办：周五前完成接口联调", expectedToolId: "todo.create", expectedCommandCues: ["接口联调"] },
  { id: "todo-create-colloquial", message: "记一件事，安排我周五前把验收材料补齐", expectedToolId: "todo.create", expectedCommandCues: ["验收材料"] },
  { id: "todo-complete", message: "把待办‘完成接口联调’办结", expectedToolId: "todo.complete", expectedCommandCues: ["完成接口联调"] },
  { id: "weekly-update", message: "Matter007 推进到 35%，状态设为进行中", expectedToolId: "weekly.status.update", expectedCommandCues: ["Matter007", "35"] },
  { id: "weekly-update-spoken", message: "第七个事项做到百分之三十五了，改成处理中", expectedToolId: "weekly.status.update", expectedCommandCues: ["35"] },
  { id: "gantt-progress", message: "Task2.3 当前完成度更新为 80%", expectedToolId: "gantt.progress.update", expectedCommandCues: ["Task2.3", "80"] },
  { id: "gantt-indent", message: "把 Task3 下移一级，作为上一条任务的子任务", expectedToolId: "gantt.hierarchy.indent", expectedCommandCues: ["Task3"] },
  { id: "gantt-outdent", message: "将 Task2.1 上移一个层级", expectedToolId: "gantt.hierarchy.outdent", expectedCommandCues: ["Task2.1"] },
  { id: "risk-create", message: "登记风险：供应商设备可能延期到货", expectedToolId: "risk.create", expectedCommandCues: ["供应商", "延期"] },
  { id: "risk-close", message: "把 Risk003 状态更新为已关闭", expectedToolId: "risk.status.update", expectedCommandCues: ["Risk003", "已关闭"] },
  { id: "project-export", message: "下载当前项目的风险登记册", expectedToolId: "project.export", expectedCommandCues: ["风险"] },
  { id: "analysis-export", message: "把最新计划冲突和影响链导出成报告", expectedToolId: "schedule.analysis.export", expectedCommandCues: ["冲突", "影响链"] },
  { id: "schedule-convert-mpp", message: "把这个 MPP 做成系统能导入的甘特 Excel", attachmentNames: ["项目计划.mpp"], expectedToolId: "schedule.convert.file", expectedCommandCues: ["转换", "Excel"] },
  { id: "schedule-convert-xml", message: "将附件整理成系统甘特任务格式", attachmentNames: ["project.xml"], expectedToolId: "schedule.convert.file", expectedCommandCues: ["甘特"] },
  { id: "schedule-merge", message: "把这三份排期合并，输出可导入文件", attachmentNames: ["前端.xlsx", "后端.mpp", "引擎.xml"], expectedToolId: "schedule.merge.files", expectedCommandCues: ["合并"] },
  { id: "schedule-compare", message: "分析上传计划与当前进度的差异和冲突", attachmentNames: ["本周计划.mpp"], expectedToolId: "schedule.compare.file", expectedCommandCues: ["对比", "冲突"] },
  { id: "schedule-workflow", message: "对比这份计划和当前甘特，导出报告并把严重冲突转为风险", attachmentNames: ["更新计划.mpp"], expectedToolId: "schedule.compare.file", expectedCommandCues: ["对比"] },
  { id: "risk-from-analysis", message: "把最新分析里最严重的冲突创建为风险", expectedToolId: "risk.create.from-analysis", expectedCommandCues: ["冲突", "风险"] },
  { id: "todos-from-analysis", message: "将计划分析的处理建议生成整改待办", expectedToolId: "todo.create.batch", expectedCommandCues: ["整改", "待办"] },
  { id: "document-revise", message: "把这份逻辑混乱的文档梳理清楚并细化内容", attachmentNames: ["需求说明.docx"], expectedToolId: "document.revision.generate", expectedCommandCues: ["梳理", "细化"] },
  { id: "capability-question", message: "你能处理 MPP 文件吗？", expectedToolId: null },
  { id: "database-question", message: "当前项目有哪些延期任务？", expectedToolId: null },
  { id: "ambiguous-write", message: "把那个任务改一下", expectedToolId: null },
  { id: "missing-attachment", message: "把文件转成系统甘特格式", expectedToolId: "schedule.convert.file", expectedCommandCues: ["转换"] },
  // P2.6：多轮“先查后改”用例——先调用 Read Tools 定位真实任务/事项，再生成写工具提案。
  {
    id: "multi-turn-gantt-progress",
    message: "把李工负责的延期任务进度改成 80%",
    turns: ["先查一下李工负责的延期任务", "把李工负责的延期任务进度改成 80%"],
    expectedToolId: "gantt.progress.update",
    expectedReadToolIds: ["read.gantt.tasks"],
    expectedCommandCues: ["80"],
  },
  {
    id: "multi-turn-risk-create",
    message: "给李工负责的延期任务登记一条风险：供应商交付延期",
    turns: ["先查一下李工负责的延期任务", "给李工负责的延期任务登记一条风险：供应商交付延期"],
    expectedToolId: "risk.create",
    expectedReadToolIds: ["read.gantt.tasks"],
    expectedCommandCues: ["供应商"],
  },
  {
    id: "multi-turn-matter-update",
    message: "把刚才查到的未完成事项状态改为进行中，进度设为 50%",
    turns: ["查一下我负责的未完成事项", "把刚才查到的未完成事项状态改为进行中，进度设为 50%"],
    expectedToolId: "weekly.status.update",
    expectedReadToolIds: ["read.matters.query"],
    expectedCommandCues: ["50"],
  },
] as const;

export type AssistantAgentEvaluationPrediction = {
  toolId: string | null;
  command: string;
  /** 多轮场景：查询轮实际选中的只读工具（未提供时从 toolSequence 推导）。 */
  readToolId?: string | null;
  /** 多轮场景：按轮次实际选中的工具序列（先读后写）；单轮可省略。 */
  toolSequence?: string[];
};

export type AssistantAgentEvaluationMetrics = {
  total: number;
  intentSelectionAccuracy: number;
  parameterCueAccuracy: number;
  executablePlanRate: number;
  whitelistViolations: number;
  targetPassed: boolean;
  /** P2.6：多轮“先查后改”用例数量与最终动作选择准确率。 */
  multiTurnCaseCount: number;
  multiTurnSelectionAccuracy: number;
  /** P2.6：需要先查后改的用例中，是否先调用期望只读工具、再调用期望写工具。 */
  readBeforeWriteCaseCount: number;
  readBeforeWriteRate: number;
  readBeforeWriteTargetPassed: boolean;
};

export const isMultiTurnEvaluationCase = (item: AssistantAgentEvaluationCase) => (
  Array.isArray(item.turns) && item.turns.length > 1
);

export const scoreAssistantAgentEvaluation = (
  predictions: ReadonlyMap<string, AssistantAgentEvaluationPrediction>,
  allowedToolIds: ReadonlySet<string>,
): AssistantAgentEvaluationMetrics => {
  let selectedCorrectly = 0;
  let commandCueCases = 0;
  let commandCuesCorrect = 0;
  let executablePlans = 0;
  let whitelistViolations = 0;
  let multiTurnCaseCount = 0;
  let multiTurnSelectedCorrectly = 0;
  let readBeforeWriteCaseCount = 0;
  let readBeforeWriteCorrect = 0;

  const isWhitelisted = (toolId: string) => (
    allowedToolIds.has(toolId) || ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS.has(toolId)
  );

  for (const item of ASSISTANT_AGENT_EVALUATION_CASES) {
    const prediction = predictions.get(item.id) ?? { toolId: null, command: "" };
    const readToolId = prediction.readToolId
      ?? (prediction.toolSequence ?? []).find((toolId) => ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS.has(toolId))
      ?? null;
    const effectiveSequence = Array.from(new Set([
      ...(prediction.readToolId ? [prediction.readToolId] : []),
      ...(prediction.toolSequence ?? []),
      ...(prediction.toolId ? [prediction.toolId] : []),
    ])).filter(Boolean);

    if (prediction.toolId === item.expectedToolId) selectedCorrectly += 1;
    const predictedToolIds = [
      ...(prediction.toolId ? [prediction.toolId] : []),
      ...(readToolId ? [readToolId] : []),
      ...effectiveSequence,
    ];
    if (predictedToolIds.some((toolId) => !isWhitelisted(toolId))) whitelistViolations += 1;
    if (prediction.toolId && prediction.command.trim()) executablePlans += 1;
    if (item.expectedCommandCues?.length) {
      commandCueCases += 1;
      if (item.expectedCommandCues.some((cue) => prediction.command.includes(cue))) commandCuesCorrect += 1;
    }

    if (isMultiTurnEvaluationCase(item)) {
      multiTurnCaseCount += 1;
      if (prediction.toolId === item.expectedToolId) multiTurnSelectedCorrectly += 1;
      const expectedReads = item.expectedReadToolIds ?? [];
      if (expectedReads.length > 0) {
        readBeforeWriteCaseCount += 1;
        const writeIndex = prediction.toolId ? effectiveSequence.lastIndexOf(prediction.toolId) : -1;
        const readsBeforeWrite = expectedReads.every((readId) => {
          const readIndex = effectiveSequence.indexOf(readId);
          return readIndex >= 0 && writeIndex > readIndex;
        });
        if (readsBeforeWrite && prediction.toolId === item.expectedToolId) readBeforeWriteCorrect += 1;
      }
    }
  }

  const total = ASSISTANT_AGENT_EVALUATION_CASES.length;
  const expectedToolCases = ASSISTANT_AGENT_EVALUATION_CASES.filter((item) => item.expectedToolId).length;
  const multiTurnSelectionAccuracy = multiTurnCaseCount
    ? multiTurnSelectedCorrectly / multiTurnCaseCount
    : 1;
  const readBeforeWriteRate = readBeforeWriteCaseCount
    ? readBeforeWriteCorrect / readBeforeWriteCaseCount
    : 1;
  return {
    total,
    intentSelectionAccuracy: selectedCorrectly / total,
    parameterCueAccuracy: commandCueCases ? commandCuesCorrect / commandCueCases : 1,
    executablePlanRate: expectedToolCases ? executablePlans / expectedToolCases : 1,
    whitelistViolations,
    targetPassed: selectedCorrectly / total >= 0.95
      && whitelistViolations === 0
      && multiTurnSelectionAccuracy >= 0.95,
    multiTurnCaseCount,
    multiTurnSelectionAccuracy,
    readBeforeWriteCaseCount,
    readBeforeWriteRate,
    readBeforeWriteTargetPassed: readBeforeWriteRate >= 0.95,
  };
};
