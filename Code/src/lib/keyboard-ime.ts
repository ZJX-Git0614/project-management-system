import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * 判断键盘事件是否处于中文输入法（IME）合成态。
 *
 * 合成态下用户按 Enter / Escape 是在选词或取消候选，不应触发消息发送、
 * 行内编辑提交、关闭弹窗等业务行为。
 */
export function isImeComposing(
  event: ReactKeyboardEvent<HTMLElement> | globalThis.KeyboardEvent,
): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return Boolean(native.isComposing || (native as { keyCode?: number }).keyCode === 229);
}
