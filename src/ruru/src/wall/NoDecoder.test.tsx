import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockCommands } from "../test/mockCommands";
import NoDecoder from "./NoDecoder";

describe("NoDecoder", () => {
  it("gives the command that installs a decoder on this computer", async () => {
    mockCommands({ decoder_command: () => "sudo apt install gstreamer1.0-libav" });
    render(<NoDecoder />);
    expect(await screen.findByText("sudo apt install gstreamer1.0-libav")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "This computer can't play the video" })).toHaveTextContent("It has no H.264 decoder. Run this command, then restart Ruru.");
  });

  it("says what to install when Ruru knows no command", () => {
    mockCommands({ decoder_command: () => null });
    render(<NoDecoder />);
    expect(screen.getByRole("status")).toHaveTextContent("It has no H.264 decoder. Install one for GStreamer, then restart Ruru.");
  });
});
