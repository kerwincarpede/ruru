import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentCost, IncidentDetail } from "../../app/api";
import { resetBridge } from "../../app/bridge";
import { exactClock } from "../../app/times";
import { cat, drawn, gate, key, press, report, settle, showScene, started, where } from "../../test/detailsScene";
import { mockCommands, type CommandCall } from "../../test/mockCommands";
import { LIVE_MS } from "../useLive";

const cost: IncidentCost = { recorded: true, cost: 0.0312, tokens: 21_000, atLeast: false, questions: 2 };
let calls: CommandCall[];
let paid: () => IncidentCost;
let remove: () => null | Promise<null>;
let clip: () => Response;
let asked: string[];

const layout = (name: string) => {
  const sizes: Record<string, [number, number]> = { desk: [1440, 900], phone: [390, 844], top: [859, 850], side: [954, 700], low: [844, 340] };
  [window.innerWidth, window.innerHeight] = sizes[name];
  window.dispatchEvent(new Event("resize"));
};
let stopLayout: () => void;

beforeEach(async () => {
  const { startLayout } = await import("../layout");
  layout("desk");
  stopLayout = startLayout();
  paid = () => cost;
  remove = () => null;
  asked = [];
  clip = () => new Response("", { status: 206 });
  calls = mockCommands({ incident_cost: () => paid(), delete_security_report: () => remove() });
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return clip();
  });
});
afterEach(() => {
  stopLayout();
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const panel = () => document.querySelector<HTMLElement>(".details")!;
const inside = () => within(panel());
const shows = (more: Partial<IncidentDetail>, props = {}) => showScene({ read: () => [{ ...gate, ...more }, cat], ...props });

describe("the panel", () => {
  it("opens and closes with its key, and is out of reach while closed", async () => {
    await showScene({ open: false });
    expect(panel()).toHaveAttribute("inert");
    expect(panel()).toBeEmptyDOMElement();
    key("d");
    expect(panel()).not.toHaveAttribute("inert");
    expect(inside().getByRole("heading", { name: "Details" })).toBeInTheDocument();
    key("Escape");
    expect(panel()).toHaveAttribute("inert");
    key("d");
    fireEvent.click(inside().getByRole("button", { name: "Close details" }));
    expect(panel()).toHaveAttribute("inert");
    await settle(400);
    expect(panel()).toBeEmptyDOMElement();
  });

  it("takes the focus on a phone, and gives it back", async () => {
    layout("phone");
    await showScene({ open: false });
    screen.getByRole("button", { name: "On the stage" }).focus();
    key("d");
    expect(panel()).toHaveFocus();
    key("Escape");
    expect(panel()).toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "On the stage" })).toHaveFocus();
  });

  it("has the menu beside its title where the page has no room for it", async () => {
    await showScene();
    expect(inside().queryByRole("button", { name: "More" })).not.toBeInTheDocument();
    act(() => layout("phone"));
    fireEvent.click(inside().getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Export" })).toBeInTheDocument();
  });

  it("can be pulled up, lowered and closed by its head", async () => {
    layout("top");
    await showScene();
    const pull = (from: number, to: number) => {
      fireEvent.pointerDown(document.querySelector(".details-head")!, { button: 0, pointerId: 1, clientY: from });
      fireEvent.pointerMove(window, { pointerId: 1, clientY: (from + to) / 2 });
      fireEvent.pointerMove(window, { pointerId: 1, clientY: to });
      expect(panel()).toHaveClass("is-held");
      fireEvent.pointerUp(window, { pointerId: 1, clientY: to });
      expect(panel()).not.toHaveClass("is-held");
    };
    pull(500, 300);
    expect(panel()).toHaveClass("is-tall");
    pull(100, 400);
    expect(panel()).not.toHaveClass("is-tall");
    expect(panel()).toHaveClass("is-open");
    pull(500, 800);
    expect(panel()).not.toHaveClass("is-open");
  });

  it("keeps following the finger when a sheet drag reverses from up to down", async () => {
    layout("top");
    await showScene();
    const head = document.querySelector(".details-head")!;
    fireEvent.pointerDown(head, { button: 0, pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 480 });
    expect(panel().style.getPropertyValue("--details-moved")).toBe("-20px");
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 650 });
    expect(panel().style.getPropertyValue("--details-moved")).toBe("150px");
    fireEvent.pointerUp(window, { pointerId: 1, clientY: 650 });
    expect(panel()).not.toHaveClass("is-open");
  });

  it("is always there on the page itself and for an alert link, with only what a link may do", async () => {
    const first = await showScene({ inline: true });
    expect(panel()).toHaveClass("is-inline");
    expect(inside().queryByRole("heading", { name: "Details" })).not.toBeInTheDocument();
    expect(inside().getByRole("button", { name: "More" })).toBeInTheDocument();
    first.unmount();
    await showScene({ access: "incident" });
    expect(inside().queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
    press("More");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Export"]);
    expect(inside().getByRole("group", { name: "Your answer" })).toBeInTheDocument();
    key("d");
    expect(panel()).not.toHaveAttribute("inert");
  });

  it("stands in two columns for an alert link with the height for it", async () => {
    const first = await showScene({ access: "incident" });
    expect(document.querySelectorAll(".details-column")).toHaveLength(0);
    first.unmount();
    await showScene({ access: "incident", spread: true });
    expect(document.querySelectorAll(".details-column")).toHaveLength(2);
  });

  it("says when the incident is no longer there", async () => {
    await showScene({ ask: async () => Promise.reject(new Error("That incident is no longer here.")) });
    expect(inside().getByRole("alert")).toHaveTextContent("That incident is no longer here.");
    expect(inside().getByText("Someone climbed over.")).toBeInTheDocument();
  });
});

