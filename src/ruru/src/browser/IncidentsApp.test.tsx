import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail } from "../app/api";
import { resetBridge } from "../app/bridge";
import BrowserApp from "./BrowserApp";
import { LIVE_MS } from "./useLive";

const started = Math.floor(Date.now() / 1000) - 600;
const detail: IncidentDetail = { id: "1000-ab", title: "Person at the gate", started, ended: started + 300, recent: false, cameras: ["gate"], threat: "low", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], pictures: [], events: [], assessments: [], responses: [], report: null, footage: null, video: null, edit: null };

class Failure {
  constructor(readonly status: number, readonly text: string) {}
}
let answers: Record<string, (body: never) => unknown>;
let calls: { path: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  answers = {
    session: () => ({ name: "Sam", access: "incidents" }),
    "sign-out": () => null,
    "command/security_incidents": () => [detail],
    "command/security_incident": () => detail,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    const body = JSON.parse(init.body as string) as never;
    calls.push({ path, body });
    const result = answers[path] ? await answers[path](body) : new Failure(403, "You don’t have access to this.");
    return result instanceof Failure ? new Response(result.text, { status: result.status }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const at = (address: string) => window.history.replaceState(null, "", address);
const asked = () => new Set(calls.map(({ path }) => path));

describe.each(["incidents", "incident"])("access to %s", (access) => {
  it("never asks what the AI cost", async () => {
    answers.session = () => ({ name: "Sam", access });
    at("/incidents/1000-ab");
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "Person at the gate" });
    fireEvent.keyDown(document.body, { key: "d" });
    expect(await screen.findByText("What the AI thinks")).toBeInTheDocument();
    expect(screen.queryByText(/AI cost/)).not.toBeInTheDocument();
    expect(asked()).not.toContain("command/incident_cost");
  });
});

const signsOut = () => {
  answers["sign-out"] = () => {
    answers.session = () => new Failure(401, "");
    return null;
  };
};

describe("someone with incidents only", () => {
  it("gets the incidents wherever they go, and nothing else", async () => {
    at("/settings/people");
    render(<BrowserApp />);
    expect(await screen.findByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
    expect(window.location.pathname).toMatch(/^\/incidents/);
    const links = within(screen.getByRole("navigation", { name: "Ruru" })).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/incidents/1000-ab", "/activity/1000-ab"]);
    expect(await screen.findByRole("button", { name: "Real concern" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Export" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
    await waitFor(() => expect(asked()).toEqual(new Set(["session", "command/security_incidents", "command/security_incident"])));
  });

  it("can sign out", async () => {
    at("/incidents");
    render(<BrowserApp />);
    const signOut = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Signed in as Sam" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    };
    answers["sign-out"] = () => new Failure(502, "");
    await signOut();
    expect(await screen.findAllByText(/^Ruru can’t be reached/)).not.toHaveLength(0);
    signsOut();
    await signOut();
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(screen.queryByText(/expired/)).not.toBeInTheDocument();
  });

  it("saves an answer still to be undone before signing out, and leaves none behind", async () => {
    answers["command/respond_to_incident"] = () => null;
    signsOut();
    at("/incidents");
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: /All fine/ }));
    fireEvent.click(screen.getByRole("button", { name: "Signed in as Sam" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    const paths = calls.map(({ path }) => path);
    expect(paths).toContain("command/respond_to_incident");
    expect(paths.indexOf("command/respond_to_incident")).toBeLessThan(paths.indexOf("sign-out"));
    expect(window.localStorage.getItem("ruru.answers")).toBeNull();
  });
});

describe("an alert link", () => {
  beforeEach(() => {
    answers.session = () => ({ name: "Sam", access: "incident" });
    at("/incidents/1000-ab#abc");
  });

  it("opens its incident alone, and leaves no code in the address", async () => {
    render(<BrowserApp />);
    expect(await screen.findByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
    expect(calls[0]).toEqual({ path: "session", body: { incident: "1000-ab", code: "abc" } });
    expect(window.location.hash).toBe("");
    expect(screen.queryByRole("link", { name: /Incidents|Home|Settings|Ruru/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Export|Activity|Delete)$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Export"]);
    answers["command/respond_to_incident"] = () => ({ ...detail, response: "confirmed", responses: [{ response: "confirmed", at: started + 400, by: "Sam" }] });
    const concern = () => screen.getAllByRole("button", { name: "Real concern" })[0];
    fireEvent.pointerDown(concern());
    fireEvent.click(concern());
    expect(concern()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(asked()).not.toContain("command/security_incidents");
  });

  it("shows the answer someone else gave after its own", async () => {
    vi.useFakeTimers();
    let response: string | null = null;
    answers["command/security_incident"] = () => ({ ...detail, ended: null, response });
    answers["command/respond_to_incident"] = () => {
      response = "dismissed";
      return null;
    };
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const pressed = () => ["All fine", "Real concern"].map((name) => screen.getAllByRole("button", { name })[0].getAttribute("aria-pressed"));
    fireEvent.click(screen.getAllByRole("button", { name: "All fine" })[0]);
    await act(() => vi.advanceTimersByTimeAsync(10_000 + LIVE_MS * 2));
    expect(pressed()).toEqual(["true", "false"]);
    response = "confirmed";
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS * 2));
    expect(pressed()).toEqual(["false", "true"]);
  });

  it("says when it has expired, and opens with a newer one", async () => {
    answers.session = () => new Failure(410, "This link has expired.");
    render(<BrowserApp />);
    expect(await screen.findByRole("heading", { level: 1, name: "This link has expired" })).toBeInTheDocument();
    expect(screen.getByLabelText("Remote access password")).toBeInTheDocument();
    expect(window.location.hash).toBe("");
    answers.session = () => ({ name: "Sam", access: "incident" });
    at("/incidents/1000-ab#def");
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    expect(await screen.findByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "session", body: { incident: "1000-ab", code: "def" } });
  });

  it("says so too when it ends while the incident is open", async () => {
    vi.useFakeTimers();
    answers["command/security_incident"] = () => ({ ...detail, ended: null });
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answers["command/security_incident"] = () => new Failure(401, "Sign in first.");
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS));
    expect(screen.getByRole("heading", { level: 1, name: "This link has expired" })).toBeInTheDocument();
  });

  it("keeps the code until Ruru can be reached", async () => {
    answers.session = () => new Failure(502, "");
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    expect(window.location.hash).toBe("#abc");
    answers.session = () => ({ name: "Sam", access: "incident" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(calls.filter(({ path }) => path === "session").at(-1)?.body).toEqual({ incident: "1000-ab", code: "abc" });
  });

  it("ignores the grid shortcut so pressing g does not kick the visitor out", async () => {
    answers.session = (body: { incident: string | null }) => (body.incident === "1000-ab" ? { name: "Sam", access: "incident" } : new Failure(401, "Sign in first."));
    render(<BrowserApp />);
    expect(await screen.findByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "g" });
    expect(window.location.pathname).toBe("/incidents/1000-ab");
    expect(screen.getByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "This link has expired" })).not.toBeInTheDocument();
  });
});
