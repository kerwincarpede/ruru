import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DYNAMIC_WALL, DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type DynamicWall, type Settings } from "../app/api";
import { changes, mockCommands, type CommandHandlers } from "../test/mockCommands";
import AppearancePage from "./AppearancePage";

const SERVER = "http://frigate:5000";
const ten = ["maingate", "garage", "yard", "drive", "porch", "side", "back", "shed", "pool", "gate"];
const settings: Settings = { frigateUrl: SERVER, fullScreen: false, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: { ...DEFAULT_MQTT_SETTINGS, enabled: true }, layouts: {}, dynamicWalls: {} };

const backend = (handlers: CommandHandlers) => mockCommands({ get_settings: () => settings, ...handlers });

function page({ cameras = ten, objects = [] as string[], dynamic = DEFAULT_DYNAMIC_WALL, server = SERVER as string | null, dynamicWall = false } = {}) {
  const onSaved = vi.fn();
  const onDynamicSaved = vi.fn();
  const onClose = vi.fn();
  render(
    <AppearancePage
      wall={{ ...DEFAULT_WALL_OPTIONS, dynamicWall }}
      mqttEnabled
      server={server}
      dynamic={dynamic}
      cameras={cameras}
      objects={objects}
      layout={undefined}
      wallSize={{ width: 1920, height: 1080 }}
      onSaved={onSaved}
      onDynamicSaved={onDynamicSaved}
      onClose={onClose}
    />,
  );
  return { onSaved, onDynamicSaved, onClose };
}

const tiles = () => within(screen.getByRole("img", { name: "Dynamic wall preview" })).getAllByText(/.+/);

