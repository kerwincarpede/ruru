import { act, fireEvent, render, screen } from "@testing-library/react";
import type { IncidentDetail, IncidentReport } from "../app/api";
import { incidentAddress } from "../browser/address";
import { openPath } from "../browser/history";
import { incidentDetail } from "./incidents";
import Scene, { type SceneProps } from "./Scene";

export const started = 1_700_000_000;
export const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

export const report: IncidentReport = {
  finished: true,
  threat: "high",
  confidence: "medium",
  summary: [{ text: "Someone climbed over the gate.", cites: [{ picture: tokens[0] }, { event: 1 }] }],
  observations: [{ text: "A person pulls at the gate.", cites: [{ picture: tokens[2] }, { picture: "gone" }] }],
  conclusions: [{ text: "It looks like a break-in.", cites: [{ picture: tokens[1] }] }],
  uncertainties: ["Whether they left."],
  diagram: null,
  reviewer: "",
  corrected: "",
  why: "",
  model: "Writer",
};

export const drawn: IncidentReport = {
  ...report,
  reviewer: "Second",
  corrected: "Added the dog.",
  diagram: {
    places: [
      { name: "Street", kind: "outside", column: 2, row: 1 },
      { name: "Front gate", kind: "gate", column: 2, row: 2 },
      { name: "Lawn", kind: "open", column: 1, row: 3 },
      { name: "Garage", kind: "building", column: 3, row: 3 },
    ],
    actors: [
      { name: "Person in a coat", picture: "close-1" },
      { name: "Dog", picture: null },
    ],
    steps: [
      { at: started, actor: 0, place: 0, text: "Waits outside", seen: true, cites: [{ picture: tokens[0] }] },
      { at: started + 20, actor: null, place: 1, text: "Gate opens", seen: false, cites: [{ event: 2 }] },
      { at: started + 60, actor: 0, place: 1, text: "Walks in", seen: true, cites: [{ picture: tokens[1] }] },
      { at: started + 90, actor: 1, place: 2, text: "Runs about", seen: false, cites: [] },
      { at: started + 120, actor: 0, place: 3, text: "Opens the garage", seen: true, cites: [{ picture: tokens[2] }] },
    ],
  },
};

export const gate = incidentDetail({
  id: "1000-ab",
  title: "Person climbed the gate",
  started,
  ended: started + 300,
  cameras: ["front_gate", "driveway"],
  threat: "high",
  picture: tokens[1],
  summary: "Someone climbed over.",
  pictures: [
    { token: tokens[0], camera: "front_gate", at: started },
    { token: tokens[1], camera: "front_gate", at: started + 60 },
    { token: tokens[2], camera: "driveway", at: started + 120 },
  ],
  events: [
    { at: started, until: null, camera: "", what: "Request: Gate beam" },
    { at: started + 100, until: started + 130, camera: "driveway", what: "Alert: Person" },
    { at: started + 5, until: started + 70, camera: "front_gate", what: "Alert: Person" },
  ],
  report,
});

export const cat = incidentDetail({ id: "900-ab", title: "Cat on the wall", started: started - 900, ended: started - 800, threat: "medium", pictures: [{ token: "d".repeat(32), camera: "yard", at: started - 900 }] });

export async function showScene(props: Partial<SceneProps> & { open?: boolean; path?: string } = {}) {
  const { read = () => [gate, cat], access = "admin", inline, spread, open = true, path = incidentAddress(gate.id) } = props;
  const ask = props.ask ?? (async (id: string) => read().find((one) => one.id === id) as IncidentDetail);
  window.history.replaceState(null, "", path);
  openPath(path);
  const view = render(<Scene read={read} ask={ask} access={access} inline={inline} spread={spread} />);
  await settle();
  if (open && access !== "incident" && !inline) key("d");
  return view;
}

export const settle = (ms = 0) => act(() => (ms ? new Promise((done) => setTimeout(done, ms)) : Promise.resolve().then(() => new Promise((done) => setTimeout(done)))));
export const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
export const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
export const where = () => screen.getByTestId("where");
