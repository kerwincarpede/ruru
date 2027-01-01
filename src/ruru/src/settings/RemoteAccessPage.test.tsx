import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import RemoteAccessPage from "./RemoteAccessPage";
import type { RemoteAccess } from "../app/api";
import { mockCommands } from "../test/mockCommands";

const off: RemoteAccess = { enabled: false, address: "", port: 8791, proxy: "127.0.0.1", passwordSet: false, running: false, error: null, certificate: null, certificatePath: null, certificateName: "ruru.internal" };
const on: RemoteAccess = { ...off, enabled: true, address: "https://ruru.example.net", proxy: "10.0.3.7", passwordSet: true, running: true, certificate: "-----BEGIN CERTIFICATE-----", certificatePath: "/config/certificate.pem" };

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("RemoteAccessPage", () => {
  it("turns on, then shows the certificate for the proxy", async () => {
    const calls = mockCommands({ remote_access: () => off, save_remote_access: () => on });
    render(<RemoteAccessPage />);
    fireEvent.click(await screen.findByLabelText("Change settings from a browser"));
    expect(screen.queryByLabelText("Certificate")).not.toBeInTheDocument();
    type("Address", "https://ruru.example.net");
    type("Password", "correct horse battery");
    type("Allowed proxy", "10.0.3.7");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Remote access is on/)).toHaveTextContent("port 8791");
    expect(calls[calls.length - 1]).toEqual({
      cmd: "save_remote_access",
      payload: { input: { enabled: true, address: "https://ruru.example.net", port: 8791, proxy: "10.0.3.7", password: "correct horse battery" } },
    });
    expect(screen.getByLabelText("Certificate")).toHaveValue("-----BEGIN CERTIFICATE-----");
    expect(screen.getByText(/for the name ruru.internal/)).toHaveTextContent("/config/certificate.pem");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("keeps the saved password when none is typed", async () => {
    const calls = mockCommands({ remote_access: () => on, save_remote_access: () => on });
    render(<RemoteAccessPage />);
    expect(await screen.findByPlaceholderText("Saved")).toBeInTheDocument();
    type("Allowed proxy", "10.0.3.8");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls[calls.length - 1]).toMatchObject({ cmd: "save_remote_access", payload: { input: { password: null } } }));
  });

  it("saves only what was changed here over what was changed somewhere else", async () => {
    let now = on;
    const calls = mockCommands({ remote_access: () => now, save_remote_access: () => now });
    render(<RemoteAccessPage />);
    await screen.findByLabelText("Port");
    now = { ...on, address: "https://new.example.net", proxy: "10.0.3.9" };
    type("Port", "9000");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls[calls.length - 1]).toEqual({ cmd: "save_remote_access", payload: { input: { enabled: true, address: "https://new.example.net", port: 9000, proxy: "10.0.3.9", password: null } } }));
  });

  it("refuses a port that is not one, before saving", async () => {
    const calls = mockCommands({ remote_access: () => on });
    render(<RemoteAccessPage />);
    await screen.findByLabelText("Port");
    type("Port", "80");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a port from 1024 to 65535.");
    expect(calls).toHaveLength(1);
  });

  it("shows why a save failed, and why the server is not running", async () => {
    mockCommands({
      remote_access: () => ({ ...on, running: false, error: "Ruru can't listen on port 8791" }),
      save_remote_access: () => {
        throw new Error("Choose a password for remote access.");
      },
    });
    render(<RemoteAccessPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("can't listen on port 8791");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Choose a password for remote access.")).toBeInTheDocument();
  });

  it("puts back what is saved on Discard", async () => {
    mockCommands({ remote_access: () => on });
    render(<RemoteAccessPage />);
    await screen.findByLabelText("Port");
    type("Port", "80");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByLabelText("Port")).toHaveAccessibleDescription("Enter a port from 1024 to 65535.");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByLabelText("Port")).toHaveValue("8791");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("offers to load remote access again after an error without showing Save", async () => {
    let failed = true;
    const calls = mockCommands({
      remote_access: () => {
        if (failed) throw new Error("Could not load remote access.");
        return on;
      },
    });
    render(<RemoteAccessPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load remote access.");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    failed = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Port")).toHaveValue("8791");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls.map(({ cmd }) => cmd)).toEqual(["remote_access", "remote_access"]);
  });

  it("closes the password dialog and highlights the invalid field in remote mode, while keeping wrong-password errors in the dialog", async () => {
    let fail = "Enter the proxy's IP address, such as 192.168.1.10, or 127.0.0.1 when it runs on this computer.";
    mockCommands({
      remote_access: () => on,
      save_remote_access: () => {
        throw new Error(fail);
      },
    });
    render(<RemoteAccessPage remote />);
    await screen.findByLabelText("Allowed proxy");
    type("Allowed proxy", "localhost");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getByLabelText("Remote access password"), { target: { value: "current-password" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Allowed proxy")).toHaveAccessibleDescription(/Enter the proxy's IP address/);
    expect(screen.getByLabelText("Allowed proxy")).toHaveFocus();

    fail = "That password is not right.";
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getByLabelText("Remote access password"), { target: { value: "wrong-password" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save" }).at(-1)!);
    expect(await screen.findByText("That password is not right.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
