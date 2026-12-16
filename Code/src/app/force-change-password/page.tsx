"use client";

import { FormEvent, Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/contexts/auth-context";

export default function ForceChangePasswordPage() {
  return (
    <Suspense fallback={null}>
      <ForceChangePasswordPageInner />
    </Suspense>
  )
}

function ForceChangePasswordPageInner() {
  const { user, loading: authLoading, changePassword } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = searchParams.get("return") || "";
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) {
      const dest = returnTo ? `/login?return=${encodeURIComponent(returnTo)}` : "/login";
      router.replace(dest);
    }
  }, [authLoading, user, router, returnTo]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");

    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致");
      return;
    }
    if (newPassword.length < 6) {
      setError("密码至少 6 位");
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(newPassword);
      router.replace(returnTo || "/projects");
    } catch (e) {
      setError(e instanceof Error ? e.message : "密码修改失败");
    } finally {
      setSubmitting(false);
    }
  };

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="text-sm text-muted-foreground">加载中...</div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-lg border border-border bg-card p-8 shadow-sm"
      >
        <div className="mb-8 text-center">
          <div className="inline-flex size-3 rounded-full bg-primary shadow-[0_0_10px_var(--color-primary)]" />
          <div className="mt-4 text-lg font-semibold text-foreground">首次登录 — 修改密码</div>
          <div className="mt-1 text-xs text-muted-foreground">请设置您的新密码</div>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="space-y-5">
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">新密码</label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="至少 6 位"
              required
              minLength={6}
              autoFocus
              className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">确认新密码</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入新密码"
              required
              className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20"
            />
          </div>
          <div className="flex justify-center pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="h-9 w-44 rounded-md bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {submitting ? "修改中..." : "确认修改"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
