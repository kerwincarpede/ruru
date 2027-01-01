import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { People, Person } from "../app/api";
import { mockCommands, type CommandHandlers } from "../test/mockCommands";
import PeoplePage, { PEOPLE_MS } from "./PeoplePage";

const now = Math.floor(Date.now() / 1000);
const owner: Person = { id: "owner", name: "Alex", access: "admin", owner: true, gotifyUrl: "https://gotify.local", gotifyTokenSaved: true, gotifyError: null, devices: [{ id: "a", name: "Safari on iPhone", current: false, lastUsed: now, until: now + 400 * 24 * 3600 }] };
const sam: Person = { id: "s", name: "Sam", access: "incidents", owner: false, gotifyUrl: "https://other.local", gotifyTokenSaved: true, gotifyError: "Gotify refused the application token.", devices: [] };
const everyone: People = { remote: true, alerts: true, people: [owner, sam] };

afterEach(() => vi.useRealTimers());

async function open(found = everyone, handlers: CommandHandlers = {}) {
  const calls = mockCommands({ people: () => found, ...handlers });
  render(<PeoplePage />);
  await screen.findByRole("heading", { name: "Alex" });
  return { calls };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dialog = () => within(screen.getByRole("dialog"));

describe("Settings, People", () => {
  it("shows each person's access, Gotify and devices", async () => {
    await open();
    expect(screen.getByRole("button", { name: "Alex" })).toHaveAccessibleDescription("Owner, admin, gets alerts, 1 device");
    expect(screen.getByRole("button", { name: "Sam" })).toHaveAccessibleDescription("Incidents only, gets alerts, no devices");
    expect(screen.getByRole("alert")).toHaveTextContent("The last message did not arrive. Gotify refused the application token.");
    expect(screen.queryByRole("region", { name: "Alex" })).not.toBeInTheDocument();
    press("Alex");
    const first = screen.getByRole("region", { name: "Alex" });
    expect(first).toHaveTextContent("Alerts go to https://gotify.local");
    expect(first).toHaveTextContent("Safari on iPhoneLast used just now.");
    expect(within(first).queryByRole("button", { name: "Remove Alex" })).not.toBeInTheDocument();
    press("Sam");
    expect(screen.getByRole("region", { name: "Sam" })).toHaveTextContent("No devices yet");
    expect(screen.queryByRole("region", { name: "Alex" })).not.toBeInTheDocument();
  });

  it("shows the only person at once, and signs a device out", async () => {
    let found: People = { ...everyone, people: [owner] };
    const { calls } = await open(found, { people: () => found, sign_out_device: () => (found = { ...found, people: [{ ...owner, devices: [] }] }) });
    press("Sign out Safari on iPhone");
    expect(await screen.findByText("No devices yet")).toBeInTheDocument();
    expect(calls).toContainEqual({ cmd: "sign_out_device", payload: { id: "a" } });
  });

  it("says why the people can’t be read, and nothing about alerts it does not know", async () => {
    const lost: Person = { ...owner, gotifyUrl: "", gotifyTokenSaved: false };
    await open({ ...everyone, problem: "/home/me/people.json is not valid: expected value at line 1 column 1", people: [lost] });
    expect(screen.getByRole("alert")).toHaveTextContent("/home/me/people.json is not valid: expected value at line 1 column 1. Alerts wait until this is put right.");
    expect(screen.queryByText("No Gotify server, so no alerts")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alex" })).toHaveAccessibleDescription("Owner, admin, 1 device");
  });

  it("ignores a late connection result for a previous Gotify token", async () => {
    let finish = () => {};
    await open(everyone, { test_person_gotify: () => new Promise((resolve) => (finish = () => resolve(null))) });
    press("Sam");
    press("Edit Sam");
    press("Test");
    type("Application token", "changed");
    await act(async () => finish());
    expect(screen.queryByText("Sent. Check their phone.")).not.toBeInTheDocument();
  });

  it("changes someone, and sends the saved token only to its own server", async () => {
    const { calls } = await open(everyone, {
      test_person_gotify: () => null,
      save_person: () => ({ ...everyone, people: [owner, { ...sam, name: "Samira", access: "admin" }] }),
    });
    press("Sam");
    press("Edit Sam");
    expect(screen.getByLabelText("Application token")).toHaveAttribute("placeholder", "Saved");
    press("Test");
    expect(await screen.findByText("Sent. Check their phone.")).toBeInTheDocument();
    expect(calls).toContainEqual({ cmd: "test_person_gotify", payload: { id: "s", gotify: { url: "https://other.local", token: null } } });
    type("Gotify URL", "https://new.local");
    expect(screen.getByRole("button", { name: "Test" })).toBeDisabled();
    expect(screen.getByText(/Enter the token again/)).toBeInTheDocument();
    type("Application token", "secret");
    type("Name", "Samira");
    expect(screen.getByRole("button", { name: "Incidents only" })).toHaveAttribute("aria-pressed", "true");
    press("Admin");
    press("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls).toContainEqual({ cmd: "save_person", payload: { input: { id: "s", name: "Samira", access: "admin", gotify: { url: "https://new.local", token: "secret" } } } });
  });

  it("saves only what was changed here over what was changed somewhere else", async () => {
    let now = everyone;
    const { calls } = await open(everyone, { people: () => now, save_person: () => now });
    press("Sam");
    press("Edit Sam");
    now = { ...everyone, people: [owner, { ...sam, access: "admin", gotifyUrl: "https://new.local" }] };
    type("Name", "Samira");
    press("Save");
    await waitFor(() => expect(calls).toContainEqual({ cmd: "save_person", payload: { input: { id: "s", name: "Samira", access: "admin", gotify: { url: "https://new.local", token: null } } } }));
  });

  it("says why a test or a save failed", async () => {
    await open(everyone, {
      test_person_gotify: () => {
        throw new Error("Could not reach Gotify.");
      },
      save_person: () => {
        throw new Error("Someone else has that name.");
      },
    });
    press("Alex");
    press("Edit Alex");
    expect(screen.queryByRole("group", { name: "Access" })).not.toBeInTheDocument();
    press("Test");
    expect(await dialog().findByText("Could not reach Gotify.")).toBeInTheDocument();
    press("Save");
    expect(await dialog().findByText("Someone else has that name.")).toBeInTheDocument();
    press("Cancel");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("removes someone once asked again", async () => {
    let found = everyone;
    const { calls } = await open(everyone, {
      people: () => found,
      remove_person: () => (found = { ...everyone, people: [owner] }),
    });
    press("Sam");
    press("Remove Sam");
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(calls.some(({ cmd }) => cmd === "remove_person")).toBe(false);
    press("Remove Sam");
    fireEvent.click(dialog().getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Sam" })).not.toBeInTheDocument());
    expect(calls).toContainEqual({ cmd: "remove_person", payload: { id: "s" } });
  });

  it("shows a device's code until it is used", async () => {
    vi.useFakeTimers();
    let found = everyone;
    mockCommands({ people: () => found, add_device: () => ({ link: "https://ruru.example.net/device#abc", until: Date.now() / 1000 + 600 }) });
    render(<PeoplePage />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    press("Sam");
    press("Add a device for Sam");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("img", { name: "QR code that signs a device in as Sam" })).toBeInTheDocument();
    press("Copy link");
    await act(() => vi.advanceTimersByTimeAsync(0));
    const link = screen.getByLabelText<HTMLInputElement>("Link");
    expect(link).toHaveFocus();
    expect(link.selectionStart).toBe(0);
    expect(link.selectionEnd).toBe(link.value.length);
    link.setSelectionRange(2, 3);
    press("Select the link to copy it");
    expect(link.selectionStart).toBe(0);
    expect(link.selectionEnd).toBe(link.value.length);
    found = { ...everyone, people: [owner, { ...sam, devices: [{ ...owner.devices[0], id: "n", name: "Chrome on Android" }] }] };
    await act(() => vi.advanceTimersByTimeAsync(PEOPLE_MS));
    expect(screen.getByText("Chrome on Android is signed in as Sam.")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("says when a code has expired", async () => {
    vi.useFakeTimers();
    mockCommands({ people: () => everyone, add_device: () => ({ link: "https://ruru.example.net/device#abc", until: Date.now() / 1000 + 600 }) });
    render(<PeoplePage />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    press("Sam");
    press("Add a device for Sam");
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(screen.getByText(/^This code has expired/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Link")).not.toBeInTheDocument();
  });

  it("leaves out what this copy or setup can't do", async () => {
    await open({ remote: false, alerts: false, people: [owner, { ...sam, gotifyUrl: "", gotifyError: null }] });
    expect(screen.getByRole("note")).toHaveTextContent("Turn on Remote access to add devices.");
    expect(screen.queryByText(/Gotify/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add a device/ })).not.toBeInTheDocument();
    press("Add a person");
    expect(screen.queryByLabelText("Gotify URL")).not.toBeInTheDocument();
  });

  it("waits for a slow refresh before asking for people again", async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const calls = mockCommands({ people: () => new Promise((resolve) => (finish = () => resolve(everyone))) });
    const { unmount } = render(<PeoplePage />);
    await act(() => vi.advanceTimersByTimeAsync(PEOPLE_MS * 3));
    expect(calls).toHaveLength(1);
    await act(async () => finish());
    expect(screen.getByRole("heading", { name: "Alex" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(PEOPLE_MS));
    expect(calls).toHaveLength(2);
    unmount();
    await act(async () => finish());
    await act(() => vi.advanceTimersByTimeAsync(PEOPLE_MS));
    expect(calls).toHaveLength(2);
  });

  it("polls on its interval even when the parent passes a new callback each render", async () => {
    vi.useFakeTimers();
    const calls = mockCommands({ people: () => everyone });
    function Wrapper() {
      const [, setSeen] = useState<People | null>(null);
      return <PeoplePage onPeople={(next) => setSeen({ ...next })} />;
    }
    render(<Wrapper />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(calls.filter((call) => call.cmd === "people")).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(PEOPLE_MS));
    expect(calls.filter((call) => call.cmd === "people")).toHaveLength(2);
  });
});