describe("what started it", () => {
  const by = (names: string[] | null) => ({ startedBy: { kind: "alarm" as const, camera: null, mode: "away" as const, sensors: names && names.map((name, index) => ({ name, at: started + index })) } });

  it("names the sensors, folded when there are many", async () => {
    await shows(by(["Gate beam", "Back door", "Shed", "Garage", "Kitchen motion"]));
    const causes = within(inside().getByRole("region", { name: "What started it" }));
    expect(causes.getByText("Gate beam")).toBeInTheDocument();
    expect(causes.getByText(`Set off the alarm at ${exactClock(started)}`)).toBeInTheDocument();
    expect(causes.getByText("Armed away")).toBeInTheDocument();
    expect(causes.queryByText("Garage")).not.toBeInTheDocument();
    fireEvent.click(causes.getByRole("button", { name: "Show all 5 sensors" }));
    expect(causes.getByText("Kitchen motion")).toBeInTheDocument();
  });

  it("says that a sensor is not known, and nothing about one that is not shared", async () => {
    const first = await shows(by([]));
    expect(inside().getByText("Sensor not known")).toBeInTheDocument();
    first.unmount();
    await shows(by(null));
    expect(inside().getByText("Alarm")).toBeInTheDocument();
    expect(inside().queryByText(/sensor/i)).not.toBeInTheDocument();
  });
});

