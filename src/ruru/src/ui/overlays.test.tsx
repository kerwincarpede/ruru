import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeys } from "../browser/keys";
import Menu from "./Menu";
import Message from "./Message";
import { UNDO_MS } from "../browser/answers";
import { clearMessage, clearUndo, SHORT_MS, showMessage } from "./message";
import Question from "./Question";
import Sheet, { SHEET_MS } from "./Sheet";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  act(clearMessage);
  vi.useRealTimers();
});

const key = (name: string, more = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name, ...more });

describe("a menu", () => {
  it("opens to its first item, moves with the arrows, and gives the button back", () => {
    const [open, remove] = [vi.fn(), vi.fn()];
    render(<Menu label="More" items={[{ label: "Export", icon: "download", onSelect: open }, { label: "Delete", icon: "trash", danger: true, onSelect: remove }]} />);
    const button = screen.getByRole("button", { name: "More", expanded: false });
    fireEvent.click(button);
    expect(screen.getByRole("menuitem", { name: "Export" })).toHaveFocus();
    key("ArrowUp");
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    key("Home");
    expect(screen.getByRole("menuitem", { name: "Export" })).toHaveFocus();
    key("Escape");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(remove).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("a question", () => {
  it("that asks for something answers on Enter, and can't be left while it works", () => {
    const [yes, no, around] = [vi.fn(), vi.fn(), vi.fn()];
    const ask = (more: { disabled?: boolean; busy?: boolean }) => (
      <form onSubmit={around}>
        <Question asks title="Who is it?" yes="Save" onYes={yes} onNo={no} {...more}>
          <input aria-label="Name" />
        </Question>
      </form>
    );
    const { rerender } = render(ask({ disabled: true }));
    const enter = () => fireEvent.submit(screen.getByLabelText<HTMLInputElement>("Name").form as HTMLFormElement);
    enter();
    expect(yes).not.toHaveBeenCalled();
    rerender(ask({}));
    enter();
    expect(yes).toHaveBeenCalledOnce();
    expect(around).not.toHaveBeenCalled();
    rerender(ask({ busy: true }));
    enter();
    key("Escape");
    expect(yes).toHaveBeenCalledOnce();
    expect(no).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("with nothing to answer only closes", () => {
    render(<Question title="Scan this code" no="Close" onNo={vi.fn()} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("starts on No, keeps Tab inside, and Escape means no", () => {
    const [yes, no] = [vi.fn(), vi.fn()];
    render(
      <Question danger title="Delete this incident?" about="This can’t be undone." yes="Delete" onYes={yes} onNo={no}>
        <p>Frigate keeps its own.</p>
      </Question>,
    );
    expect(screen.getByRole("dialog", { name: "Delete this incident?" })).toHaveTextContent("Frigate keeps its own.");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    key("Tab", { shiftKey: true });
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
    key("Tab");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    screen.getByRole("button", { name: "Cancel" }).blur();
    key("Tab");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    screen.getByRole("button", { name: "Cancel" }).blur();
    key("Tab", { shiftKey: true });
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
    key("Escape");
    fireEvent.pointerDown(document.querySelector(".scrim") as Element);
    expect(no).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(yes).toHaveBeenCalledOnce();
  });
});

describe("a question where both answers do something", () => {
  it("can be left without giving either", () => {
    const [yes, no, leave] = [vi.fn(), vi.fn(), vi.fn()];
    render(<Question title="The wall has changed" no="Use it" yes="Replace it" onYes={yes} onNo={no} onLeave={leave} />);
    key("Escape");
    expect(leave).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Use it" }));
    expect(no).toHaveBeenCalledOnce();
    expect(leave).toHaveBeenCalledOnce();
    expect(yes).not.toHaveBeenCalled();
  });
});

describe("a sheet", () => {
  const point = (target: Element | Window, type: string, y: number, at: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y, button: 0 });
    Object.defineProperties(event, { pointerId: { value: 1 }, timeStamp: { value: at } });
    act(() => void target.dispatchEvent(event));
  };
  const sheet = (open: boolean, close = () => {}) => (
    <Sheet label="Activity" open={open} onClose={close}>
      {(handle) => <header {...handle}>Today</header>}
    </Sheet>
  );

  it("rises, and is gone once it has sunk", () => {
    const { rerender } = render(sheet(false));
    expect(screen.queryByText("Today")).not.toBeInTheDocument();
    rerender(sheet(true));
    act(() => void vi.advanceTimersByTime(20));
    expect(screen.getByRole("dialog", { name: "Activity" })).toHaveClass("is-open");
    rerender(sheet(false));
    expect(screen.getByText("Today").parentElement).toHaveAttribute("inert");
    act(() => void vi.advanceTimersByTime(SHEET_MS));
    expect(screen.queryByText("Today")).not.toBeInTheDocument();
  });

  it("closes when pulled far or fast, and springs back otherwise", () => {
    const close = vi.fn();
    render(sheet(true, close));
    const box = screen.getByRole("dialog");
    const pull = (to: number, time: number, end = "pointerup") => {
      point(screen.getByText("Today"), "pointerdown", 10, 1);
      point(window, "pointermove", to, time);
      const held = box.style.transform;
      point(window, end, to, time);
      act(() => void vi.advanceTimersByTime(0));
      return held;
    };
    expect(pull(60, 1000)).toBe("translateY(50px)");
    expect(box.style.transform).toBe("");
    expect(pull(13, 6)).toBe("");
    pull(400, 1000, "pointercancel");
    expect(close).not.toHaveBeenCalled();
    pull(200, 1000);
    pull(60, 50);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("a message", () => {
  it("goes by itself, and waits longer while it can be undone", () => {
    render(<Message />);
    act(() => showMessage("No picture from Pool"));
    expect(screen.getByRole("status")).toHaveTextContent("No picture from Pool");
    act(() => void vi.advanceTimersByTime(SHORT_MS));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    const undo = vi.fn();
    act(() => showMessage("Marked all fine", undo, UNDO_MS));
    act(() => void vi.advanceTimersByTime(UNDO_MS - 1));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("where a message sits", () => {
  const at = (element: Element, left: number, top: number, width: number, height: number) => {
    element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
  };
  const place = (wide: (text: string) => number, picture: [number, number, number, number], inert = false) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return wide(this.textContent ?? "");
    });
    const { container } = render(
      <>
        <div className="stage" inert={inert} />
        <Message />
      </>,
    );
    at(container.firstElementChild as Element, ...picture);
    act(() => showMessage("Marked a real concern", vi.fn(), UNDO_MS, "Real concern"));
    return screen.getByRole("button", { name: "Undo" }).parentElement as HTMLElement;
  };
  afterEach(() => vi.restoreAllMocks());

  it("is in the corner of the picture", () => {
    const message = place(() => 200, [20, 40, 600, 340]);
    expect(message).toHaveClass("is-up");
    expect(message).toHaveStyle({ top: "50px" });
    expect(message).toHaveTextContent("Marked a real concern");
  });

  it("says it in fewer words on a small picture", () => {
    const message = place((text) => text.length * 10, [0, 40, 260, 140]);
    expect(message).toHaveClass("is-up");
    expect(message).toHaveTextContent(/^Real concern/);
  });

  it("is at the foot when no picture has room or can be seen", () => {
    expect(place(() => 400, [0, 40, 260, 140])).not.toHaveClass("is-up");
  });

  it("is at the foot when the picture is scrolled away", () => {
    expect(place(() => 100, [0, -60, 600, 340])).not.toHaveClass("is-up");
  });

  it("is at the foot when the picture lies under something", () => {
    expect(place(() => 100, [0, 40, 600, 340], true)).not.toHaveClass("is-up");
  });
});

describe("a message with Undo", () => {
  const offer = (undo = vi.fn()) => {
    act(() => showMessage("Marked a real concern", undo, UNDO_MS));
    return undo;
  };
  const button = () => screen.queryByRole("button", { name: "Undo" });

  it("makes way for a question, and is back after it for the time it has left", () => {
    const ask = (asking: boolean) => (
      <>
        <Message />
        {asking && <Question title="Mark a high threat as fine?" yes="Yes, all fine" onYes={() => {}} onNo={() => {}} />}
      </>
    );
    const { rerender } = render(ask(false));
    const undo = offer();
    rerender(ask(true));
    expect(button()).not.toBeInTheDocument();
    expect(document.querySelector(".message")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(4000));
    rerender(ask(false));
    fireEvent.click(button() as HTMLElement);
    expect(undo).toHaveBeenCalledOnce();
    offer();
    rerender(ask(true));
    act(() => void vi.advanceTimersByTime(UNDO_MS));
    rerender(ask(false));
    expect(button()).not.toBeInTheDocument();
  });

  it("makes way for a menu", () => {
    render(
      <>
        <Message />
        <Menu label="More" items={[{ label: "Export", icon: "download", onSelect: () => {} }]} />
      </>,
    );
    offer();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(button()).not.toBeInTheDocument();
    key("Escape");
    expect(button()).toBeInTheDocument();
  });

  it("goes with its page", () => {
    render(<Message />);
    act(() => showMessage("Marked all fine", vi.fn(), UNDO_MS));
    act(clearUndo);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("comes back after a short one, for the time it has left", () => {
    render(<Message />);
    act(() => showMessage("Marked all fine", vi.fn(), UNDO_MS));
    act(() => void vi.advanceTimersByTime(1000));
    act(() => showMessage("No picture from Pool"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(SHORT_MS));
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(UNDO_MS - SHORT_MS - 1000));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("keys", () => {
  it("work on the page, and not while typing, with a modifier or under a dialog", () => {
    const run = vi.fn();
    function Page({ asking }: { asking: boolean }) {
      useKeys({ a: run });
      return (
        <>
          <input aria-label="Name" />
          {asking && <Question title="Sure?" yes="Yes" onYes={() => {}} onNo={() => {}} />}
        </>
      );
    }
    const { rerender } = render(<Page asking={false} />);
    fireEvent.keyDown(document.body, { key: "A" });
    fireEvent.keyDown(document.body, { key: "b" });
    expect(run).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "a" });
    fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
    rerender(<Page asking />);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(run).toHaveBeenCalledOnce();
  });

  it("do not fire while a menu is open", () => {
    const run = vi.fn();
    function Page() {
      useKeys({ a: run });
      return <Menu label="More" items={[{ label: "Export", icon: "download", onSelect: () => {} }]} />;
    }
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(run).not.toHaveBeenCalled();
  });
});
