import { describe, expect, it } from "vitest";

import {
  ASSISTANT_TOOL_CATALOG,
  buildAssistantToolParameters,
  getAssistantToolOpenAISchema,
  getAssistantToolParameters,
  getAssistantWriteToolOpenAISchemas,
  validateAssistantToolArgs,
  validateAssistantToolArgsDetailed,
} from "@/lib/assistant-settings";

describe("assistant write tool structured schemas (P2.4)", () => {
  it("publishes a complete standard JSON Schema for every whitelisted write tool", () => {
    expect(ASSISTANT_TOOL_CATALOG.length).toBeGreaterThanOrEqual(27);
    const toolIds = ASSISTANT_TOOL_CATALOG.map((tool) => tool.id);
    expect(new Set(toolIds).size).toBe(toolIds.length);

    for (const tool of ASSISTANT_TOOL_CATALOG) {
      expect(tool.parameters).toMatchObject({ type: "object", additionalProperties: false });
      expect(Array.isArray(tool.parameters.required)).toBe(true);
      expect(tool.parameters).toEqual(buildAssistantToolParameters(tool));

      const inputKeys = Object.keys(tool.inputSchema.properties);
      expect(Object.keys(tool.parameters.properties)).toEqual(inputKeys);
      const expectedRequired = inputKeys.filter((key) => tool.inputSchema.properties[key].required);
      expect(tool.parameters.required).toEqual(expectedRequired);

      for (const [name, field] of Object.entries(tool.inputSchema.properties)) {
        const parameter = tool.parameters.properties[name];
        expect(parameter.description).toBeTruthy();
        // 每个字段都必须带中文说明，便于模型正确填参。
        expect(parameter.description).toMatch(/[\u4e00-\u9fa5]/);
        if (field.enum) expect(parameter.enum).toEqual(field.enum);
        if (field.type === "string") {
          expect(parameter.type).toBe("string");
          if (field.minLength !== undefined) expect(parameter.minLength).toBe(field.minLength);
          if (field.maxLength !== undefined) expect(parameter.maxLength).toBe(field.maxLength);
        }
        if (field.type === "number") {
          expect(parameter.type).toBe("number");
          if (field.minimum !== undefined) expect(parameter.minimum).toBe(field.minimum);
          if (field.maximum !== undefined) expect(parameter.maximum).toBe(field.maximum);
        }
        if (field.type === "boolean") expect(parameter.type).toBe("boolean");
        if (field.type === "string[]") expect(parameter).toMatchObject({ type: "array", items: { type: "string" } });
        if (field.type === "number[]") expect(parameter).toMatchObject({ type: "array", items: { type: "number" } });
      }
    }
  });

  it("documents nested risk / issue / todo item schemas for structured batch tools", () => {
    const riskBatch = getAssistantToolParameters("risk.create.batch")!;
    expect(riskBatch.properties.risks).toMatchObject({ type: "array", minItems: 1, maxItems: 50 });
    expect(riskBatch.properties.risks.items).toMatchObject({
      type: "object",
      required: ["riskName"],
      additionalProperties: false,
    });
    expect(Object.keys(riskBatch.properties.risks.items!.properties!)).toEqual(expect.arrayContaining([
      "riskName",
      "category",
      "trigger",
      "probability",
      "impact",
      "level",
      "response",
      "owner",
      "status",
      "targetDate",
    ]));
    expect(riskBatch.properties.risks.items!.properties!.level).toMatchObject({ enum: ["高", "中", "低"] });
    expect(riskBatch.properties.risks.items!.properties!.status).toMatchObject({ enum: ["识别中", "跟踪中", "处理中", "已关闭"] });

    const issue = getAssistantToolParameters("risk.create.from-analysis")!.properties.issue;
    expect(issue).toMatchObject({ type: "object", required: ["message"] });
    expect(issue.properties?.severity).toMatchObject({ enum: ["INFO", "WARNING", "ERROR"] });
    expect(issue.properties?.taskIds).toMatchObject({ type: "array", items: { type: "string" } });

    const todoItems = getAssistantToolParameters("todo.create.batch")!.properties.items;
    expect(todoItems).toMatchObject({ type: "array", minItems: 1, maxItems: 50 });
    expect(todoItems.items).toMatchObject({ type: "object", required: ["title"], additionalProperties: false });
    expect(todoItems.items!.properties).toHaveProperty("detail");
  });

  it("builds OpenAI function tools for all catalog entries and filters to enabled ids", () => {
    const all = getAssistantWriteToolOpenAISchemas();
    expect(all).toHaveLength(ASSISTANT_TOOL_CATALOG.length);
    expect(all.map((tool) => tool.function.name)).toEqual(ASSISTANT_TOOL_CATALOG.map((tool) => tool.id));
    for (const tool of all) {
      expect(tool.type).toBe("function");
      const definition = ASSISTANT_TOOL_CATALOG.find((item) => item.id === tool.function.name)!;
      expect(tool.function.description).toContain(definition.description);
      expect(tool.function.parameters).toMatchObject({ type: "object", additionalProperties: false });
    }

    const enabledIds = ["gantt.progress.update", "risk.create"];
    expect(getAssistantWriteToolOpenAISchemas({ agentEnabledToolIds: enabledIds }).map((tool) => tool.function.name))
      .toEqual(["gantt.progress.update", "risk.create"]);
    expect(getAssistantWriteToolOpenAISchemas(enabledIds).map((tool) => tool.function.name))
      .toEqual(["gantt.progress.update", "risk.create"]);
    expect(getAssistantWriteToolOpenAISchemas([])).toEqual([]);

    expect(getAssistantToolOpenAISchema("gantt.progress.update")?.function.parameters.properties.progress)
      .toMatchObject({ type: "number", minimum: 0, maximum: 100 });
    expect(getAssistantToolOpenAISchema("missing.tool")).toBeNull();
  });

  it("keeps generic validation compatible while collecting all detailed errors", () => {
    expect(validateAssistantToolArgs("gantt.progress.update", { taskId: "task-1", progress: 35 })).toMatchObject({ ok: true });
    expect(validateAssistantToolArgs("gantt.progress.update", { taskId: "t", progress: 10, extra: 1 })).toMatchObject({ ok: false });

    const detail = validateAssistantToolArgsDetailed("gantt.progress.update", { taskId: "", progress: 101, injected: true });
    expect(detail.ok).toBe(false);
    if (!detail.ok) {
      expect(detail.errors.length).toBeGreaterThanOrEqual(3);
      const joined = detail.errors.join("\n");
      expect(joined).toContain("injected");
      expect(joined).toContain("progress");
      expect(joined).toContain("taskId");
    }

    // 嵌套必填字段也纳入强类型校验，防止模型把无名称对象或纯指令塞进批量工具。
    expect(validateAssistantToolArgs("risk.create.batch", { risks: [{ riskName: "供应商延期风险" }] })).toMatchObject({ ok: true });
    expect(validateAssistantToolArgsDetailed("risk.create.batch", { risks: [{ category: "进度" }] }).ok).toBe(false);
    expect(validateAssistantToolArgsDetailed("risk.create.from-analysis", { analysisRunId: "run-1", issue: {} }).ok).toBe(false);
    expect(validateAssistantToolArgsDetailed("todo.create.batch", { analysisRunId: "run-1", items: [{ detail: "无标题" }] }).ok).toBe(false);
  });
});