describe("AppearancePage Dynamic wall", () => {
  it("is off by default, and once on previews two heroes above two rows of four", () => {
    page();
    const toggle = screen.getByRole("switch", { name: "Dynamic wall" });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByLabelText("First hero slot")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Priority cameras" })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByRole("group", { name: "Priority cameras" })).toBeVisible();
    const shown = tiles();
    expect(shown).toHaveLength(10);
    expect(shown.filter((tile) => tile.classList.contains("is-hero")).map((tile) => tile.textContent)).toEqual(["Maingate", "Garage"]);
    expect(shown[0]).toHaveStyle({ width: "50%" });
    expect(shown[2]).toHaveStyle({ width: "25%" });
  });

  it("saves the toggle, hero slots and priority cameras together in one command", async () => {
    const saved: Settings = { ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true } };
    const calls = backend({ save_dynamic_wall: () => saved });
    const { onDynamicSaved, onSaved, onClose } = page();
    fireEvent.click(screen.getByRole("switch", { name: "Dynamic wall" }));
    fireEvent.change(screen.getByLabelText("First hero slot"), { target: { value: "yard" } });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(screen.getByText("Pick two different cameras, or leave both on Automatic.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Second hero slot"), { target: { value: "drive" } });
    expect(save).toBeEnabled();
    expect(tiles().filter((tile) => tile.classList.contains("is-hero")).map((tile) => tile.textContent)).toEqual(["Yard", "Drive"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Maingate" }));
    fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const dynamic: DynamicWall = { heroSlots: ["yard", "drive"], priorityCameras: ["maingate"], ignoredObjects: [] };
    expect(changes(calls)).toEqual([{ cmd: "save_dynamic_wall", payload: { options: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true }, server: SERVER, dynamic } }]);
    expect(onDynamicSaved).toHaveBeenCalledWith(saved);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("leaves out unticked hero objects and still offers one Frigate no longer tracks", async () => {
    const saved: Settings = { ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true } };
    const calls = backend({ get_settings: () => ({ ...saved, dynamicWalls: { [SERVER]: { ...DEFAULT_DYNAMIC_WALL, ignoredObjects: ["cat"] } } }), save_dynamic_wall: () => saved });
    const { onClose } = page({ dynamicWall: true, objects: ["car", "dog", "person"], dynamic: { ...DEFAULT_DYNAMIC_WALL, ignoredObjects: ["cat"] } });
    const group = screen.getByRole("group", { name: "Hero objects" });
    const box = (name: string) => within(group).getByRole("checkbox", { name });
    expect(within(group).getAllByRole("checkbox").map((input) => input.closest("label")?.textContent)).toEqual(["Car", "Dog", "Person", "Cat"]);
    expect(box("Dog")).toBeChecked();
    expect(box("Cat")).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.click(box("Dog"));
    fireEvent.click(box("Cat"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(changes(calls)[0].payload).toMatchObject({ dynamic: { ignoredObjects: ["dog"] } });
  });

  it("offers no hero objects until Frigate tracks some", () => {
    page({ dynamicWall: true });
    expect(screen.queryByRole("group", { name: "Hero objects" })).not.toBeInTheDocument();
  });

  it("follows a change from Home Assistant until the toggle is changed here", async () => {
    const switched: Settings = { ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true } };
    const calls = backend({ get_settings: () => switched, save_dynamic_wall: () => settings });
    const props = { mqttEnabled: true, server: SERVER, dynamic: DEFAULT_DYNAMIC_WALL, cameras: ten, objects: [], layout: undefined, wallSize: { width: 1920, height: 1080 }, onSaved: vi.fn(), onDynamicSaved: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<AppearancePage {...props} wall={DEFAULT_WALL_OPTIONS} />);
    const toggle = screen.getByRole("switch", { name: "Dynamic wall" });
    rerender(<AppearancePage {...props} wall={{ ...DEFAULT_WALL_OPTIONS, dynamicWall: true }} />);
    expect(toggle).toBeChecked();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    rerender(<AppearancePage {...props} wall={{ ...DEFAULT_WALL_OPTIONS, dynamicWall: false }} />);
    rerender(<AppearancePage {...props} wall={{ ...DEFAULT_WALL_OPTIONS, dynamicWall: true }} />);
    expect(toggle).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(changes(calls)).toEqual([{ cmd: "save_dynamic_wall", payload: { options: DEFAULT_WALL_OPTIONS, server: SERVER, dynamic: DEFAULT_DYNAMIC_WALL } }]));
  });

  it("saves only what was changed here over what was changed somewhere else", async () => {
    const choices: DynamicWall = { heroSlots: ["yard", "drive"], priorityCameras: ["garage"], ignoredObjects: ["cat"] };
    const newest: Settings = { ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true, lockRatio: false }, dynamicWalls: { [SERVER]: choices } };
    const calls = backend({ get_settings: () => newest, save_wall_options: () => null, save_dynamic_wall: () => settings });
    const { onSaved } = page();
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const options = { ...newest.wall, streamInfo: true };
    await waitFor(() => expect(changes(calls)).toEqual([{ cmd: "save_wall_options", payload: { options } }]));
    expect(onSaved).toHaveBeenCalledWith(options);
  });

  it("keeps the other choices for the Dynamic wall when one is changed here", async () => {
    const mine: DynamicWall = { heroSlots: [], priorityCameras: [], ignoredObjects: [] };
    const newest: Settings = { ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true }, dynamicWalls: { [SERVER]: { ...mine, heroSlots: ["yard", "drive"] } } };
    const calls = backend({ get_settings: () => newest, save_dynamic_wall: () => settings });
    page({ dynamicWall: true, dynamic: mine });
    fireEvent.click(screen.getByRole("checkbox", { name: "Garage" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(changes(calls)[0]?.payload).toMatchObject({ dynamic: { heroSlots: ["yard", "drive"], priorityCameras: ["garage"] } }));
  });

  it("drops choices made for another Frigate server", () => {
    const props = { wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true }, mqttEnabled: true, dynamic: DEFAULT_DYNAMIC_WALL, cameras: ten, objects: [], layout: undefined, wallSize: { width: 1920, height: 1080 }, onSaved: vi.fn(), onDynamicSaved: vi.fn() };
    const { rerender } = render(<AppearancePage {...props} server={SERVER} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Garage" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    rerender(<AppearancePage {...props} server="http://other:5000" />);
    expect(screen.getByRole("checkbox", { name: "Garage" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Show stream info" })).toBeChecked();
  });

  it("never draws a camera twice when both slots pick it", () => {
    page({ dynamicWall: true });
    fireEvent.change(screen.getByLabelText("First hero slot"), { target: { value: "yard" } });
    fireEvent.change(screen.getByLabelText("Second hero slot"), { target: { value: "yard" } });
    const names = tiles().map((tile) => tile.textContent);
    expect(names).toHaveLength(10);
    expect(new Set(names).size).toBe(10);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("changes nothing when the save fails", async () => {
    backend({
      get_settings: () => ({ ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true }, dynamicWalls: { [SERVER]: { ...DEFAULT_DYNAMIC_WALL, priorityCameras: ["garage"] } } }),
      save_dynamic_wall: () => {
        throw "The settings could not be saved: disk full";
      },
    });
    const { onDynamicSaved, onClose } = page({ dynamicWall: true, dynamic: { heroSlots: [], priorityCameras: ["garage"], ignoredObjects: [] } });
    expect(screen.getByRole("checkbox", { name: "Garage" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Garage" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(onDynamicSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says heroes need two cameras", () => {
    page({ dynamicWall: true, cameras: ["maingate"] });
    expect(screen.getByText(/Heroes need at least two cameras/)).toBeInTheDocument();
    expect(tiles()).toHaveLength(1);
  });

  it("asks for Frigate before offering hero slots", () => {
    page({ dynamicWall: true, server: null, cameras: [] });
    expect(screen.getByText(/Connect to Frigate to choose hero slots/)).toBeInTheDocument();
    expect(screen.queryByLabelText("First hero slot")).not.toBeInTheDocument();
  });

  it("still lets you save turning Dynamic wall off after picking only one hero slot, and shows SaveBar for an incomplete slot choice", async () => {
    const calls = backend({ get_settings: () => ({ ...settings, wall: { ...DEFAULT_WALL_OPTIONS, dynamicWall: true } }), save_dynamic_wall: () => settings });
    const { onClose } = page({ dynamicWall: true, dynamic: { heroSlots: [], priorityCameras: [], ignoredObjects: [] } });
    fireEvent.change(screen.getByLabelText("First hero slot"), { target: { value: "yard" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: "Dynamic wall" }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(changes(calls)[0].payload).toMatchObject({ options: { dynamicWall: false }, dynamic: { heroSlots: [] } });
  });

  it("clears a save error as soon as a setting changes", async () => {
    backend({
      save_wall_options: () => {
        throw "The settings could not be saved: disk full";
      },
    });
    page();
    const streamInfo = screen.getByRole("switch", { name: "Show stream info" });
    fireEvent.click(streamInfo);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    fireEvent.click(streamInfo);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
});
