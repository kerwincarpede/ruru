import { fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSpot } from "./useSpot";

let tops: Record<string, number>;
let scrolled: number;

function Page({ columns }: { columns: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useSpot(box, columns);
  const parts = ["first", "second", "third"].map((part) => <p key={part}>{part}</p>);
  return (
    <div ref={box} data-testid="box">
      {columns ? <div>{parts}</div> : parts}
    </div>
  );
}

beforeEach(() => {
  scrolled = 0;
  tops = { first: -300, second: 20, third: 400 };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { top: this.matches("p") ? tops[this.textContent ?? ""] : 0 } as DOMRect;
  });
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrolled);
  Element.prototype.scrollBy = (...by: unknown[]) => {
    scrolled += by[1] as number;
  };
});

describe("details on a phone that folds", () => {
  it("shows the same words at the top when the page is laid out again", () => {
    scrolled = 300;
    const { rerender, getByTestId } = render(<Page columns={false} />);
    fireEvent.scroll(getByTestId("box"));
    tops = { first: -300, second: -180, third: 400 };
    rerender(<Page columns />);
    expect(scrolled).toBe(100);
  });

  it("does the same when only the width changes", () => {
    scrolled = 300;
    const { getByTestId } = render(<Page columns={false} />);
    fireEvent.scroll(getByTestId("box"));
    tops.second = 70;
    fireEvent(window, new Event("resize"));
    expect(scrolled).toBe(350);
  });

  it("keeps to the place while the page settles, until it is scrolled by hand", () => {
    scrolled = 300;
    const { getByTestId } = render(<Page columns={false} />);
    const box = getByTestId("box");
    fireEvent.scroll(box);
    tops.second = 70;
    fireEvent(window, new Event("resize"));
    tops.second = 150;
    fireEvent.scroll(box);
    fireEvent(window, new Event("resize"));
    expect(scrolled).toBe(480);
    fireEvent.wheel(box);
    fireEvent.scroll(box);
    fireEvent(window, new Event("resize"));
    expect(scrolled).toBe(480);
  });

  it("stays at the top for someone who has not scrolled", () => {
    const { rerender, getByTestId } = render(<Page columns={false} />);
    fireEvent.scroll(getByTestId("box"));
    tops.second = 500;
    rerender(<Page columns />);
    expect(scrolled).toBe(0);
  });
});
