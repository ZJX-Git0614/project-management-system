import { describe, expect, it } from "vitest";

import {
  ASSISTANT_AGENT_ENGINE_MODE_ENV,
  getAssistantAgentEngineMode,
  isAssistantModelConfigured,
  parseAssistantAgentEngineMode,
  resolveAssistantAgentEngine,
  shouldUseReactAssistantEngine,
} from "@/lib/assistant-engine-mode";

const configuredRuntime = {
  llmProvider: {
    id: "provider-1",
    providerKind: "LLM",
    providerType: "OPENAI_COMPATIBLE",
    name: "本地模型",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3.5:4b",
    apiKey: "",
  },
} as const;

const legacyMockRuntime = {
  // 既有 route.test.ts 的 mock 形态：缺少 baseUrl，必须判定为模型不可用。
  llmProvider: { id: "provider-1", name: "本地模型", model: "qwen3" },
} as const;

describe("assistant agent engine mode parsing", () => {
  it("defaults to auto for empty and unknown values", () => {
    expect(parseAssistantAgentEngineMode(undefined)).toBe("auto");
    expect(parseAssistantAgentEngineMode(null)).toBe("auto");
    expect(parseAssistantAgentEngineMode("")).toBe("auto");
    expect(parseAssistantAgentEngineMode("   ")).toBe("auto");
    expect(parseAssistantAgentEngineMode("REACT")).toBe("react");
    expect(parseAssistantAgentEngineMode(" legacy ")).toBe("legacy");
    expect(parseAssistantAgentEngineMode("unknown")).toBe("auto");
  });

  it("reads the environment variable at call time", () => {
    expect(getAssistantAgentEngineMode({})).toBe("auto");
    expect(getAssistantAgentEngineMode({ [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "react" })).toBe("react");
    expect(getAssistantAgentEngineMode({ [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "legacy" })).toBe("legacy");
  });
});

describe("assistant model availability detection", () => {
  it("requires both non-empty baseUrl and model", () => {
    expect(isAssistantModelConfigured(configuredRuntime)).toBe(true);
    expect(isAssistantModelConfigured(legacyMockRuntime)).toBe(false);
    expect(isAssistantModelConfigured({ llmProvider: null })).toBe(false);
    expect(isAssistantModelConfigured({})).toBe(false);
    expect(isAssistantModelConfigured({ llmProvider: { baseUrl: "  ", model: "qwen3" } })).toBe(false);
    expect(isAssistantModelConfigured({ llmProvider: { baseUrl: "http://model.local/v1", model: " " } })).toBe(false);
  });
});

describe("assistant agent engine selection", () => {
  it("keeps legacy when mode=legacy even if a model is configured", () => {
    const decision = resolveAssistantAgentEngine({
      runtime: configuredRuntime,
      env: { [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "legacy" },
    });
    expect(decision).toMatchObject({
      mode: "legacy",
      engine: "legacy",
      modelAvailable: true,
      degraded: false,
      reason: "MODE_LEGACY",
    });
  });

  it("uses react under auto only when the model has baseUrl and model", () => {
    expect(resolveAssistantAgentEngine({ runtime: configuredRuntime, env: {} })).toMatchObject({
      mode: "auto",
      engine: "react",
      modelAvailable: true,
      degraded: false,
      reason: "MODE_AUTO_MODEL_AVAILABLE",
    });
    // 既有单测 mock：无 baseUrl + agentEnabled=false -> 必须回退 legacy
    expect(resolveAssistantAgentEngine({ runtime: legacyMockRuntime, env: {} })).toMatchObject({
      mode: "auto",
      engine: "legacy",
      modelAvailable: false,
      degraded: false,
      reason: "MODE_AUTO_MODEL_UNAVAILABLE",
    });
    expect(resolveAssistantAgentEngine({ runtime: { llmProvider: null }, env: {} }).engine).toBe("legacy");
  });

  it("degrades react to legacy with an explicit flag when the model is unavailable", () => {
    expect(resolveAssistantAgentEngine({
      runtime: configuredRuntime,
      env: { [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "react" },
    })).toMatchObject({
      mode: "react",
      engine: "react",
      modelAvailable: true,
      degraded: false,
      reason: "MODE_REACT",
    });
    expect(resolveAssistantAgentEngine({
      runtime: legacyMockRuntime,
      env: { [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "react" },
    })).toMatchObject({
      mode: "react",
      engine: "legacy",
      modelAvailable: false,
      degraded: true,
      reason: "REACT_MODEL_UNAVAILABLE",
    });
  });

  it("exposes a boolean helper consistent with the decision", () => {
    expect(shouldUseReactAssistantEngine({ runtime: configuredRuntime, env: {} })).toBe(true);
    expect(shouldUseReactAssistantEngine({ runtime: legacyMockRuntime, env: {} })).toBe(false);
    expect(shouldUseReactAssistantEngine({
      runtime: configuredRuntime,
      env: { [ASSISTANT_AGENT_ENGINE_MODE_ENV]: "legacy" },
    })).toBe(false);
  });
});
