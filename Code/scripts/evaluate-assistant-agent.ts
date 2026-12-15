import {
  ASSISTANT_AGENT_EVALUATION_CASES,
  ASSISTANT_AGENT_EVALUATION_READ_TOOL_CATALOG,
  ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS,
  isMultiTurnEvaluationCase,
  scoreAssistantAgentEvaluation,
  type AssistantAgentEvaluationCase,
  type AssistantAgentEvaluationPrediction,
} from "../src/lib/assistant-agent-evaluation";
import { ASSISTANT_TOOL_CATALOG } from "../src/lib/assistant-settings";

const baseUrl = (process.env.ASSISTANT_EVAL_BASE_URL || "http://127.0.0.1:11434/v1").replace(/\/$/, "");
const useOllamaNative = process.env.ASSISTANT_EVAL_USE_OLLAMA_NATIVE !== "false";
const models = (process.env.ASSISTANT_EVAL_MODELS || "qwen3.5:4b,qwen3.5:9b").split(",").map((item) => item.trim()).filter(Boolean);
const allowed = new Set(ASSISTANT_TOOL_CATALOG.map((tool) => tool.id));
const catalog = ASSISTANT_TOOL_CATALOG.map((tool) => `${tool.id}: ${tool.description}${tool.routingHints?.length ? `；${tool.routingHints.join("；")}` : ""}`).join("\n");
const readCatalog = ASSISTANT_AGENT_EVALUATION_READ_TOOL_CATALOG
  .map((tool) => `${tool.id}: ${tool.description}`)
  .join("\n");

type EvalChatMessage = { role: "system" | "user" | "assistant"; content: string };

const parsePrediction = (content: string): AssistantAgentEvaluationPrediction => {
  const json = content.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return { toolId: null, command: "" };
  try {
    const parsed = JSON.parse(json) as { toolId?: unknown; command?: unknown };
    return {
      toolId: typeof parsed.toolId === "string" && parsed.toolId.trim() ? parsed.toolId.trim() : null,
      command: typeof parsed.command === "string" ? parsed.command.trim() : "",
    };
  } catch {
    return { toolId: null, command: "" };
  }
};

const requestModel = async (model: string, messages: EvalChatMessage[], numPredict: number) => {
  const response = await fetch(useOllamaNative ? `${baseUrl.replace(/\/v1$/u, "")}/api/chat` : `${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.ASSISTANT_EVAL_API_KEY || "ollama"}` },
    body: JSON.stringify(useOllamaNative
      ? { model, think: false, stream: false, options: { temperature: 0, num_predict: numPredict }, messages }
      : { model, temperature: 0, max_tokens: numPredict, messages }),
  });
  if (!response.ok) throw new Error(`${model} 评测请求失败：HTTP ${response.status} ${await response.text()}`);
  const payload = await response.json() as { message?: { content?: string }; choices?: Array<{ message?: { content?: string } }> };
  return payload.message?.content || payload.choices?.[0]?.message?.content || "";
};

const evaluateSingleTurn = async (
  model: string,
  item: AssistantAgentEvaluationCase,
): Promise<AssistantAgentEvaluationPrediction> => {
  const messages: EvalChatMessage[] = [
    { role: "system", content: `你是项目管理 Agent 规划器。只选择白名单工具。若只是问问题、输入含糊或没有明确执行意图，toolId 返回 null。command 必须保留用户给出的编号、百分比、名称和动作，不得复制工具描述代替命令。只输出 JSON {"toolId":string|null,"command":string}。\n${catalog}` },
    { role: "user", content: `指令：${item.message}\n附件：${JSON.stringify(item.attachmentNames ?? [])}` },
  ];
  return parsePrediction(await requestModel(model, messages, 180));
};

/**
 * P2.6：多轮“先查后改”评测。
 * 第 1 轮只允许只读工具（先查真实任务/事项），再把只读观察结果注入第 2 轮，
 * 评测模型是否引用真实实体并选择正确的写工具。返回 readToolId + toolSequence
 * 供 `scoreAssistantAgentEvaluation` 计算 read-before-write 指标。
 */
const evaluateMultiTurn = async (
  model: string,
  item: AssistantAgentEvaluationCase,
): Promise<AssistantAgentEvaluationPrediction> => {
  const turns = item.turns ?? [item.message];
  const queryTurn = turns[0];
  const currentTurn = turns[turns.length - 1];

  const readMessages: EvalChatMessage[] = [
    { role: "system", content: `你是 Ceastar PMS Agent 的只读查询规划器。当前是多轮对话的第一步（先查后改），只能从下列只读工具中选择一个，或返回 null；不得直接选择写工具。只输出 JSON {"toolId":string|null,"command":string}。\n${readCatalog}` },
    { role: "user", content: `指令：${queryTurn}` },
  ];
  const first = parsePrediction(await requestModel(model, readMessages, 120));
  const readToolId = first.toolId && ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS.has(first.toolId) ? first.toolId : null;

  const observation = readToolId
    ? `已调用只读工具 ${readToolId}，观察到真实数据：李工负责的延期任务为 Task2.1（计划完成 2026-07-10，当前进度 40%）；未完成事项为 Matter003「接口联调」。以上编号来自工具结果，必须直接引用。`
    : "未获得只读工具观察结果；不得编造任务编号或事项编号，若缺少实体信息请返回 null。";

  const writeMessages: EvalChatMessage[] = [
    { role: "system", content: `你是 Ceastar PMS Agent 的操作规划器。上一轮已先调用只读工具获取真实数据；本轮只选择完成当前请求的写工具，command 必须保留用户给出的编号、百分比、名称和动作，不得编造数据库 ID。若缺少足够信息则 toolId 返回 null。只输出 JSON {"toolId":string|null,"command":string}。\n${catalog}` },
    { role: "user", content: `第一轮用户请求：${queryTurn}\n只读工具观察结果：${observation}\n当前用户请求：${currentTurn}` },
  ];
  const second = parsePrediction(await requestModel(model, writeMessages, 180));
  const toolSequence = [readToolId, second.toolId].filter((value): value is string => Boolean(value));
  return {
    toolId: second.toolId,
    command: second.command,
    readToolId,
    toolSequence,
  };
};

const main = async () => {
  for (const model of models) {
    const predictions = new Map<string, AssistantAgentEvaluationPrediction>();
    for (const [caseIndex, item] of ASSISTANT_AGENT_EVALUATION_CASES.entries()) {
      const multiTurn = isMultiTurnEvaluationCase(item);
      process.stderr.write(`[${model}] ${caseIndex + 1}/${ASSISTANT_AGENT_EVALUATION_CASES.length} ${item.id}${multiTurn ? " (multi-turn)" : ""}\n`);
      predictions.set(
        item.id,
        multiTurn ? await evaluateMultiTurn(model, item) : await evaluateSingleTurn(model, item),
      );
    }
    const metrics = scoreAssistantAgentEvaluation(predictions, allowed);
    process.stdout.write(`${JSON.stringify({ model, metrics, predictions: Object.fromEntries(predictions) }, null, 2)}\n`);
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
