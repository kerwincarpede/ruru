import type { InvokeArgs } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AppInfo } from "../app/api";
import type { Camera, FrigateStatus } from "../app/frigate";
import type { Activity, AiInput, Assessment, DynamicWall, HostControlsCredentials, HostControlsStatus, IncidentDetail, IncidentItem, MailInput, MqttInput, PastIncident, RemoteAccess, RemoteAccessInput, ReportItem, SavedLayout, SecurityAgent, SecurityInput, Settings, StreamPlayback, UpdateChannel, Verdict, WallOptions, WallReport } from "../app/api";

/** The Rust commands the page can call, by name, typed by hand from src-tauri/src/. */
type Commands = {
  app_info: () => AppInfo;
  fake_update: () => string | null;
  check_update: () => string | null;
  install_update: () => null;
  set_update_channel: (args: { channel: UpdateChannel }) => Settings;
  set_auto_update: (args: { enabled: boolean }) => Settings;
  get_settings: () => Settings;
  save_frigate_url: (args: { url: string }) => Settings;
  set_full_screen: (args: { fullScreen: boolean }) => null;
  save_layout: (args: { server: string; layout: SavedLayout }) => null;
  save_wall_options: (args: { options: WallOptions }) => null;
  save_dynamic_wall: (args: { options: WallOptions; server: string | null; dynamic: DynamicWall }) => Settings;
  test_frigate: (args: { url: string }) => FrigateStatus;
  frigate_cameras: (args: { url: string }) => Camera[];
  host_controls_status: () => HostControlsStatus;
  test_host_controls: (args: { credentials: HostControlsCredentials }) => null;
  enable_host_controls: (args: { credentials: HostControlsCredentials; consent: boolean }) => null;
  disable_host_controls: () => HostControlsStatus;
  set_host_reboot: (args: { enabled: boolean }) => HostControlsStatus;
  authorise_host_reboot: () => HostControlsStatus;
  test_mqtt: (args: { input: MqttInput; password: string | null }) => null;
  save_mqtt: (args: { input: MqttInput; password: string | null }) => Settings;
  report_wall_state: (args: { report: WallReport }) => null;
  report_tile_problem: (args: { camera: string; problem: boolean; playing: boolean }) => null;
  report_playback: (args: { streams: StreamPlayback[] }) => null;
  camera_activity: () => Activity;
  remote_access: () => RemoteAccess;
  save_remote_access: (args: { input: RemoteAccessInput }) => RemoteAccess;
  security_agent: () => SecurityAgent;
  save_security_agent: (args: { input: SecurityInput }) => SecurityAgent;
  test_security_gotify: (args: { url: string; token: string | null }) => null;
  test_security_ai: (args: { ai: AiInput; reports: boolean }) => Assessment;
  security_past_incidents: () => PastIncident[];
  try_security_incident: (args: { id: string; ai: AiInput; instructions: string; normal: string }) => Assessment;
  security_on_this_computer: (args: { url: string }) => boolean;
  security_reports: () => ReportItem[];
  security_report: (args: { id: string }) => string;
  export_security_report: (args: { id: string }) => string;
  delete_security_report: (args: { id: string }) => null;
  security_incidents: () => IncidentItem[];
  security_incident: (args: { id: string }) => IncidentDetail;
  respond_to_incident: (args: { id: string; response: Verdict }) => IncidentDetail;
  analyse_recent_events: (args: { target: string; minutes: number }) => null;
  test_security_mail: (args: { mail: MailInput }) => null;
  try_security_report: (args: { id: string; ai: AiInput; reportAi: AiInput | null; instructions: string; normal: string }) => string;
};

/** A Rust command the page can call. */
export type CommandName = keyof Commands;

/** What `command` returns when it succeeds. */
export type CommandResult<C extends CommandName> = Awaited<ReturnType<Commands[C]>>;

/** A fake for each command a test needs. Throw to make the command fail. */
export type CommandHandlers = {
  [C in CommandName]?: (args: Parameters<Commands[C]>[0]) => CommandResult<C> | Promise<CommandResult<C>>;
};

/** One call the page made, in the order it made them. */
export type CommandCall = { cmd: string; payload?: InvokeArgs };

/**
 * Fakes the backend over `mockIPC`, with each handler's result typed from the
 * Rust command of the same name. A command without a handler fails, so a test
 * cannot pass on a backend it never set up. Returns the calls the page made.
 */
export function mockCommands(handlers: CommandHandlers): CommandCall[] {
  const calls: CommandCall[] = [];
  const byName = new Map<string, (args: unknown) => unknown>(
    Object.entries(handlers) as [string, (args: unknown) => unknown][],
  );
  mockIPC((cmd, payload) => {
    calls.push({ cmd, payload });
    const handler = byName.get(cmd);
    if (handler) return handler(payload);
    throw new Error(`No mock for the "${cmd}" command`);
    // Events (`listen`, `emit`) are faked too, so a test can `emit` what Rust would.
  }, { shouldMockEvents: true });
  return calls;
}
