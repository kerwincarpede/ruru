import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startLayout } from "../layout";
import { useWhole } from "./useWhole";

const PICTURE = 220;
const WORDS = 200;

let stop: () => void;

const resize = (width: number, height: number) =>
  act(() => {
    window.innerWidth = width;
    window.innerHeight = height;
    window.dispatchEvent(new Event("resize"));
  });

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const pictureNow = () => parseFloat(document.querySelector<HTMLElement>(".alarm-picture")?.style.height ?? "") || PICTURE;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.className === "alarm-answer" ? 80 : pictureNow();
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const under = WORDS + pictureNow();
    if (this.className === "alarm-ai") return new DOMRect(0, under, 390, 60);
    return this.tagName === "LI" ? new DOMRect(0, under + 66, 390, 28) : new DOMRect(0, 0, 390, 500);
  });
  stop = startLayout();
});

afterEach(() => {
  resize(1024, 768);
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Page() {
  const page = useRef<HTMLDivElement>(null);
  useWhole(page);
  return (
    <div ref={page}>
      <div className="alarm-top">
        <div className="alarm-picture" />
        <div className="alarm-ai" />
      </div>
      <ul className="alarm-more">
        <li>Person at the gate</li>
      </ul>
      <div className="alarm-answer" />
    </div>
  );
}

it("keeps a live alarm clear of its answers on a phone, and leaves other screens alone", () => {
  resize(390, 600);
  const { container } = render(<Page />);
  const picture = container.querySelector<HTMLElement>(".alarm-picture");
  const row = container.querySelector<HTMLElement>("li");
  expect(picture?.style.height).toBe("146px");
  expect(row?.style.marginTop).toBe("8px");
  resize(1440, 900);
  expect(picture?.style.height).toBe("");
  expect(row?.style.marginTop).toBe("");
});
