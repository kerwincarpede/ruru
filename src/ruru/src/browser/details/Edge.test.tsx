import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { key, settle, showScene } from "../../test/detailsScene";
import { mockCommands } from "../../test/mockCommands";
import { startLayout } from "../layout";

const DETAILS = 384;
const STAGE = 800;
const ROOM = DETAILS + STAGE - 440;

const layout = (width: number, height: number) => {
  [window.innerWidth, window.innerHeight] = [width, height];
  window.dispatchEvent(new Event("resize"));
};
let stop: () => void;

beforeEach(() => {
  layout(1440, 900);
  stop = startLayout();
  mockCommands({});
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const set = parseFloat(this.closest<HTMLElement>(".scene")?.style.getPropertyValue("--details-width") ?? "");
    const details = Number.isNaN(set) ? DETAILS : set;
    const width = this.classList.contains("details") ? details : DETAILS + STAGE - details;
    return { width, height: 900, left: 0, top: 0, right: width, bottom: 900, x: 0, y: 0, toJSON: () => null };
  });
});
afterEach(() => {
  stop();
  layout(1024, 768);
  vi.restoreAllMocks();
});

const edge = () => screen.getByRole("separator", { name: "Width of details" });
const scene = () => document.querySelector<HTMLElement>(".scene")!;
const width = () => scene().style.getPropertyValue("--details-width");
const open = () => screen.queryByRole("heading", { name: "Details" }) !== null;
const drag = (from: number, to: number) => {
  fireEvent.pointerDown(edge(), { pointerId: 1, button: 0, clientX: from });
  fireEvent.pointerMove(edge(), { pointerId: 1, clientX: to });
};
const again = async () => {
  cleanup();
  await showScene({ open: false });
};

describe("the edge of the details", () => {
  it("follows a drag, and the width is there on the next visit", async () => {
    await showScene();
    expect(width()).toBe("");
    drag(900, 800);
    expect(width()).toBe("484px");
    expect(scene()).toHaveAttribute("data-resizing");
    expect(window.localStorage.getItem("ruru.details.width")).toBeNull();
    fireEvent.pointerMove(edge(), { pointerId: 2, clientX: 100 });
    expect(width()).toBe("484px");
    fireEvent.pointerUp(edge(), { pointerId: 1, clientX: 800 });
    expect(scene()).not.toHaveAttribute("data-resizing");
    expect(edge()).toHaveAttribute("aria-valuenow", "484");
    await again();
    expect(width()).toBe("484px");
  });

  it("leaves room for the picture and for the words", async () => {
    await showScene();
    drag(900, 0);
    expect(width()).toBe(`${ROOM}px`);
    fireEvent.pointerMove(edge(), { pointerId: 1, clientX: 1400 });
    expect(width()).toBe("320px");
  });

  it("keeps nothing of a press that does not move, or of another button", async () => {
    await showScene();
    fireEvent.pointerDown(edge(), { pointerId: 1, button: 2, clientX: 900 });
    fireEvent.pointerMove(edge(), { pointerId: 1, clientX: 700 });
    drag(900, 900);
    fireEvent.pointerUp(edge(), { pointerId: 1, clientX: 900 });
    expect(width()).toBe("");
    expect(window.localStorage.getItem("ruru.details.width")).toBeNull();
  });

  it("moves with the arrow keys, and leaves the moment where it is", async () => {
    await showScene();
    edge().focus();
    const before = screen.getByTestId("where").textContent;
    key("ArrowLeft");
    expect(width()).toBe("408px");
    expect(edge()).toHaveAttribute("aria-valuenow", "408");
    key("ArrowRight");
    key("ArrowRight");
    expect(width()).toBe("360px");
    key("Home");
    expect(width()).toBe("320px");
    key("End");
    expect(width()).toBe(`${ROOM}px`);
    expect(screen.getByTestId("where")).toHaveTextContent(before!);
    expect(window.localStorage.getItem("ruru.details.width")).toBe(String(ROOM));
  });

  it("goes back to the usual width with a double-click", async () => {
    window.localStorage.setItem("ruru.details.width", "600");
    await showScene();
    expect(width()).toBe("600px");
    fireEvent.doubleClick(edge());
    expect(width()).toBe("");
    expect(edge()).toHaveAttribute("aria-valuenow", String(DETAILS));
    await again();
    expect(width()).toBe("");
  });

  it("releases resizing when pointer capture is lost", async () => {
    await showScene();
    drag(900, 800);
    expect(scene()).toHaveAttribute("data-resizing");
    fireEvent.lostPointerCapture(edge(), { pointerId: 1 });
    expect(scene()).not.toHaveAttribute("data-resizing");
    expect(window.localStorage.getItem("ruru.details.width")).toBe("484");
    fireEvent.pointerMove(edge(), { pointerId: 1, clientX: 600 });
    expect(width()).toBe("484px");
  });

  it("is only there where the details lie beside the picture", async () => {
    layout(390, 844);
    window.localStorage.setItem("ruru.details.width", "600");
    await showScene();
    expect(open()).toBe(true);
    expect(document.querySelector(".details-edge")).toBeNull();
    expect(width()).toBe("");
  });
});

describe("open details", () => {
  it("are open on the next visit, until they are closed", async () => {
    await showScene();
    await again();
    expect(open()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    await settle(400);
    await again();
    expect(open()).toBe(false);
  });

  it("do not cover the picture on a phone, and a phone changes nothing", async () => {
    window.localStorage.setItem("ruru.details", "open");
    layout(390, 844);
    await showScene({ open: false });
    expect(open()).toBe(false);
    key("d");
    key("d");
    expect(window.localStorage.getItem("ruru.details")).toBe("open");
  });
});
