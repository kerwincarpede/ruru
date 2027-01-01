import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "./SettingsDialog";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type Settings } from "../app/api";
import { CHECK_UPDATES_AGAIN } from "../app/updates";
import { changes, mockCommands } from "../test/mockCommands";

const empty: Settings = { frigateUrl: null, fullScreen: false, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };

const info = { name: "Ruru", version: "0.3.0", securityAgent: false };

function open(settings = empty) {
  const onSaved = vi.fn();
  const onChannelSaved = vi.fn();
  const onAutoUpdateSaved = vi.fn();
  const onUpdate = vi.fn();
  const onClose = vi.fn();
  const onMqttSaved = vi.fn();
  const onWallSaved = vi.fn();
  const props = { info, onSaved, onChannelSaved, onAutoUpdateSaved, onMqttSaved, onWallSaved, onUpdate, onClose };
  const { rerender } = render(<SettingsDialog settings={settings} {...props} />);
  const passBack = (saved: Settings) => rerender(<SettingsDialog settings={saved} {...props} />);
  onChannelSaved.mockImplementation(passBack);
  onAutoUpdateSaved.mockImplementation(passBack);
  return { onSaved, onChannelSaved, onAutoUpdateSaved, onUpdate, onClose, onWallSaved, field: screen.getByLabelText("Frigate URL") };
}

function openUpdates(settings = empty) {
  const opened = open(settings);
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
  return { ...opened, channel: screen.getByLabelText("Update channel") };
}

