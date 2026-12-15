import { afterEach, describe, expect, it, vi } from "vitest";

import { api, parseDownloadFileName } from "@/lib/api-client";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("download filename parsing", () => {
  it("decodes UTF-8 RFC 5987 filenames", () => {
    expect(parseDownloadFileName(
      "attachment; filename*=UTF-8''F26007-%E9%A1%B9%E7%9B%AE%E9%A2%84%E7%AE%97%E5%88%86%E6%9E%90.xlsx",
    )).toBe("F26007-项目预算分析.xlsx");
  });

  it("supports quoted legacy filenames and strips path segments", () => {
    expect(parseDownloadFileName('attachment; filename="reports\\risk-register.xlsx"')).toBe("risk-register.xlsx");
  });

  it("does not reuse a cached business-data response", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }),
    );

    await api.get("/api/projects/project-1/gantt-tasks");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-1/gantt-tasks",
      expect.objectContaining({ cache: "no-store" }),
    );
  });
});

describe("cross-account session cache cleanup", () => {
  it("clears current project and undo caches when clearing auth", () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem("pms-auth-token", "token-a");
    window.localStorage.setItem("pms-auth-user", JSON.stringify({ id: "user-a" }));
    window.localStorage.setItem("pms.currentProjectId", "project-a");
    window.sessionStorage.setItem("ceastar:module-history:v1:project-a:WEEKLY_ITEMS", "{}");
    window.sessionStorage.setItem("ceastar:module-history-session:v1", "session");
    window.sessionStorage.setItem("ceastar:gantt-history:v1:project-a", "{}");
    window.sessionStorage.setItem("pms.some-cache", "value");
    window.sessionStorage.setItem("unrelated-key", "keep");

    api.clearAuth();

    expect(window.localStorage.getItem("pms-auth-token")).toBeNull();
    expect(window.localStorage.getItem("pms-auth-user")).toBeNull();
    expect(window.localStorage.getItem("pms.currentProjectId")).toBeNull();
    expect(window.sessionStorage.getItem("ceastar:module-history:v1:project-a:WEEKLY_ITEMS")).toBeNull();
    expect(window.sessionStorage.getItem("ceastar:module-history-session:v1")).toBeNull();
    expect(window.sessionStorage.getItem("ceastar:gantt-history:v1:project-a")).toBeNull();
    expect(window.sessionStorage.getItem("pms.some-cache")).toBeNull();
    expect(window.sessionStorage.getItem("unrelated-key")).toBe("keep");
  });

  it("clears previous account caches when login switches to another user", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    api.saveAuth("token-a", {
      id: "user-a",
      username: "a",
      displayName: "用户 A",
      assignedRoleNames: [],
      passwordResetRequired: false,
    });
    window.localStorage.setItem("pms.currentProjectId", "project-a");
    window.sessionStorage.setItem("ceastar:gantt-history:v1:project-a", "{}");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        token: "token-b",
        user: {
          id: "user-b",
          username: "b",
          displayName: "用户 B",
          assignedRoleNames: [],
          passwordResetRequired: false,
        },
      },
    }), { status: 200 }));

    await api.login("b", "password");

    expect(window.localStorage.getItem("pms.currentProjectId")).toBeNull();
    expect(window.sessionStorage.getItem("ceastar:gantt-history:v1:project-a")).toBeNull();
    expect(api.getStoredUser()?.id).toBe("user-b");
  });

  it("keeps current project cache when the same user logs in again", async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    api.saveAuth("token-a", {
      id: "user-a",
      username: "a",
      displayName: "用户 A",
      assignedRoleNames: [],
      passwordResetRequired: false,
    });
    window.localStorage.setItem("pms.currentProjectId", "project-a");
    window.sessionStorage.setItem("ceastar:gantt-history:v1:project-a", "{}");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: true,
      data: {
        token: "token-a2",
        user: {
          id: "user-a",
          username: "a",
          displayName: "用户 A",
          assignedRoleNames: [],
          passwordResetRequired: false,
        },
      },
    }), { status: 200 }));

    await api.login("a", "password");

    expect(window.localStorage.getItem("pms.currentProjectId")).toBe("project-a");
    expect(window.sessionStorage.getItem("ceastar:gantt-history:v1:project-a")).toBe("{}");
  });
});
