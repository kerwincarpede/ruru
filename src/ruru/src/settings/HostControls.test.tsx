import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HostControlsStatus } from "../app/api";
import { mockCommands } from "../test/mockCommands";
import HostControls from "./HostControls";

const available: HostControlsStatus = {
  supported: true,
  enabled: false,
  connected: false,
  rebootEnabled: false,
  rebootAvailable: false,
  rebootCanAuthorise: false,
  rebootMessage: null,
  cleanupPending: false,
  message: null,
};

describe("Settings, host controls", () => {
  it("uses Ruru’s Home Assistant account by default and requires consent before enabling the service", async () => {
    const calls = mockCommands({
      host_controls_status: () => available,
      test_host_controls: () => null,
      enable_host_controls: () => null,
    });
    render(<HostControls mqttEnabled />);
    fireEvent.click(await screen.findByRole("button", { name: "Enable host controls" }));
    expect(screen.getByRole("switch", { name: /Use Ruru’s Home Assistant account/ })).toBeChecked();
    expect(screen.queryByLabelText("Host controls MQTT username")).toBeNull();
    const enable = screen.getByRole("button", { name: "Enable and restart Ruru" });
    expect(enable).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Test host controls connection" }));
    expect(await screen.findByText("Connected with Ruru’s Home Assistant account.")).toBeVisible();
    fireEvent.click(screen.getByRole("switch", { name: /Let Ruru manage its user service/ }));
    fireEvent.click(enable);
    const shared = { shared: true, username: "", password: "" };
    await waitFor(() => expect(calls).toContainEqual({
      cmd: "enable_host_controls",
      payload: { credentials: shared, consent: true },
    }));
    expect(calls).toContainEqual({ cmd: "test_host_controls", payload: { credentials: shared } });
  });

  it("tests a separate account when the user chooses one", async () => {
    const calls = mockCommands({
      host_controls_status: () => available,
      test_host_controls: () => null,
      enable_host_controls: () => null,
    });
    render(<HostControls mqttEnabled />);
    fireEvent.click(await screen.findByRole("button", { name: "Enable host controls" }));
    fireEvent.click(screen.getByRole("switch", { name: /Use Ruru’s Home Assistant account/ }));
    const enable = screen.getByRole("button", { name: "Enable and restart Ruru" });
    expect(enable).toBeDisabled();
    expect(screen.getByRole("button", { name: "Test host controls connection" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Host controls MQTT username"), { target: { value: "agent" } });
    fireEvent.change(screen.getByLabelText("Host controls MQTT password"), { target: { value: "password" } });
    fireEvent.keyDown(screen.getByLabelText("Host controls MQTT password"), { key: "Enter" });
    expect(await screen.findByText("Connected with the host controls account.")).toBeVisible();
    expect(screen.getByLabelText("Host controls MQTT password")).toHaveValue("password");
    expect(enable).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: /Let Ruru manage its user service/ }));
    fireEvent.click(enable);
    await waitFor(() => expect(calls).toContainEqual({
      cmd: "enable_host_controls",
      payload: { credentials: { shared: false, username: "agent", password: "password" }, consent: true },
    }));
    expect(calls).toContainEqual({
      cmd: "test_host_controls",
      payload: { credentials: { shared: false, username: "agent", password: "password" } },
    });
  });

  it("shows when the agent is connected and lets the user turn it off", async () => {
    let status = { ...available, enabled: true, connected: true };
    mockCommands({
      host_controls_status: () => status,
      disable_host_controls: () => {
        status = available;
        return status;
      },
    });
    render(<HostControls mqttEnabled />);
    expect(await screen.findByText("Host controls connected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Disable host controls" }));
    expect(await screen.findByRole("button", { name: "Enable host controls" })).toBeEnabled();
  });

  it("opts in to reboot separately and applies local authorisation when required", async () => {
    let status = { ...available, enabled: true, connected: true };
    const calls = mockCommands({
      host_controls_status: () => status,
      set_host_reboot: ({ enabled }) => {
        status = {
          ...status,
          rebootEnabled: enabled,
          rebootAvailable: false,
          rebootCanAuthorise: enabled,
          rebootMessage: enabled ? "Reboot requires authorisation." : null,
        };
        return status;
      },
      authorise_host_reboot: () => {
        status = {
          ...status,
          rebootAvailable: true,
          rebootCanAuthorise: false,
          rebootMessage: null,
        };
        return status;
      },
    });
    render(<HostControls mqttEnabled />);
    const optIn = await screen.findByRole("switch", { name: "Enable host reboot" });
    expect(optIn).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Authorise host reboot" })).toBeNull();

    fireEvent.click(optIn);
    expect(await screen.findByText("Host reboot unavailable")).toBeVisible();
    expect(screen.getByText("Reboot requires authorisation.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Authorise host reboot" }));
    expect(await screen.findByText("Host reboot enabled")).toBeVisible();

    fireEvent.click(optIn);
    await waitFor(() => expect(optIn).not.toBeChecked());
    expect(screen.queryByText("Host reboot enabled")).toBeNull();
    expect(calls).toContainEqual({ cmd: "set_host_reboot", payload: { enabled: true } });
    expect(calls).toContainEqual({ cmd: "set_host_reboot", payload: { enabled: false } });
    expect(calls.some(({ cmd }) => cmd === "authorise_host_reboot")).toBe(true);
  });

  it("shows progress and recovers after a failed status check", async () => {
    vi.useFakeTimers();
    try {
      let offline = true;
      mockCommands({
        host_controls_status: () => {
          if (offline) throw new Error("Could not check host controls.");
          return available;
        },
      });
      render(<HostControls mqttEnabled />);
      expect(screen.getByText("Loading…")).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByRole("alert")).toHaveTextContent("Could not check host controls.");
      offline = false;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Enable host controls" })).toBeEnabled();
      offline = true;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByRole("alert")).toHaveTextContent("Could not check host controls.");
      expect(screen.getByRole("button", { name: "Enable host controls" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("polls on its interval even when the parent passes a new status callback each render", async () => {
    vi.useFakeTimers();
    try {
      const calls = mockCommands({ host_controls_status: () => available });
      function Wrapper() {
        const [, setSeen] = useState<HostControlsStatus | null>(null);
        return <HostControls mqttEnabled onStatus={(next) => setSeen({ ...next })} />;
      }
      render(<Wrapper />);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(calls.filter((call) => call.cmd === "host_controls_status")).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(calls.filter((call) => call.cmd === "host_controls_status")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes setup after enabling, hides restart poll errors, and clears the restarting notice once connected", async () => {
    vi.useFakeTimers();
    try {
      let status = available;
      let offline = false;
      mockCommands({
        host_controls_status: () => {
          if (offline) throw new Error("Can’t reach Ruru.");
          return status;
        },
        enable_host_controls: () => null,
      });
      render(<HostControls mqttEnabled />);
      await act(() => vi.advanceTimersByTimeAsync(100));
      fireEvent.click(screen.getByRole("button", { name: "Enable host controls" }));
      fireEvent.click(screen.getByRole("switch", { name: /Let Ruru manage its user service/ }));
      fireEvent.click(screen.getByRole("button", { name: "Enable and restart Ruru" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.queryByRole("button", { name: "Enable and restart Ruru" })).toBeNull();
      expect(screen.getByText("Ruru is restarting. This can take a minute.")).toBeVisible();
      expect(screen.getByRole("button", { name: "Enable host controls" })).toBeDisabled();

      offline = true;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("Ruru is restarting. This can take a minute.")).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();

      offline = false;
      status = { ...available, enabled: true, connected: true };
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("Host controls connected")).toBeVisible();

      status = { ...available, enabled: true, connected: false };
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("Host controls disconnected")).toBeVisible();
      expect(screen.queryByText("Ruru is restarting. This can take a minute.")).toBeNull();

      offline = true;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByRole("alert")).toHaveTextContent("Can’t reach Ruru.");
    } finally {
      vi.useRealTimers();
    }
  });
});
