import type { StreamKind } from "./streams";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  kind?: "radio" | "checkbox";
}

export interface MenuSection {
  label?: string;
  name?: string;
  items: MenuItem[];
}

export interface TileMenuOptions {
  label: string;
  maximised: boolean;
  twoStreams: boolean;
  choice: StreamKind | undefined;
  automatic: StreamKind;
  streamInfo: boolean;
  onMaximise: () => void;
  onReconnect: () => void;
  onHide: () => void;
  onStreamInfo: () => void;
  onStream: (choice: StreamKind | undefined) => void;
}

const STREAM_NAMES: Record<StreamKind, string> = { main: "Main", sub: "Sub" };

export function tileMenu(options: TileMenuOptions): MenuSection[] {
  const sections: MenuSection[] = [
    {
      label: options.label,
      items: [
        { label: options.maximised ? "Restore" : "Maximise", onSelect: options.onMaximise },
        { label: "Reconnect", onSelect: options.onReconnect },
        { label: "Hide", onSelect: options.onHide },
        { label: "Show stream info", kind: "checkbox", checked: options.streamInfo, onSelect: options.onStreamInfo },
      ],
    },
  ];
  if (options.twoStreams) {
    sections.push({
      name: "Stream",
      items: ([undefined, "main", "sub"] as const).map((stream) => ({
        label: stream ? `${STREAM_NAMES[stream]} stream` : `Automatic (${STREAM_NAMES[options.automatic]})`,
        kind: "radio" as const,
        checked: stream === options.choice,
        onSelect: () => options.onStream(stream),
      })),
    });
  }
  return sections;
}