describe("SettingsDialog", () => {
  it("shows the Frigate page with the saved URL", () => {
    const { field } = open({ ...empty, frigateUrl: "http://frigate:5000" });
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Frigate" })).toBeInTheDocument();
    expect(field).toHaveValue("http://frigate:5000");
    expect(field).toHaveFocus();
  });

  it("keeps Test connection off until a URL is typed, and offers Save only for a change", () => {
    const { field } = open();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: " " } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "http://f" } });
    expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("sends nothing on Enter while nothing changed", () => {
    const calls = mockCommands({ save_frigate_url: () => empty });
    const { field } = open({ ...empty, frigateUrl: "http://f" });
    fireEvent.submit((field as HTMLInputElement).form as HTMLFormElement);
    expect(calls).toEqual([]);
  });

  it("ignores a late connection result when another Frigate has already replied", async () => {
    let finish = () => {};
    let first = true;
    mockCommands({
      test_frigate: () => {
        if (!first) return { version: "0.18.0", cameraCount: 3 };
        first = false;
        return new Promise((resolve) => (finish = () => resolve({ version: "0.17.0", cameraCount: 1 })));
      },
    });
    const { field } = open({ ...empty, frigateUrl: "http://old" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    fireEvent.change(field, { target: { value: "http://new" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    const result = "Connected to Frigate 0.18.0, with 3 cameras.";
    expect(await screen.findByText(result)).toBeInTheDocument();
    await act(async () => finish());
    expect(screen.getByText(result)).toBeInTheDocument();
  });

  it("tests the connection and shows Frigate's version and camera count", async () => {
    const calls = mockCommands({ test_frigate: () => ({ version: "0.18.0", cameraCount: 10 }) });
    const { field } = open();
    fireEvent.change(field, { target: { value: "http://frigate:5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Connected to Frigate 0.18.0, with 10 cameras.")).toBeInTheDocument();
    expect(calls).toEqual([{ cmd: "test_frigate", payload: { url: "http://frigate:5000" } }]);
  });

  it("says 1 camera for one camera, and clears the result when the URL changes", async () => {
    mockCommands({ test_frigate: () => ({ version: "0.18.0", cameraCount: 1 }) });
    const { field } = open({ ...empty, frigateUrl: "http://f" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Connected to Frigate 0.18.0, with 1 camera.")).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "http://g" } });
    expect(screen.queryByText(/Connected to Frigate/)).not.toBeInTheDocument();
  });

  it("shows why the connection failed", async () => {
    mockCommands({
      test_frigate: () => {
        throw "Could not reach Frigate at http://f: connection refused";
      },
    });
    open({ ...empty, frigateUrl: "http://f" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach Frigate at http://f: connection refused");
  });

  it("saves the URL and closes", async () => {
    const saved = { ...empty, frigateUrl: "http://frigate:5000" };
    const calls = mockCommands({ save_frigate_url: () => saved });
    const { field, onSaved, onClose } = open();
    fireEvent.change(field, { target: { value: "http://frigate:5000/" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSaved).toHaveBeenCalledWith(saved);
    expect(calls).toEqual([{ cmd: "save_frigate_url", payload: { url: "http://frigate:5000/" } }]);
  });

  it("keeps the dialog open with the reason when Save fails", async () => {
    mockCommands({
      save_frigate_url: () => {
        throw new Error("Enter a Frigate URL starting with http:// or https://.");
      },
    });
    const { field, onSaved, onClose } = open();
    fireEvent.change(field, { target: { value: "frigate" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("starting with http://");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("closes on Cancel, Close settings and Escape", () => {
    const { field, onClose } = open();
    fireEvent.change(field, { target: { value: "http://f" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe("SettingsDialog on a small window", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes from the list to a page and back, asking before a change is lost", () => {
    vi.stubGlobal("innerWidth", 480);
    const none = vi.fn();
    const { unmount } = render(<SettingsDialog settings={empty} info={info} onSaved={none} onChannelSaved={none} onAutoUpdateSaved={none} onMqttSaved={none} onWallSaved={none} onUpdate={none} onClose={none} />);
    expect(document.documentElement.dataset.layout).toBe("phone");
    expect(screen.queryByLabelText("Frigate URL")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    const back = screen.getByRole("button", { name: "Back to Settings" });
    expect(back).toHaveFocus();
    expect(screen.getByRole("navigation", { hidden: true }).closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    fireEvent.click(back);
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Appearance" })).toHaveFocus();
    unmount();
    expect(document.documentElement.dataset.layout).toBeUndefined();
  });
});

describe("SettingsDialog with an on-screen keyboard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps to the room above it", () => {
    const view = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", view);
    const { classList, style } = document.documentElement;
    const { field } = open();
    const shown = vi.fn();
    field.scrollIntoView = shown;
    field.focus();
    expect(classList).not.toContain("has-keyboard");
    view.height = 250;
    view.dispatchEvent(new Event("resize"));
    expect(classList).toContain("has-keyboard");
    expect(classList).toContain("is-tight");
    expect(style.getPropertyValue("--visible-height")).toBe("250px");
    expect(shown).toHaveBeenCalledWith({ block: "center" });
    view.scale = 2;
    view.dispatchEvent(new Event("resize"));
    expect(classList).not.toContain("has-keyboard");
    cleanup();
    expect(style.getPropertyValue("--visible-height")).toBe("");
  });
});

describe("SettingsDialog Security agent page", () => {
  it("is offered only where Ruru brings the service", () => {
    open();
    expect(screen.queryByRole("button", { name: "Security agent" })).not.toBeInTheDocument();
  });

  it("opens where it is", async () => {
    mockCommands({
      security_agent: () => {
        throw "not set up";
      },
    });
    const none = vi.fn();
    render(
      <SettingsDialog
        settings={empty}
        info={{ ...info, securityAgent: true }}
        onSaved={none}
        onChannelSaved={none}
        onAutoUpdateSaved={none}
        onMqttSaved={none}
        onWallSaved={none}
        onUpdate={none}
        onClose={none}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Security agent" }));
    expect(screen.getByRole("heading", { name: "Security agent" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("not set up");
  });
});

describe("SettingsDialog Frigate page", () => {
  it("follows an address saved somewhere else until one is typed here", () => {
    const { field, onChannelSaved } = open({ ...empty, frigateUrl: "http://old:5000" });
    act(() => onChannelSaved({ ...empty, frigateUrl: "http://new:5000" }));
    expect(field).toHaveValue("http://new:5000");
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: "http://mine:5000" } });
    act(() => onChannelSaved({ ...empty, frigateUrl: "http://newer:5000" }));
    expect(field).toHaveValue("http://mine:5000");
  });
});

describe("SettingsDialog Appearance page", () => {
  function openAppearance(settings = empty) {
    const opened = open(settings);
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    return opened;
  }

  it("saves highlighting and tile details without saving the MQTT connection", async () => {
    const before = { ...empty, wall: { ...empty.wall, fitToWindow: false } };
    const calls = mockCommands({ get_settings: () => before, save_wall_options: () => null });
    const { onWallSaved, onClose } = openAppearance(before);
    const activity = screen.getByRole("switch", { name: "Show activity" });
    const style = screen.getByLabelText("Activity style");
    expect(activity).toBeChecked();
    expect(activity).toHaveAccessibleDescription(/Connect to Home Assistant/);
    expect(style).toHaveValue("ring");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Outline between tiles", "Thin outline", "Corner marks", "Top edge", "Name only"]);
    fireEvent.change(style, { target: { value: "corners" } });
    expect(style).toHaveAccessibleDescription(/four corners only/);
    fireEvent.click(activity);
    expect(style).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: "Use main stream for enlarged cameras" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const options = { ...empty.wall, fitToWindow: false, activity: false, activityStyle: "corners", mainWhenEnlarged: false, streamInfo: true };
    expect(changes(calls)).toEqual([{ cmd: "save_wall_options", payload: { options } }]);
    expect(onWallSaved).toHaveBeenCalledWith(options);
  });

  it("shows a save error and keeps the draft for retry", async () => {
    mockCommands({
      get_settings: () => empty,
      save_wall_options: () => {
        throw "The settings could not be saved: disk full";
      },
    });
    const { onWallSaved, onClose } = openAppearance({ ...empty, mqtt: { ...empty.mqtt, enabled: true } });
    const activity = screen.getByRole("switch", { name: "Show activity" });
    expect(activity).toHaveAccessibleDescription("Mark tiles when Frigate detects motion, objects or alerts.");
    fireEvent.click(activity);
    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(activity).not.toBeChecked();
    expect(save).toBeEnabled();
    expect(onWallSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("SettingsDialog with unsaved changes", () => {
  const change = () => {
    const opened = open();
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    return opened;
  };

  it("asks before another page takes its place", () => {
    change();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Updates" }));
    expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("switch", { name: "Show stream info" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Updates" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(screen.getByRole("heading", { name: "Updates" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).not.toBeInTheDocument();
  });

  it("asks before closing, but not on Cancel", () => {
    const { onClose } = change();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not ask to leave when clicking the already-open first page", () => {
    const { field } = open({ ...empty, frigateUrl: "http://frigate:5000" });
    fireEvent.change(field, { target: { value: "http://frigate:5001" } });
    fireEvent.click(screen.getByRole("button", { name: "Frigate" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).not.toBeInTheDocument();
  });
});

describe("SettingsDialog Updates page", () => {
  it("shows the version and the saved channel", () => {
    const { channel } = openUpdates();
    expect(screen.getByRole("heading", { name: "Updates" })).toBeInTheDocument();
    expect(screen.getByText("Ruru 0.3.0")).toBeInTheDocument();
    expect(channel).toHaveValue("stable");
    expect(channel).toHaveAccessibleDescription("Get updates after they’ve been tried on Edge.");
  });

  it("says Edge by the version on the Edge channel", () => {
    const { channel } = openUpdates({ ...empty, updateChannel: "edge" });
    expect(screen.getByText("Ruru 0.3.0 · Edge")).toBeInTheDocument();
    expect(channel).toHaveValue("edge");
  });

  it("keeps a typed URL when moving between pages", () => {
    const { field } = open();
    fireEvent.change(field, { target: { value: "http://typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Updates" }));
    expect(screen.getByRole("button", { name: "Updates" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "Frigate" }));
    expect(screen.getByLabelText("Frigate URL")).toHaveValue("http://typed");
  });

  it("switching to Edge saves it and checks Edge straight away", async () => {
    const calls = mockCommands({
      set_update_channel: ({ channel }) => ({ ...empty, updateChannel: channel }),
      fake_update: () => null,
      check_update: () => "0.4.0",
    });
    const { channel, onChannelSaved, onUpdate } = openUpdates();
    fireEvent.change(channel, { target: { value: "edge" } });
    expect(await screen.findByText("Ruru 0.4.0 is ready.")).toBeInTheDocument();
    expect(onChannelSaved).toHaveBeenCalledWith({ ...empty, updateChannel: "edge" });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ version: "0.4.0" }));
    expect(calls.map((call) => call.cmd)).toEqual(["set_update_channel", "fake_update", "check_update"]);
    expect(calls[0].payload).toEqual({ channel: "edge" });
    expect(screen.getByText("Ruru 0.3.0 · Edge")).toBeInTheDocument();
    expect(screen.getByLabelText("Update channel")).toHaveAccessibleDescription(
      "Get every change as soon as it’s built. You may run into bugs.",
    );
  });

  it("installs the update it found when asked", async () => {
    const calls = mockCommands({ fake_update: () => null, check_update: () => "0.4.0", install_update: () => null });
    openUpdates();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Install and restart" }));
    await waitFor(() => expect(calls.map((call) => call.cmd)).toContain("install_update"));
  });

  it("says why an install failed and lets the user try again", async () => {
    mockCommands({
      fake_update: () => null,
      check_update: () => "0.4.0",
      install_update: () => {
        throw "The update could not be installed: bad signature";
      },
    });
    openUpdates();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Install and restart" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("bad signature");
    expect(screen.getByRole("button", { name: "Install and restart" })).toBeEnabled();
  });

  it("offers Check for updates again when the pending update is no longer available", async () => {
    mockCommands({
      fake_update: () => null,
      check_update: () => "0.4.0",
      install_update: () => {
        throw `There is no update to install. ${CHECK_UPDATES_AGAIN}`;
      },
    });
    const { onUpdate } = openUpdates();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Install and restart" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(CHECK_UPDATES_AGAIN);
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    expect(onUpdate).toHaveBeenLastCalledWith(null);
  });

  it("moving back to Stable says the version is kept until Stable passes it", async () => {
    mockCommands({
      set_update_channel: ({ channel }) => ({ ...empty, updateChannel: channel }),
      fake_update: () => null,
      check_update: () => null,
    });
    const { channel, onUpdate } = openUpdates({ ...empty, updateChannel: "edge" });
    fireEvent.change(channel, { target: { value: "stable" } });
    expect(await screen.findByText("Ruru is up to date.")).toBeInTheDocument();
    expect(onUpdate).toHaveBeenLastCalledWith(null);
    expect(screen.getByLabelText("Update channel")).toHaveAccessibleDescription(/keep your version until a newer Stable release is out/);
  });

  it("shows why a check failed", async () => {
    mockCommands({
      fake_update: () => null,
      check_update: () => {
        throw "Could not find Edge releases: timed out";
      },
    });
    const { onUpdate } = openUpdates({ ...empty, updateChannel: "edge" });
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not find Edge releases: timed out");
    expect(onUpdate).toHaveBeenLastCalledWith(null);
  });

  it("keeps the channel when saving it fails", async () => {
    const calls = mockCommands({
      set_update_channel: () => {
        throw "The settings could not be saved: disk full";
      },
    });
    const { channel, onChannelSaved } = openUpdates();
    fireEvent.change(channel, { target: { value: "edge" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(onChannelSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Update channel")).toHaveValue("stable");
    expect(calls.map((call) => call.cmd)).toEqual(["set_update_channel"]);
  });

  it("installs updates by asking first until automatic updates are turned on", () => {
    openUpdates();
    const box = screen.getByRole("switch", { name: "Install updates automatically" });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/installs the update and restarts without asking/);
  });

  it("turning on automatic updates saves it and puts away an update found by hand", async () => {
    const calls = mockCommands({
      fake_update: () => null,
      check_update: () => "0.4.0",
      set_auto_update: ({ enabled }) => ({ ...empty, autoUpdate: enabled }),
    });
    const { onAutoUpdateSaved, onUpdate } = openUpdates();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("Ruru 0.4.0 is ready.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Install updates automatically" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Install updates automatically" })).toBeChecked());
    expect(onAutoUpdateSaved).toHaveBeenCalledWith({ ...empty, autoUpdate: true });
    expect(onUpdate).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText("Ruru 0.4.0 is ready.")).not.toBeInTheDocument();
    expect(calls).toContainEqual({ cmd: "set_auto_update", payload: { enabled: true } });
  });

  it("turning off automatic updates saves it", async () => {
    const calls = mockCommands({ set_auto_update: ({ enabled }) => ({ ...empty, autoUpdate: enabled }) });
    openUpdates({ ...empty, autoUpdate: true });
    const box = screen.getByRole("switch", { name: "Install updates automatically" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Install updates automatically" })).not.toBeChecked());
    expect(calls).toEqual([{ cmd: "set_auto_update", payload: { enabled: false } }]);
  });

  it("keeps automatic updates as they were when saving fails", async () => {
    mockCommands({
      set_auto_update: () => {
        throw "The settings could not be saved: disk full";
      },
    });
    const { onAutoUpdateSaved } = openUpdates();
    fireEvent.click(screen.getByRole("switch", { name: "Install updates automatically" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(onAutoUpdateSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("switch", { name: "Install updates automatically" })).not.toBeChecked();
  });

  it("closes at once, with nothing to save", () => {
    const { onClose } = openUpdates();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
