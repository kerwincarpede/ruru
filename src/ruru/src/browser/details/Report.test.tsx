import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { exactClock } from "../../app/times";
import { cat, drawn, gate, key, press, report, showScene, started, tokens, where } from "../../test/detailsScene";
import { mockCommands } from "../../test/mockCommands";
import { STEP_MS } from "./useWalk";

beforeEach(() => void mockCommands({}));
afterEach(() => void vi.useRealTimers());

const path = "/incidents/1000-ab/report";
const story = () => screen.getByRole("region", { name: "Report" });
const inside = () => within(story());
const read = (more: Partial<IncidentDetail> = {}) => showScene({ read: () => [{ ...gate, ...more }, cat], path, open: false, access: "incidents" });
const steps = () => within(inside().getByRole("list", { name: "Step by step" })).getAllByRole("listitem");
const now = () => inside().getByRole("list", { name: "Step by step" }).querySelector("[aria-current=step]");

describe("the report", () => {
  it("says everything, takes the focus and gives it back", async () => {
    await showScene({ access: "incidents" });
    const button = screen.getByRole("button", { name: "Read the report" });
    button.focus();
    fireEvent.click(button);
    expect(document.querySelector(".story-body")).toHaveFocus();
    expect(document.querySelector(".scene-stage")).toHaveAttribute("inert");
    for (const text of ["Someone climbed over the gate.", "A person pulls at the gate.", "It looks like a break-in.", "Whether they left."]) expect(story()).toHaveTextContent(text);
    expect(inside().getAllByRole("heading").map((title) => title.textContent)).toEqual(["Report", "Person climbed the gate", "Seen in the pictures", "What it may mean", "Not known", "Pictures it used"]);
    expect(inside().getByText("Written by Writer. The AI can be wrong.")).toBeInTheDocument();
    key("Escape");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Report" })).not.toBeInTheDocument());
    expect(window.location.pathname).toBe("/incidents/1000-ab");
    expect(document.querySelector(".scene-stage")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Read the report" })).toHaveFocus();
  });

  it("keeps the arrow keys and space from what is behind it", async () => {
    await read();
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    key("ArrowLeft");
    key(" ");
    expect(heard).not.toHaveBeenCalled();
    key("x");
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener("keydown", heard);
  });

  it("goes to the event it cites, and closes", async () => {
    await read();
    fireEvent.click(inside().getByRole("button", { name: /^Event 3: Alert: Person, Driveway/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
  });

  it("keeps the jumped moment after returning from a report opened from the incident", async () => {
    await showScene({ read: () => [{ ...gate, report: drawn }, cat], access: "incidents" });
    expect(where()).toHaveTextContent(`front_gate ${exactClock(started + 60)}`);
    fireEvent.click(screen.getByRole("button", { name: "Read the report" }));
    fireEvent.click(within(steps()[4]).getByRole("button", { name: /Opens the garage/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
    fireEvent.click(screen.getByRole("button", { name: "Read the report" }));
    fireEvent.click(within(inside().getByRole("complementary", { name: "Pictures it used" })).getByRole("button", { name: new RegExp(exactClock(started)) }));
    press("See it in the incident");
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`front_gate ${exactClock(started)}`);
  });

  it("previews what a sentence cites", async () => {
    await read();
    const cite = inside().getAllByRole("button", { name: /^Picture 1,/ })[0];
    fireEvent.pointerEnter(cite, { pointerType: "touch" });
    expect(document.querySelector(".sources-peek")).toBeNull();
    fireEvent.pointerEnter(cite, { pointerType: "mouse" });
    expect(document.querySelector(".sources-peek")).toHaveTextContent(`Picture 1${exactClock(started)}, Front gate`);
    expect(document.querySelector(".sources-peek img")).toHaveAttribute("src", `/files/1000-ab/${tokens[0]}.jpg`);
    fireEvent.pointerLeave(cite);
    expect(document.querySelector(".sources-peek")).toBeNull();
    expect(inside().queryByRole("button", { name: /gone/ })).not.toBeInTheDocument();
  });

  it("flips a citation preview below near the top edge and hides it on scroll", async () => {
    await read();
    const cite = inside().getAllByRole("button", { name: /^Picture 1,/ })[0];
    vi.spyOn(cite, "getBoundingClientRect").mockReturnValue({ left: 100, top: 40, bottom: 64, width: 34, right: 134, height: 24, x: 100, y: 40, toJSON: () => ({}) });
    fireEvent.pointerEnter(cite, { pointerType: "mouse" });
    const below = document.querySelector<HTMLElement>(".sources-peek");
    expect(below).toHaveClass("is-below");
    expect(below?.style.top).toBe("64px");
    fireEvent.scroll(document.querySelector(".story-body")!);
    expect(document.querySelector(".sources-peek")).toBeNull();
    vi.spyOn(cite, "getBoundingClientRect").mockReturnValue({ left: 100, top: 300, bottom: 324, width: 34, right: 134, height: 24, x: 100, y: 300, toJSON: () => ({}) });
    fireEvent.pointerEnter(cite, { pointerType: "mouse" });
    const above = document.querySelector<HTMLElement>(".sources-peek");
    expect(above).not.toHaveClass("is-below");
    expect(above?.style.top).toBe("300px");
  });

  it("repositions a keyboard-focused citation preview when the browser scrolls it into view", async () => {
    await read();
    const cite = inside().getAllByRole("button", { name: /^Picture 1,/ })[0];
    let rect = { left: 100, top: 600, bottom: 624, width: 34, right: 134, height: 24, x: 100, y: 600, toJSON: () => ({}) };
    vi.spyOn(cite, "getBoundingClientRect").mockImplementation(() => rect);
    const nativeMatches = cite.matches.bind(cite);
    vi.spyOn(cite, "matches").mockImplementation((selector) => selector === ":focus-visible" || nativeMatches(selector));
    fireEvent.focus(cite);
    expect(document.querySelector<HTMLElement>(".sources-peek")?.style.top).toBe("600px");
    rect = { left: 100, top: 320, bottom: 344, width: 34, right: 134, height: 24, x: 100, y: 320, toJSON: () => ({}) };
    fireEvent.scroll(document.querySelector(".story-body")!);
    expect(document.querySelector<HTMLElement>(".sources-peek")?.style.top).toBe("320px");
    rect = { left: 100, top: -40, bottom: -16, width: 34, right: 134, height: 24, x: 100, y: -40, toJSON: () => ({}) };
    fireEvent.scroll(document.querySelector(".story-body")!);
    expect(document.querySelector(".sources-peek")).toBeNull();
  });

  it("closes when another incident is chosen", async () => {
    await read();
    fireEvent.click(screen.getByTestId("where"));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/900-ab"));
  });

  it("shows how far it is, and what stands in the meantime", async () => {
    const doing = { what: "writing" as const, since: started, pictures: 3 };
    const half = { ...report, finished: false, threat: null, conclusions: [], uncertainties: [] };
    const first = await read({ doing, report: half });
    expect(inside().getByText("Being written")).toBeInTheDocument();
    expect(document.querySelectorAll(".story-caret")).toHaveLength(1);
    expect(inside().queryByRole("region", { name: "Who wrote this" })).not.toBeInTheDocument();
    first.unmount();
    const second = await read({ doing: { ...doing, what: "checking" }, report: half });
    expect(inside().getByText("Being checked")).toBeInTheDocument();
    expect(document.querySelector(".story-caret, .story-coming")).toBeNull();
    second.unmount();
    const third = await read({ report: half });
    expect(inside().getByText("Not finished")).toBeInTheDocument();
    expect(inside().getByText("It is over. The report comes next.")).toBeInTheDocument();
    third.unmount();
    const fourth = await read({ threat: null, report: { ...report, threat: null, why: "The AI did not answer." } });
    expect(inside().getByText("Not assessed: The AI did not answer.")).toBeInTheDocument();
    expect(inside().getByText("This does not mean it is safe. Look at the pictures yourself.")).toBeInTheDocument();
    fourth.unmount();
    await read({ report: null });
    expect(inside().getByText("There is no report.")).toBeInTheDocument();
  });

  it("shows an error instead of loading forever when the incident cannot be read", async () => {
    await showScene({
      path,
      open: false,
      access: "incidents",
      ask: () => Promise.reject(new Error("Could not read incident.")),
    });
    expect(await inside().findByRole("alert")).toHaveTextContent("Could not read incident.");
    fireEvent.click(inside().getByRole("button", { name: "Close" }));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
  });
});

describe("the map", () => {
  it("says every step and who is in it, and what the check changed", async () => {
    await read({ report: drawn });
    expect(steps()).toHaveLength(5);
    expect(steps()[1]).toHaveTextContent("Not on camera");
    expect(steps()[3]).toHaveTextContent("Runs about, Lawn");
    expect(within(inside().getByRole("list", { name: "Who" })).getByText("Person in a coat")).toBeInTheDocument();
    expect(document.querySelector(".route-portrait img")).toHaveAttribute("src", "/files/1000-ab/close-1.jpg");
    expect(inside().getByText("Worked out, not on camera")).toBeInTheDocument();
    expect(inside().getByText("Written by Writer. Checked by Second: Added the dog. The AI can be wrong.")).toBeInTheDocument();
  });

  it("says when the check found nothing, and draws a single step", async () => {
    const diagram = { ...drawn.diagram!, steps: drawn.diagram!.steps.slice(0, 1) };
    await read({ report: { ...drawn, corrected: "", diagram } });
    expect(inside().getByText(/Checked by Second: nothing to correct\./)).toBeInTheDocument();
    expect(inside().queryByRole("button", { name: "Walk through it" })).not.toBeInTheDocument();
    expect(inside().queryByText("Worked out, not on camera")).not.toBeInTheDocument();
  });

  it("takes a step to its moment, and a stop on the map to its picture", async () => {
    await read({ report: drawn });
    fireEvent.click(document.querySelector('.route-stop[data-step="4"]')!);
    expect(now()).toHaveTextContent("Opens the garage");
    expect(document.querySelector(".route-shown")).toHaveTextContent(`Opens the garage${exactClock(started + 120)}, Garage, Person in a coat`);
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
    fireEvent.click(document.querySelector('.route-stop[data-step="3"]')!);
    expect(within(document.querySelector<HTMLElement>(".route-shown")!).getByText("Not on camera")).toBeInTheDocument();
    fireEvent.click(within(steps()[0]).getByRole("button", { name: /Waits outside/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`front_gate ${exactClock(started)}`);
  });

  it("walks through it until the end, and begins again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await read({ report: drawn });
    press("Walk through it");
    expect(now()).toHaveTextContent("Waits outside");
    expect(document.querySelectorAll(".route-stop.is-later")).toHaveLength(4);
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
    expect(now()).toHaveTextContent("Gate opens");
    expect(screen.getByTestId("said")).toHaveTextContent("Step 2. Gate opens");
    for (let step = 2; step < 5; step += 1) await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
    expect(inside().getByText("Step 5 of 5")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
    press("Go on");
    expect(now()).toHaveTextContent("Waits outside");
    press("Stop");
    expect(document.querySelector(".is-later")).toBeNull();
    expect(document.querySelector(".route-shown")).toBeNull();
  });

  it("can be paused and stepped by hand", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await read({ report: drawn });
    press("Walk through it");
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(screen.getByRole("button", { name: "Pause" })).toHaveFocus();
    press("Pause");
    await act(() => vi.advanceTimersByTimeAsync(2 * STEP_MS));
    expect(now()).toHaveTextContent("Waits outside");
    press("Step before");
    expect(inside().getByText("Step 1 of 5")).toBeInTheDocument();
    press("Step after");
    press("Step after");
    press("Step before");
    expect(now()).toHaveTextContent("Gate opens");
    press("Go on");
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
    expect(inside().getByText("Step 3 of 5")).toBeInTheDocument();
    press("Stop");
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(screen.getByRole("button", { name: "Walk through it" })).toHaveFocus();
  });
});

describe("the larger picture", () => {
  const words = () => document.querySelector(".larger-bar p");
  const shown = () => document.querySelector<HTMLElement>("[data-current]")!;
  const area = () => document.querySelector(".larger-area")!;
  const touch = (kind: "Down" | "Move" | "Up", pointerId: number, clientX: number, clientY = 100) => fireEvent[`pointer${kind}`](area(), { pointerId, clientX, clientY, button: 0 });
  const open = async () => {
    await read({ report: drawn });
    const cite = within(steps()[2]).getByRole("button", { name: /^Picture 2,/ });
    cite.focus();
    fireEvent.click(cite);
    return cite;
  };

  it("says what it is, goes on with the keyboard, and takes the place along", async () => {
    const cite = await open();
    expect(screen.getByRole("dialog", { name: "Picture" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    expect(words()).toHaveTextContent(`${exactClock(started + 60)} Front gate Picture 2 of 3`);
    expect(words()).toHaveTextContent("Walks in");
    key("ArrowRight");
    expect(words()).toHaveTextContent("Driveway Picture 3 of 3");
    expect(where()).toHaveTextContent("driveway");
    expect(screen.getByRole("button", { name: "Next picture" })).toHaveAttribute("aria-disabled", "true");
    key("ArrowRight");
    press("Previous picture");
    key("ArrowLeft");
    expect(words()).toHaveTextContent("Picture 1 of 3");
    key("Escape");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(cite).toHaveFocus();
    expect(story()).toBeInTheDocument();
  });

  it("leads to the same picture in the incident", async () => {
    await read();
    fireEvent.click(within(inside().getByRole("complementary", { name: "Pictures it used" })).getByRole("button", { name: /Driveway/ }));
    press("See it in the incident");
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
  });

  it("pauses a report walk-through while inspecting a larger picture", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await read({ report: drawn });
    press("Walk through it");
    expect(now()).toHaveTextContent("Waits outside");
    fireEvent.click(within(steps()[0]).getByRole("button", { name: /^Picture 1,/ }));
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS * 3));
    expect(now()).toHaveTextContent("Waits outside");
    press("See it in the incident");
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/1000-ab"));
    expect(where()).toHaveTextContent(`front_gate ${exactClock(started)}`);
  });

  it("zooms with a button, the keyboard and the wheel", async () => {
    await open();
    press("Zoom in on the picture");
    expect(shown().style.transform).toContain("scale(2.5)");
    key("ArrowRight");
    expect(words()).toHaveTextContent("Picture 2 of 3");
    press("Show the whole picture");
    expect(shown().style.transform).toContain("scale(1)");
    key("+");
    expect(shown().style.transform).toContain("scale(1.5)");
    key("0");
    expect(shown().style.transform).toContain("scale(1)");
    fireEvent.wheel(area(), { deltaY: -100 });
    expect(shown().style.transform).toContain("scale(1.2)");
    fireEvent.wheel(area(), { deltaX: 80, deltaY: 0 });
    expect(shown().style.transform).toContain("scale(1.2)");
    key("-");
    key("x");
    press("Close");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("resets zoom when navigating away and back to a picture", async () => {
    await open();
    press("Zoom in on the picture");
    expect(shown().style.transform).toContain("scale(2.5)");
    press("Next picture");
    expect(shown().style.transform).toContain("scale(1)");
    press("Previous picture");
    expect(shown().style.transform).toContain("scale(1)");
  });

  it("turns with a swipe, and zooms with a double tap or two fingers", async () => {
    await open();
    touch("Down", 1, 300);
    touch("Move", 1, 200);
    expect(shown().style.transform).toContain("translate(-100px");
    touch("Up", 1, 200);
    expect(words()).toHaveTextContent("Picture 3 of 3");
    touch("Down", 1, 200);
    touch("Move", 1, 205);
    touch("Up", 1, 205);
    touch("Down", 1, 200);
    touch("Up", 1, 200);
    expect(shown().style.transform).toContain("scale(2.5)");
    touch("Down", 1, 200);
    touch("Move", 1, 90);
    touch("Up", 1, 90);
    expect(words()).toHaveTextContent("Picture 3 of 3");
    press("Show the whole picture");
    touch("Down", 1, 100);
    touch("Down", 2, 200);
    touch("Move", 2, 300);
    expect(shown().style.transform).toContain("scale(2)");
    touch("Up", 2, 300);
    touch("Up", 1, 100);
    expect(words()).toHaveTextContent("Picture 3 of 3");
  });
});
