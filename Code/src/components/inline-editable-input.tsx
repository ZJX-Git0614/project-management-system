"use client";

import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { isImeComposing } from "@/lib/keyboard-ime";

/**
 * 行内编辑输入框的公共行为：
 * - 文本先缓冲在组件内部的 localValue，键入期间不触发父级 setDraft / 整表重渲染；
 * - 失焦（或 Enter 触发 blur）时才把最终值回写给父级；
 * - Escape 取消本次编辑，不提交；
 * - 中文输入法合成态下的 Enter / Escape 不触发提交或取消；
 * - 外部 value 变化（撤销、重置、重命名等）时同步本地缓冲。
 */

type UseInlineEditableValueOptions = {
  value: string;
  onCommit: (nextValue: string) => void;
  onCancel?: () => void;
  onPreviewChange?: (nextValue: string) => void;
  multiline: boolean;
};

function useInlineEditableValue({ value, onCommit, onCancel, onPreviewChange, multiline }: UseInlineEditableValueOptions) {
  const [localValue, setLocalValue] = useState(value);
  const cancelledRef = useRef(false);

  useEffect(() => {
    setLocalValue(value);
    cancelledRef.current = false;
  }, [value]);

  const handleChange = (event: { target: { value: string } }) => {
    cancelledRef.current = false;
    setLocalValue(event.target.value);
    // 仅回写父级 ref（不触发 setState）：用于未失焦就点击外部提交时读取最新文本。
    onPreviewChange?.(event.target.value);
  };

  const handleBlur = () => {
    if (cancelledRef.current) return;
    if (localValue !== value) onCommit(localValue);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelledRef.current = true;
      setLocalValue(value);
      onCancel?.();
      return;
    }
    if (event.key !== "Enter") return;
    if (multiline && event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.blur();
  };

  return { localValue, handleChange, handleBlur, handleKeyDown };
}

type SharedProps = {
  value: string;
  onCommit: (nextValue: string) => void;
  onCancel?: () => void;
  /**
   * 键入时同步最新文本给父级内部 ref（不得在其中调用 setState）。
   * 用于“未失焦直接点击外部区域提交”的场景，避免读取到旧草稿。
   */
  onPreviewChange?: (nextValue: string) => void;
};

export type InlineEditableInputProps = SharedProps & Omit<
  ComponentProps<typeof Input>,
  "value" | "defaultValue" | "onChange" | "onBlur" | "onKeyDown" | "onInput"
>;

export type InlineEditableTextareaProps = SharedProps & Omit<
  ComponentProps<typeof Textarea>,
  "value" | "defaultValue" | "onChange" | "onBlur" | "onKeyDown" | "onInput"
>;

export function InlineEditableInput({
  value,
  onCommit,
  onCancel,
  onPreviewChange,
  ...rest
}: InlineEditableInputProps) {
  const { localValue, handleChange, handleBlur, handleKeyDown } = useInlineEditableValue({
    value,
    onCommit,
    onCancel,
    onPreviewChange,
    multiline: false,
  });
  return (
    <Input
      {...rest}
      data-inline-editable="input"
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
}

export function InlineEditableTextarea({
  value,
  onCommit,
  onCancel,
  onPreviewChange,
  ...rest
}: InlineEditableTextareaProps) {
  const { localValue, handleChange, handleBlur, handleKeyDown } = useInlineEditableValue({
    value,
    onCommit,
    onCancel,
    onPreviewChange,
    multiline: true,
  });
  return (
    <Textarea
      {...rest}
      data-inline-editable="textarea"
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
}