describe("what the AI thinks", () => {
  it("gives the report’s words, and opens it", async () => {
    await showScene();
    expect(inside().getByText("Someone climbed over the gate.")).toBeInTheDocument();
    expect(inside().getByText("Fairly sure")).toBeInTheDocument();
    expect(inside().getByText("Whether they left.")).toBeInTheDocument();
    fireEvent.click(inside().getByRole("button", { name: "Read the report" }));
    expect(window.location.pathname).toBe("/incidents/1000-ab/report");
  });

  it("folds only between sentences", async () => {
    const long = "They stand at the gate for a long time and look around. ".repeat(4).trim();
    await shows({ report: { ...report, summary: [{ text: long, cites: [] }, { text: "Then they force it open.", cites: [] }] } });
    expect(inside().getByText(long)).toBeInTheDocument();
    expect(inside().queryByText("Then they force it open.")).toBeInTheDocument();
  });

  it("keeps the rest one press away", async () => {
    const long = "They stand at the gate for a long time and look around. ".repeat(6).trim();
    await shows({ report: { ...report, summary: [{ text: long, cites: [] }, { text: "Then they force it open.", cites: [] }] } });
    expect(inside().queryByText("Then they force it open.")).not.toBeInTheDocument();
    press("Read all");
    expect(inside().getByText("Then they force it open.")).toBeInTheDocument();
  });

  it("sends the picture to a step, and marks the one shown", async () => {
    await shows({ report: drawn });
    const steps = within(inside().getByRole("list", { name: "Step by step" }));
    expect(steps.getAllByRole("listitem")).toHaveLength(3);
    press("Show all 5 steps");
    const last = steps.getByRole("button", { name: /Opens the garage/ });
    expect(steps.getByRole("button", { name: /Runs about/ })).toHaveFocus();
    expect(steps.getByRole("button", { name: /Runs about/ })).toHaveTextContent("Not on camera");
    fireEvent.click(last);
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
    expect(last).toHaveAttribute("aria-current", "step");
  });

  it("never calls one safe that was not assessed", async () => {
    await shows({ threat: null, report: { ...report, threat: null, why: "The AI did not answer." } });
    const thoughts = within(inside().getByRole("region", { name: "What the AI thinks" }));
    expect(thoughts.getByText("Not assessed: The AI did not answer.")).toBeInTheDocument();
    expect(thoughts.getByText("This does not mean it is safe. Look at the pictures yourself.")).toBeInTheDocument();
    expect(thoughts.queryByText(/No threat/)).not.toBeInTheDocument();
    expect(thoughts.queryByRole("button", { name: "Read the report" })).not.toBeInTheDocument();
  });

  it("shows every look when asked, with the model for an admin only", async () => {
    const look = (at: number, seen: string) => ({ at, threat: "medium" as const, confidence: null, title: "", seen, why: "", model: "Eyes", pictures: [] });
    const assessments = [look(started + 5, "First."), look(started + 9, "Second.")];
    const first = await shows({ assessments });
    press("Show all 2 looks");
    expect(within(inside().getByRole("list", { name: "Every look" })).getAllByText("Eyes")).toHaveLength(2);
    first.unmount();
    await shows({ assessments }, { access: "incidents" });
    press("Show all 2 looks");
    expect(inside().getByText("First.")).toBeInTheDocument();
    expect(inside().queryByText("Eyes")).not.toBeInTheDocument();
  });

  it("follows an incident from its first event to its report, and says what is new", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const at = Date.now() / 1000;
    let now: IncidentDetail = { ...gate, started: at - 40, ended: null, threat: null, summary: "", report: null, pictures: [], events: [{ at: at - 40, until: null, camera: "front_gate", what: "Person" }], doing: { what: "looking", since: at - 10, pictures: 2 } };
    const next = async (more: Partial<IncidentDetail>) => {
      now = { ...now, ...more };
      await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 50));
    };
    await showScene({ read: () => [now, cat] });
    expect(inside().getByText("The AI has not answered yet")).toBeInTheDocument();
    expect(inside().getByText(/The AI is looking at 2 pictures…/)).toBeInTheDocument();
    await next({ doing: null, threat: "high", assessments: [{ at, threat: "high", confidence: "low", title: "", seen: "They climb over", why: "It looks like a break-in.", model: "", pictures: [] }] });
    expect(inside().getByText("They climb over. It looks like a break-in.")).toBeInTheDocument();
    expect(inside().getByText(/^As the AI saw it at/)).toBeInTheDocument();
    expect(screen.getByTestId("said")).toHaveTextContent("High threat. Person climbed the gate");
    await next({ ended: at, doing: { what: "writing", since: at, pictures: 2 }, report: { ...report, finished: false, threat: null } });
    expect(inside().getByText("Not finished yet")).toBeInTheDocument();
    expect(inside().getByRole("button", { name: "Watch it being written" })).toBeInTheDocument();
    await next({ doing: { what: "checking", since: at, pictures: 2 } });
    expect(inside().getByRole("button", { name: "Read it while it is checked" })).toBeInTheDocument();
    await next({ doing: null });
    expect(inside().getByText("It is over. The report comes next.")).toBeInTheDocument();
    expect(inside().getByRole("button", { name: "Read what is written" })).toBeInTheDocument();
    await next({ report });
    expect(inside().getByRole("button", { name: "Read the report" })).toBeInTheDocument();
    expect(screen.getByTestId("said")).toHaveTextContent("The report is finished.");
  });
});

