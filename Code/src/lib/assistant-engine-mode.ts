import type { AssistantRuntimeConfig } from "@/lib/assistant-settings";

/**
 * P2.5 渐进式灰度切换开关：`ASSISTANT_AGENT_ENGINE_MODE="react" | "legacy" | "auto"`（默认 auto）。
 *
 * - `legacy`：强制旧确定性规则引擎（保留全部既有离线问答与快捷指令）；
 * - `react`：强制 ReAct Agent Loop；若模型未配置（缺少 baseUrl/model）则优雅降级 legacy（degraded=true）；
 * - `auto`：仅当 runtime.llmProvider 同时具备 baseUrl 与 model 时走 ReAct，否则 legacy。
 *
 * 说明：`auto` 判定为 legacy 时（例如现有单测 mock 的 `{ id, name, model }` 无 baseUrl，且 agentEnabled=false），
 * 旧路径的 resolveProjectAssistantAction / planProjectAssistantQueryWithModel / callProjectAssistantModel 调用序列保持不变。
 */
export type AssistantAgentEngineMode = "react" | "legacy" | "auto";

export const ASSISTANT_AGENT_ENGINE_MODE_ENV = "ASSISTANT_AGENT_ENGINE_MODE";
export const DEFAULT_ASSISTANT_AGENT_ENGINE_MODE: AssistantAgentEngineMode = "auto";
export const ASSISTANT_AGENT_ENGINE_MODES: readonly AssistantAgentEngineMode[] = ["react", "legacy", "auto"];

export const parseAssistantAgentEngineMode = (value: unknown): AssistantAgentEngineMode => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized === "react") return "react";
  if (normalized === "legacy") return "legacy";
  return DEFAULT_ASSISTANT_AGENT_ENGINE_MODE;
};

export const getAssistantAgentEngineMode = (
  env: Record<string, string | undefined> = process.env,
): AssistantAgentEngineMode => parseAssistantAgentEngineMode(env[ASSISTANT_AGENT_ENGINE_MODE_ENV]);

/**
 * 模型运行时可用性判定：必须存在 llmProvider，且 baseUrl 与 model 均为非空字符串。
 * 注意允许传入缺少 baseUrl 的 mock 对象（历史单测 mock 只有 id/name/model），因此按 unknown 字段做运行时校验。
 */
export type AssistantModelRuntimeShape = {
  llmProvider?: {
    baseUrl?: unknown;
    model?: unknown;
  } | null;
};

export const isAssistantModelConfigured = (runtime: AssistantModelRuntimeShape | null | undefined): boolean => {
  const provider = runtime?.llmProvider;
  if (!provider || typeof provider !== "object") return false;
  const baseUrl = typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "";
  const model = typeof provider.model === "string" ? provider.model.trim() : "";
  return Boolean(baseUrl && model);
};

export type AssistantEngineReason =
  | "MODE_LEGACY"
  | "MODE_REACT"
  | "MODE_AUTO_MODEL_AVAILABLE"
  | "MODE_AUTO_MODEL_UNAVAILABLE"
  | "REACT_MODEL_UNAVAILABLE";

export type AssistantEngineDecision = {
  /** 生效的配置模式。 */
  mode: AssistantAgentEngineMode;
  /** 实际执行的引擎。 */
  engine: "react" | "legacy";
  /** 是否具备可用模型配置。 */
  modelAvailable: boolean;
  /** 仅当显式要求 react 但模型不可用、降级为 legacy 时为 true。 */
  degraded: boolean;
  reason: AssistantEngineReason;
};

export const resolveAssistantAgentEngine = (params: {
  runtime: Pick<AssistantRuntimeConfig, "llmProvider"> | AssistantModelRuntimeShape | null | undefined;
  env?: Record<string, string | undefined>;
}): AssistantEngineDecision => {
  const env = params.env ?? process.env;
  const mode = getAssistantAgentEngineMode(env);
  const modelAvailable = isAssistantModelConfigured(params.runtime as AssistantModelRuntimeShape);
  if (mode === "legacy") {
    return { mode, engine: "legacy", modelAvailable, degraded: false, reason: "MODE_LEGACY" };
  }
  if (mode === "react") {
    return modelAvailable
      ? { mode, engine: "react", modelAvailable, degraded: false, reason: "MODE_REACT" }
      : { mode, engine: "legacy", modelAvailable, degraded: true, reason: "REACT_MODEL_UNAVAILABLE" };
  }
  return modelAvailable
    ? { mode, engine: "react", modelAvailable, degraded: false, reason: "MODE_AUTO_MODEL_AVAILABLE" }
    : { mode, engine: "legacy", modelAvailable, degraded: false, reason: "MODE_AUTO_MODEL_UNAVAILABLE" };
};

export const shouldUseReactAssistantEngine = (params: {
  runtime: Pick<AssistantRuntimeConfig, "llmProvider"> | AssistantModelRuntimeShape | null | undefined;
  env?: Record<string, string | undefined>;
}): boolean => resolveAssistantAgentEngine(params).engine === "react";
