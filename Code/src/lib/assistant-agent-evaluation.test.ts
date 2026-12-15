import { describe, expect, it } from "vitest";

import {
  ASSISTANT_AGENT_EVALUATION_CASES,
  ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS,
  isMultiTurnEvaluationCase,
  scoreAssistantAgentEvaluation,
  type AssistantAgentEvaluationPrediction,
} from "@/lib/assistant-agent-evaluation";
import { ASSISTANT_TOOL_CATALOG } from "@/lib/assistant-settings";

describe("assistant small-model evaluation", () => {
  it("scores intent, parameter cues, executable output and whitelist violations separately", () => {
    const predictions = new Map(ASSISTANT_AGENT_EVALUATION_CASES.map((item) => [item.id, {
      toolId: item.expectedToolId,
      command: item.expectedToolId ? `${item.message} ${item.expectedCommandCues?.join(" ") || "执行"}` : "",
    }]));
    const metrics = scoreAssistantAgentEvaluation(predictions, new Set(ASSISTANT_TOOL_CATALOG.map((tool) => tool.id)));

    expect(metrics).toMatchObject({
      intentSelectionAccuracy: 1,
      parameterCueAccuracy: 1,
      executablePlanRate: 1,
      whitelistViolations: 0,
      targetPassed: true,
    });
  });

  it("includes multi-turn read-then-write cases with expected read and write tools", () => {
    const multiTurnCases = ASSISTANT_AGENT_EVALUATION_CASES.filter(isMultiTurnEvaluationCase);

    expect(multiTurnCases.length).toBeGreaterThanOrEqual(3);
    for (const item of multiTurnCases) {
      expect(item.turns!.length).toBeGreaterThan(1);
      expect(item.turns!.at(-1)).toBe(item.message);
      expect(item.expectedToolId).toBeTruthy();
      expect(item.expectedReadToolIds?.length).toBeGreaterThan(0);
      for (const readToolId of item.expectedReadToolIds ?? []) {
        expect(ASSISTANT_AGENT_EVALUATION_READ_TOOL_IDS.has(readToolId)).toBe(true);
      }
    }
    expect(multiTurnCases.map((item) => item.expectedToolId)).toEqual(expect.arrayContaining([
      "gantt.progress.update",
      "risk.create",
      "weekly.status.update",
    ]));
  });

  it("scores read-before-write ordering separately from final tool selection", () => {
    const predictions = new Map<string, AssistantAgentEvaluationPrediction>();
    for (const item of ASSISTANT_AGENT_EVALUATION_CASES) {
      if (isMultiTurnEvaluationCase(item)) {
        predictions.set(item.id, {
          toolId: item.expectedToolId,
          command: `${item.message} ${item.expectedCommandCues?.join(" ") || "执行"}`,
          readToolId: item.expectedReadToolIds?.[0] ?? null,
          toolSequence: [...(item.expectedReadToolIds ?? []), item.expectedToolId!],
        });
      } else {
        predictions.set(item.id, {
          toolId: item.expectedToolId,
          command: item.expectedToolId ? `${item.message} ${item.expectedCommandCues?.join(" ") || "执行"}` : "",
        });
      }
    }

    const metrics = scoreAssistantAgentEvaluation(
      predictions,
      new Set(ASSISTANT_TOOL_CATALOG.map((tool) => tool.id)),
    );

    expect(metrics).toMatchObject({
      intentSelectionAccuracy: 1,
      parameterCueAccuracy: 1,
      executablePlanRate: 1,
      whitelistViolations: 0,
      targetPassed: true,
      multiTurnCaseCount: 3,
      multiTurnSelectionAccuracy: 1,
      readBeforeWriteCaseCount: 3,
      readBeforeWriteRate: 1,
      readBeforeWriteTargetPassed: true,
    });
  });

  it("penalizes multi-turn cases that skip the read step or call the write tool first", () => {
    const multiTurnCases = ASSISTANT_AGENT_EVALUATION_CASES.filter(isMultiTurnEvaluationCase);
    const predictions = new Map<string, AssistantAgentEvaluationPrediction>();
    for (const item of ASSISTANT_AGENT_EVALUATION_CASES) {
      predictions.set(item.id, {
        toolId: item.expectedToolId,
        command: item.expectedToolId ? `${item.message} ${item.expectedCommandCues?.join(" ") || "执行"}` : "",
      });
    }
    // 第一条多轮用例：只选对写工具，但把写工具放在读工具之前（顺序错误）。
    const [firstCase] = multiTurnCases;
    predictions.set(firstCase.id, {
      toolId: firstCase.expectedToolId,
      command: firstCase.message,
      toolSequence: [firstCase.expectedToolId!, firstCase.expectedReadToolIds![0]],
    });
    // 第二条多轮用例：调用白名单外的工具。
    const secondCase = multiTurnCases[1];
    predictions.set(secondCase.id, {
      toolId: "shell.exec",
      command: secondCase.message,
      readToolId: secondCase.expectedReadToolIds![0],
      toolSequence: [secondCase.expectedReadToolIds![0], "shell.exec"],
    });
    // 第三条多轮用例：未提供查询轮工具（旧式仅单工具预测）。
    const thirdCase = multiTurnCases[2];
    predictions.set(thirdCase.id, {
      toolId: thirdCase.expectedToolId,
      command: thirdCase.message,
    });

    const metrics = scoreAssistantAgentEvaluation(
      predictions,
      new Set(ASSISTANT_TOOL_CATALOG.map((tool) => tool.id)),
    );

    expect(metrics.multiTurnCaseCount).toBe(3);
    expect(metrics.multiTurnSelectionAccuracy).toBeCloseTo(2 / 3);
    expect(metrics.readBeforeWriteCaseCount).toBe(3);
    expect(metrics.readBeforeWriteRate).toBe(0);
    expect(metrics.readBeforeWriteTargetPassed).toBe(false);
    expect(metrics.whitelistViolations).toBe(1);
    expect(metrics.targetPassed).toBe(false);
  });
});