describe("what the cameras recorded", () => {
  const recorded = () => within(document.querySelector<HTMLElement>(".is-recorded")!);

  it("is in order, and sends the picture to the moment of an event", async () => {
    await showScene();
    expect(recorded().getAllByRole("listitem").map((row) => row.textContent)).toEqual([expect.stringContaining("Request: Gate beam"), expect.stringContaining("Front gate, 1 min 5 s"), expect.stringContaining("Driveway, 30 s")]);
    const last = recorded().getByRole("button", { name: /Alert: Person Driveway/ });
    fireEvent.click(last);
    expect(where()).toHaveTextContent(`driveway ${exactClock(started + 120)}`);
    expect(last).toHaveAttribute("aria-current", "true");
  });

  it("plays a clip on the stage, and closes it", async () => {
    await showScene();
    fireEvent.click(recorded().getByRole("button", { name: /Play the clip from Driveway/ }));
    await settle();
    expect(asked).toEqual([`/files/1000-ab/clip-${started + 100}-${started + 130}-driveway.mp4`]);
    expect(where()).toHaveTextContent("clip 1");
    fireEvent.click(recorded().getByRole("button", { name: /Close the clip from Driveway/ }));
    expect(where()).not.toHaveTextContent("clip");
  });

  it("plays all the clips from the first by time on a phone on its side, and stops", async () => {
    layout("low");
    await showScene();
    fireEvent.click(recorded().getByRole("button", { name: /^Play all 2\sclips$/ }));
    expect(where()).toHaveTextContent("wall from Alert: Person, front_gate");
    fireEvent.click(recorded().getByRole("button", { name: "Stop" }));
    expect(where()).not.toHaveTextContent("wall");
    expect(recorded().getByRole("button", { name: /^Play all 2\sclips$/ })).toBeInTheDocument();
  });

  it("leaves playing all to the clips beside the picture where they fit", async () => {
    await showScene();
    expect(recorded().getByRole("button", { name: /Play the clip from Driveway/ })).toBeInTheDocument();
    expect(recorded().queryByRole("button", { name: /Play all/ })).not.toBeInTheDocument();
  });

  it("makes room for the picture on a phone", async () => {
    layout("phone");
    await showScene();
    fireEvent.click(recorded().getByRole("button", { name: /Play the clip from Driveway/ }));
    await settle();
    expect(where()).toHaveTextContent("clip 1");
    expect(panel()).toHaveAttribute("inert");
  });

  it("lets one that is not saved yet be tried again, and says when one is gone", async () => {
    clip = () => new Response("Frigate has not saved this recording yet. Try again in a moment.", { status: 409 });
    await showScene();
    fireEvent.click(recorded().getByRole("button", { name: /Driveway/, pressed: false }));
    await settle();
    expect(recorded().getByText(/has not saved this recording yet/)).toBeInTheDocument();
    expect(where()).not.toHaveTextContent("clip");
    clip = () => new Response("Frigate no longer has this recording.", { status: 410 });
    fireEvent.click(recorded().getByText("Try again"));
    await settle();
    expect(recorded().getByText("No longer kept")).toBeInTheDocument();
    expect(recorded().queryByRole("button", { name: /clip from Driveway/ })).not.toBeInTheDocument();
  });
});

