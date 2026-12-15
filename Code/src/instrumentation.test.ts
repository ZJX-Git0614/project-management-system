import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  startSystemBackupScheduler: vi.fn(),
  startApprovalScheduler: vi.fn(),
  startAssistantCleanupScheduler: vi.fn(),
}));

vi.mock("@/lib/system-backup-scheduler", () => ({
  startSystemBackupScheduler: mocks.startSystemBackupScheduler,
}));
vi.mock("@/lib/approval-scheduler", () => ({
  startApprovalScheduler: mocks.startApprovalScheduler,
}));
vi.mock("@/lib/assistant-cleanup-scheduler", () => ({
  startAssistantCleanupScheduler: mocks.startAssistantCleanupScheduler,
}));

describe("instrumentation register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PMS_PRIMARY_WORKER", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the assistant cleanup scheduler in production on the primary worker", async () => {
    const { register } = await import("./instrumentation");

    await register();

    expect(mocks.startSystemBackupScheduler).toHaveBeenCalledTimes(1);
    expect(mocks.startApprovalScheduler).toHaveBeenCalledTimes(1);
    expect(mocks.startAssistantCleanupScheduler).toHaveBeenCalledTimes(1);
  });

  it("does not start the assistant cleanup scheduler on non-primary workers", async () => {
    vi.stubEnv("PMS_PRIMARY_WORKER", "0");
    const { register } = await import("./instrumentation");

    await register();

    expect(mocks.startSystemBackupScheduler).not.toHaveBeenCalled();
    expect(mocks.startApprovalScheduler).not.toHaveBeenCalled();
    expect(mocks.startAssistantCleanupScheduler).not.toHaveBeenCalled();
  });

  it("does not start the assistant cleanup scheduler outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { register } = await import("./instrumentation");

    await register();

    expect(mocks.startAssistantCleanupScheduler).not.toHaveBeenCalled();
  });
});
