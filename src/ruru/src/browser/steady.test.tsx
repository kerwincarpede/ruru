import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSteady } from "./steady";

let tops: Record<string, number>;
const scrolled = vi.fn();

function Page({ parts, on = true }: { parts: string[]; on?: boolean }) {
  const box = useSteady(parts, on);
  return (
    <div ref={box}>
      {parts.map((part) => (
        <p key={part} className="claim">
          {part}
        </p>
      ))}
    </div>
  );
}

beforeEach(() => {
  scrolled.mockClear();
  tops = { first: 100, second: 400, third: 700 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { top: tops[this.textContent ?? ""] ?? 0, bottom: 0 } as DOMRect;
  });
  const page = document.documentElement;
  Object.defineProperties(page, { scrollTop: { value: 500, configurable: true, writable: true }, scrollHeight: { value: 1768, configurable: true }, clientHeight: { value: 768, configurable: true } });
  page.scrollBy = scrolled as never;
});

describe("a page that grows", () => {
  it("keeps the line being read where it is", () => {
    const { rerender } = render(<Page parts={["first", "third"]} />);
    window.dispatchEvent(new Event("scroll"));
    tops = { first: 340, second: 100, third: 940 };
    rerender(<Page parts={["second", "first", "third"]} />);
    expect(scrolled).toHaveBeenCalledWith({ top: 240, behavior: "instant" });
    window.dispatchEvent(new Event("scroll"));
    rerender(<Page parts={["second", "first"]} />);
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("stays at the top for someone who has not scrolled, and rests when it is complete", () => {
    document.documentElement.scrollTop = 0;
    const { rerender } = render(<Page parts={["first"]} />);
    tops.first = 300;
    rerender(<Page parts={["second", "first"]} />);
    document.documentElement.scrollTop = 500;
    tops.first = 900;
    rerender(<Page parts={["second", "first", "third"]} on={false} />);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
