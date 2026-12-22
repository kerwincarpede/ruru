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
  const onClose = vi.fn();
  render(<PeoplePage onClose={onClose} />);
  await screen.findByRole("heading", { name: "Alex" });
  return { calls, onClose };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dialog = () => within(screen.getByRole("dialog"));

describe("Settings, People", () => {
  it("shows each person's access, Gotify and devices", async () => {
    const { onClose } = await open();
    const [first, second] = screen.getAllByRole("region");
    expect(first).toHaveTextContent("AlexOwner, adminAlerts go to https://gotify.local");
    expect(first).toHaveTextContent("Safari on iPhoneLast used just now.");
    expect(within(first).queryByRole("button", { name: "Remove Alex" })).not.toBeInTheDocument();
    expect(second).toHaveTextContent("SamIncidents only");
    expect(second).toHaveTextContent("No devices yet");
    expect(within(second).getByRole("alert")).toHaveTextContent("The last message did not arrive. Gotify refused the application token.");
    press("Close");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("changes someone, and sends the saved token only to its own server", async () => {
    const { calls } = await open(everyone, {
      test_person_gotify: () => null,
      save_person: () => ({ ...everyone, people: [owner, { ...sam, name: "Samira", access: "admin" }] }),
    });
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
    fireEvent.click(screen.getByRole("radio", { name: /^Admin/ }));
    press("Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls).toContainEqual({ cmd: "save_person", payload: { input: { id: "s", name: "Samira", access: "admin", gotify: { url: "https://new.local", token: "secret" } } } });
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
    press("Edit Alex");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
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
    press("Add a device for Sam");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("img", { name: "QR code that signs a device in as Sam" })).toBeInTheDocument();
    press("Copy link");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("button", { name: "Select the link to copy it" })).toBeInTheDocument();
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
});
