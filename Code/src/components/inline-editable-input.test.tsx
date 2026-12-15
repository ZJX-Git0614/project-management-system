import { fireEvent, render, screen } from "@testing-library/react";
import { memo, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { InlineEditableInput, InlineEditableTextarea } from "@/components/inline-editable-input";

describe("InlineEditableInput", () => {
  it("buffers text locally and commits once on blur", () => {
    const onCommit = vi.fn();
    render(<InlineEditableInput aria-label="事项名称" value="初始值" onCommit={onCommit} />);
    const input = screen.getByLabelText("事项名称");

    fireEvent.change(input, { target: { value: "初" } });
    fireEvent.change(input, { target: { value: "初始值-新" } });
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("初始值-新");
  });

  it("commits and blurs on Enter without leaving the input focused", () => {
    const onCommit = vi.fn();
    render(<InlineEditableInput aria-label="事项名称" value="旧值" onCommit={onCommit} />);
    const input = screen.getByLabelText("事项名称");
    input.focus();
    fireEvent.change(input, { target: { value: "新值" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("新值");
    expect(input).not.toHaveFocus();
  });

  it("does not commit on Enter while the Chinese IME is composing", () => {
    const onCommit = vi.fn();
    render(<InlineEditableInput aria-label="事项名称" value="旧值" onCommit={onCommit} />);
    const input = screen.getByLabelText("事项名称");
    input.focus();
    fireEvent.change(input, { target: { value: "旧值中" } });

    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });
    expect(onCommit).toHaveBeenCalledWith("旧值中");
  });

  it("cancels on Escape, restores the external value, and does not commit on the following blur", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(
      <InlineEditableInput aria-label="事项名称" value="原值" onCommit={onCommit} onCancel={onCancel} />,
    );
    const input = screen.getByLabelText("事项名称");
    input.focus();
    fireEvent.change(input, { target: { value: "被丢弃的输入" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue("原值");

    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("syncs the local buffer when the external value changes", () => {
    const { rerender } = render(
      <InlineEditableInput aria-label="事项名称" value="第一版" onCommit={vi.fn()} />,
    );
    const input = screen.getByLabelText("事项名称");
    fireEvent.change(input, { target: { value: "本地输入" } });
    rerender(<InlineEditableInput aria-label="事项名称" value="外部更新" onCommit={vi.fn()} />);
    expect(input).toHaveValue("外部更新");
  });
});

describe("InlineEditableTextarea", () => {
  it("keeps Shift+Enter for a newline and submits on a plain Enter", () => {
    const onCommit = vi.fn();
    render(<InlineEditableTextarea aria-label="事项描述" value="旧描述" onCommit={onCommit} />);
    const textarea = screen.getByLabelText("事项描述");
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "第一行\n第二行" } });

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true, isComposing: false });
    expect(onCommit).not.toHaveBeenCalled();
    expect(textarea).toHaveFocus();

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: false, keyCode: 13 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("第一行\n第二行");
  });
});

describe("InlineEditableInput render isolation", () => {
  it("does not re-render the parent or 200 memoized rows while typing 20 characters", () => {
    let parentRenders = 0;
    let staticRowRenders = 0;

    const StaticRow = memo(function StaticRow({ index }: { index: number }) {
      staticRowRenders += 1;
      return <div data-testid={`static-row-${index}`}>static {index}</div>;
    });

    function Harness() {
      parentRenders += 1;
      const [committed, setCommitted] = useState("初始");
      return (
        <div>
          {Array.from({ length: 200 }, (_, index) => <StaticRow key={index} index={index} />)}
          <InlineEditableInput
            aria-label="行内编辑"
            value={committed}
            onCommit={setCommitted}
          />
          <span data-testid="committed">{committed}</span>
        </div>
      );
    }

    render(<Harness />);
    const input = screen.getByLabelText("行内编辑");
    const parentRendersAfterMount = parentRenders;
    const staticRowRendersAfterMount = staticRowRenders;

    let nextValue = "";
    for (let index = 0; index < 20; index += 1) {
      nextValue += "字";
      fireEvent.change(input, { target: { value: nextValue } });
    }

    // 键入 20 个字符期间，父级与 200 个静态行都没有重新渲染。
    expect(parentRenders).toBe(parentRendersAfterMount);
    expect(staticRowRenders).toBe(staticRowRendersAfterMount);

    input.focus();
    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 13 });

    // 提交后父级只渲染一次；静态行由 React.memo 跳过，仍为 0 次新增渲染。
    expect(parentRenders).toBe(parentRendersAfterMount + 1);
    expect(staticRowRenders).toBe(staticRowRendersAfterMount);
    expect(screen.getByTestId("committed")).toHaveTextContent("字".repeat(20));
  });
});