describe("the end of the panel", () => {
  const price = () => screen.queryByRole("heading", { name: "AI cost" });

  it("tells an admin what the AI cost, or nothing when Ruru cannot", async () => {
    const first = await showScene();
    expect(await inside().findByText("$0.03")).toBeInTheDocument();
    expect(calls.filter(({ cmd }) => cmd === "incident_cost")).toEqual([{ cmd: "incident_cost", payload: { id: "1000-ab" } }]);
    first.unmount();
    paid = () => {
      throw new Error("That incident is no longer here.");
    };
    await showScene();
    await settle(400);
    expect(price()).not.toBeInTheDocument();
  });

  it("says so when nothing was recorded", async () => {
    paid = () => ({ ...cost, recorded: false, tokens: 0 });
    await showScene();
    expect(await inside().findByText("Not recorded")).toBeInTheDocument();
  });

  it("asks for no cost, and names no model, for someone who only gets the incidents", async () => {
    await shows({ report: drawn }, { access: "incidents" });
    await settle(400);
    expect(price()).not.toBeInTheDocument();
    expect(calls).toEqual([]);
    expect(inside().queryByText(/Written by/)).not.toBeInTheDocument();
    press("More");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Export"]);
  });

  it("says who answered, and who wrote the report", async () => {
    await shows({ report: drawn, responses: [{ response: "dismissed", at: started + 400, by: "Sam" }, { response: "confirmed", at: started + 500, by: null }] });
    expect(within(inside().getByRole("list", { name: "Answers" })).getAllByRole("listitem").map((row) => row.textContent)).toEqual([expect.stringMatching(/^Answered: real concern, \d\d:\d\d$/), expect.stringMatching(/^Sam answered: all fine, \d\d:\d\d$/)]);
    expect(inside().getByText("Written by Writer, checked by Second")).toBeInTheDocument();
  });

  it("asks before a high threat is marked as fine, lets it be undone, and offers the next to check", async () => {
    await showScene();
    const fine = () => inside().getByRole("button", { name: "All fine" });
    fireEvent.click(fine());
    press("Cancel");
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(fine());
    press("Yes, all fine");
    expect(fine()).toHaveAttribute("aria-pressed", "true");
    expect(inside().getByRole("button", { name: "Next to check: Cat on the wall" })).toBeInTheDocument();
    press("Undo");
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    await settle(500);
    fireEvent.click(fine());
    press("Yes, all fine");
    press("Next to check: Cat on the wall");
    await waitFor(() => expect(screen.getByTestId("title")).toHaveTextContent("Cat on the wall"));
  });

  it("downloads the report", async () => {
    let link = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      link = this.getAttribute("href") ?? "";
    });
    await showScene();
    press("More");
    fireEvent.click(screen.getByRole("menuitem", { name: "Export" }));
    expect(link).toBe("/files/1000-ab/report.html");
  });

  const ask = () => {
    press("More");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    return within(screen.getByRole("dialog", { name: "Delete this incident?" }));
  };

  it("deletes only after asking, and goes on to the next one", async () => {
    await showScene();
    fireEvent.click(ask().getByRole("button", { name: "Cancel" }));
    expect(calls.map(({ cmd }) => cmd)).not.toContain("delete_security_report");
    fireEvent.click(ask().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByTestId("title")).toHaveTextContent("Cat on the wall"));
    expect(calls).toContainEqual({ cmd: "delete_security_report", payload: { id: "1000-ab" } });
    expect(document.querySelector(".message")).toHaveTextContent("Deleted");
  });

  it("says why it could not delete, and keeps it", async () => {
    remove = () => {
      throw new Error("The disk is full.");
    };
    await showScene();
    const question = ask();
    fireEvent.click(question.getByRole("button", { name: "Delete" }));
    expect(await question.findByRole("alert")).toHaveTextContent("The disk is full.");
    expect(screen.getByTestId("title")).toHaveTextContent("Person climbed the gate");
  });

  it("locks the delete dialog while deleting so Escape and Cancel cannot dismiss a failure", async () => {
    let fail: (error: Error) => void = () => {};
    remove = () => new Promise((_, reject) => (fail = reject));
    await showScene();
    const question = ask();
    fireEvent.click(question.getByRole("button", { name: "Delete" }));
    expect(question.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(question.getByRole("button", { name: "Delete" })).toBeDisabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Delete this incident?" })).toBeInTheDocument();
    await act(async () => fail(new Error("Could not delete.")));
    expect(await question.findByRole("alert")).toHaveTextContent("Could not delete.");
  });

  it("goes home after the last one, but leaves a page opened meanwhile alone", async () => {
    const first = await showScene({ read: () => [gate] });
    fireEvent.click(ask().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    first.unmount();
    let finish = () => {};
    remove = () => new Promise((done) => (finish = () => done(null)));
    await showScene();
    fireEvent.click(ask().getByRole("button", { name: "Delete" }));
    const { openPath } = await import("../history");
    act(() => openPath("/settings"));
    await act(async () => finish());
    expect(window.location.pathname).toBe("/settings");
  });

  it("cannot delete one that goes on", async () => {
    await shows({ ended: null, report: null });
    press("More");
    expect(screen.queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
  });
});

