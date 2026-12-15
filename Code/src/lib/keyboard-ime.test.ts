import { describe, expect, it } from "vitest";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { isImeComposing } from "@/lib/keyboard-ime";

const nativeEvent = (init: { isComposing?: boolean; keyCode?: number }) => ({
  isComposing: init.isComposing ?? false,
  keyCode: init.keyCode ?? 13,
}) as unknown as globalThis.KeyboardEvent;

const reactEvent = (init: { isComposing?: boolean; keyCode?: number }) => ({
  nativeEvent: nativeEvent(init),
}) as unknown as ReactKeyboardEvent<HTMLElement>;

describe("isImeComposing", () => {
  it("detects a native event while the IME composition session is active", () => {
    expect(isImeComposing(nativeEvent({ isComposing: true }))).toBe(true);
  });

  it("detects keyCode 229 even when isComposing is unavailable", () => {
    expect(isImeComposing(nativeEvent({ keyCode: 229 }))).toBe(true);
    expect(isImeComposing(reactEvent({ keyCode: 229 }))).toBe(true);
  });

  it("reads the native event from a React synthetic keyboard event", () => {
    expect(isImeComposing(reactEvent({ isComposing: true }))).toBe(true);
    expect(isImeComposing(reactEvent({ isComposing: false, keyCode: 13 }))).toBe(false);
  });

  it("returns false for a regular Enter keydown", () => {
    expect(isImeComposing(nativeEvent({ isComposing: false, keyCode: 13 }))).toBe(false);
  });
});
