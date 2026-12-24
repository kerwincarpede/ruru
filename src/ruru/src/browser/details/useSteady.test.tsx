import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSteady } from "./useSteady";

let tops: Record<string, number>;
let scrolled: number;

function Page({ parts, on = true }: { parts: string[]; on?: boolean }) {
  const box = useSteady(parts, on);
  return (
    <div ref={box} data-testid="box">
      {parts.map((part) => (
        <p key={part}>{part}</p>
      ))}
    </div>
  );
}

beforeEach(() => {
  scrolled = 0;
  tops = { first: 100, second: 400, third: 700 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { top: this.matches("p") ? tops[this.textContent ?? ""] : 0, height: 768 } as DOMRect;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrolled);
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((to) => {
    scrolled = to;
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1768);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(768);
});

describe("text that changes while it is read", () => {
  it("keeps the line being read where it is", () => {
    scrolled = 500;
    const { rerender, getByTestId } = render(<Page parts={["first", "third"]} />);
    fireEvent.scroll(getByTestId("box"));
    tops = { first: 340, second: 100, third: 940 };
    rerender(<Page parts={["second", "first", "third"]} />);
    expect(scrolled).toBe(740);
    fireEvent.scroll(getByTestId("box"));
    rerender(<Page parts={["second", "first"]} />);
    expect(scrolled).toBe(740);
  });

  it("stays at the top for someone who has not scrolled, and rests when it is complete", () => {
    const { rerender } = render(<Page parts={["first"]} />);
    tops.first = 300;
    rerender(<Page parts={["second", "first"]} />);
    expect(scrolled).toBe(0);
    scrolled = 500;
    tops.first = 900;
    rerender(<Page parts={["second", "first", "third"]} on={false} />);
    expect(scrolled).toBe(500);
  });
});
