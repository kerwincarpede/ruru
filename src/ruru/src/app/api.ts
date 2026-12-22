import { listen } from "@tauri-apps/api/event";
import { invoke } from "./bridge";
import type { Camera, FrigateStatus } from "./frigate";

/** Mirrors `AppInfo` in src-tauri/src/lib.rs. */
export interface AppInfo {
  name: string;
  version: string;
  /** This copy brings the security agent: Ubuntu's `.deb` does. */
  securityAgent: boolean;
}

/** The app's name and version, as the Rust backend was built with them. */
export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

/** Mirrors `TilePlacement` in src-tauri/src/settings.rs: a tile's place on the grid, in grid units. */
export interface TilePlacement {
  camera: string;
  x: number;
  y: number;
  w: number;
  h: number;
  stream?: "main" | "sub";
}

/** Mirrors `SavedLayout` in src-tauri/src/settings.rs: one server's wall. */
export interface SavedLayout {
  tiles: TilePlacement[];
  hidden: string[];
}

/** Mirrors `WallOptions` in src-tauri/src/settings.rs: how the wall is drawn. */
export interface WallOptions {
  lockRatio: boolean;
  fitToWindow: boolean;
  mainWhenEnlarged: boolean;
  streamInfo: boolean;
  /** Tiles show Frigate's motion, objects and alerts. */
  activity: boolean;
  /** How a tile marks motion and alerts. */
  activityStyle: ActivityStyle;
  /** The wall rearranges itself around cameras where Frigate sees objects. */
  dynamicWall: boolean;
}

/** Mirrors `DynamicWall` in src-tauri/src/settings.rs: one server's Dynamic wall choices. */
export interface DynamicWall {
  /** The cameras whose tiles active cameras swap into; empty for the automatic hero layout. */
  heroSlots: string[];
  /** The cameras that take the whole wall while Frigate sees a person. */
  priorityCameras: string[];
  /** Object labels, such as `dog`, that do not make a camera a hero. */
  ignoredObjects: string[];
}

/** A server's Dynamic wall choices before any are saved. */
export const DEFAULT_DYNAMIC_WALL: DynamicWall = { heroSlots: [], priorityCameras: [], ignoredObjects: [] };

/** Mirrors `ActivityStyle` in src-tauri/src/settings.rs: how a tile marks motion and alerts. */
export type ActivityStyle = "ring" | "outline" | "corners" | "strip" | "caption";

/** The wall options before any are saved, as Rust defaults them. */
export const DEFAULT_WALL_OPTIONS: WallOptions = { lockRatio: true, fitToWindow: true, streamInfo: false, activity: true, activityStyle: "ring", mainWhenEnlarged: true, dynamicWall: false };

/** Mirrors `UpdateChannel` in src-tauri/src/settings.rs: which releases Ruru updates to. */
export type UpdateChannel = "stable" | "edge";

/** Mirrors `PasswordStorage` in src-tauri/src/settings.rs: where the broker password is kept. */
export type PasswordStorage = "none" | "keychain" | "file";

/** Mirrors `MqttSettings` in src-tauri/src/settings.rs: the Home Assistant connection. The password never reaches the page. */
export interface MqttSettings {
  enabled: boolean;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  discoveryPrefix: string;
  frigatePrefix: string;
  /** This install's id in MQTT topics; empty until the connection is first saved. */
  deviceId: string;
  passwordStorage: PasswordStorage;
}

/** The Home Assistant connection before any is saved, as Rust defaults it. */
export const DEFAULT_MQTT_SETTINGS: MqttSettings = {
  enabled: false,
  host: "",
  port: 1883,
  tls: false,
  username: "",
  discoveryPrefix: "homeassistant",
  frigatePrefix: "frigate",
  deviceId: "",
  passwordStorage: "none",
};

/** Mirrors `Settings` in src-tauri/src/settings.rs. */
export interface Settings {
  frigateUrl: string | null;
  fullScreen: boolean;
  wall: WallOptions;
  updateChannel: UpdateChannel;
  mqtt: MqttSettings;
  /** Updates install, and Ruru restarts on them, without asking. */
  autoUpdate: boolean;
  layouts: Record<string, SavedLayout>;
  /** Dynamic wall hero slots and priority cameras by Frigate server. */
  dynamicWalls: Record<string, DynamicWall>;
}

/** The saved settings, or the defaults when none are saved. */
export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

/** Saves the Frigate URL, cleaned up by the backend, and returns the new settings. */
export function saveFrigateUrl(url: string): Promise<Settings> {
  return invoke<Settings>("save_frigate_url", { url });
}

/** Saves the update channel and returns the new settings. */
export function setUpdateChannel(channel: UpdateChannel): Promise<Settings> {
  return invoke<Settings>("set_update_channel", { channel });
}

/**
 * Saves whether updates install by themselves and returns the new settings.
 * Turning it on makes the backend check straight away.
 */
export function setAutoUpdate(enabled: boolean): Promise<Settings> {
  return invoke<Settings>("set_auto_update", { enabled });
}

/** Turns full screen on or off and remembers it for the next launch. */
export function setFullScreen(fullScreen: boolean): Promise<void> {
  return invoke<void>("set_full_screen", { fullScreen });
}

/** Saves the wall's layout for one Frigate server. */
export function saveLayout(server: string, layout: SavedLayout): Promise<void> {
  return invoke<void>("save_layout", { server, layout });
}

/** Mirrors `LayoutAnswer` in src-tauri/src/remote/commands.rs: whether the layout was saved, and the settings as they are now. */
export interface LayoutAnswer {
  saved: boolean;
  settings: Settings;
}

/**
 * Saves a layout arranged in a browser and shows it on the wall. `before` is
 * the saved layout it started from: when the wall has another one by now,
 * nothing is saved.
 */
export function replaceLayout(server: string, before: SavedLayout | null, layout: SavedLayout): Promise<LayoutAnswer> {
  return invoke<LayoutAnswer>("replace_layout", { server, before, layout });
}

/** Saves how the wall is drawn: Lock to 16:9, Fit to window, stream info, activity and its style. */
export function saveWallOptions(options: WallOptions): Promise<void> {
  return invoke<void>("save_wall_options", { options });
}

/**
 * Saves the Appearance options with the Dynamic wall choices for `server`
 * in one step, so a failed save changes neither, and returns the new settings.
 */
export function saveDynamicWall(options: WallOptions, server: string | null, dynamic: DynamicWall): Promise<Settings> {
  return invoke<Settings>("save_dynamic_wall", { options, server, dynamic });
}

/**
 * Calls `handler` with the window's new state whenever it enters or leaves
 * full screen, by Ruru's toggle or any other way. Resolves to a function
 * that stops listening; a backend without events gives a no-op.
 */
export async function onFullScreenChanged(handler: (fullScreen: boolean) => void): Promise<() => void> {
  try {
    return await listen<boolean>("full-screen-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/**
 * Calls `handler` when the macOS app menu's Settings item is chosen. Resolves
 * to a function that stops listening; a backend without events gives a no-op.
 */
export async function onOpenSettings(handler: () => void): Promise<() => void> {
  try {
    return await listen("open-settings", handler);
  } catch {
    return () => {};
  }
}

/**
 * Calls `handler` with the new settings after a browser changed them through
 * remote access. Resolves to a function that stops listening; a backend
 * without events gives a no-op.
 */
export async function onSettingsChanged(handler: (settings: Settings) => void): Promise<() => void> {
  try {
    return await listen<Settings>("settings-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/** Mirrors `LayoutChange` in src-tauri/src/remote/commands.rs. */
export interface LayoutChange {
  server: string;
  layout: SavedLayout;
}

/**
 * Calls `handler` with the layout a browser saved. Resolves to a function
 * that stops listening; a backend without events gives a no-op.
 */
export async function onLayoutChanged(handler: (change: LayoutChange) => void): Promise<() => void> {
  try {
    return await listen<LayoutChange>("layout-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/** Mirrors `WallHealth` in src-tauri/src/mqtt.rs. */
export interface WallHealth {
  /** The wall has its cameras. The rest means nothing before that. */
  reported: boolean;
  /** How many cameras are on it. */
  cameras: number;
  /** Its window is not minimised or hidden. */
  shown: boolean;
  streams: boolean;
  /** The cameras that had a problem and have not played since. */
  problems: string[];
  recovered: Recovered[];
}

/** Mirrors `Recovered` in src-tauri/src/mqtt.rs: when a camera played again after a problem, in Unix seconds, for a day. */
export interface Recovered {
  camera: string;
  at: number[];
}

/** Mirrors `AgentHealth` in src-tauri/src/security.rs. */
export interface AgentHealth {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  /** Frigate's reviews open incidents. */
  analysis: boolean;
  /** What is wrong. */
  message: string | null;
}

/** Mirrors `RuruStatus` in src-tauri/src/remote/status.rs: how Ruru is doing. */
export interface RuruStatus {
  /** The version running now, which an update changes under an open page. */
  version: string;
  /** How long it has been running, in seconds. */
  up: number;
  wall: WallHealth;
  /** Whether the broker is connected; null while the connection is off. */
  homeAssistant: boolean | null;
  /** Null where the security agent is not available. */
  agent: AgentHealth | null;
}

/** How Ruru is doing now, for the browser's Home page. */
export function ruruStatus(): Promise<RuruStatus> {
  return invoke<RuruStatus>("ruru_status");
}

/** Mirrors `RemoteAccess` in src-tauri/src/remote.rs: how changing settings from a browser is set up. */
export interface RemoteAccess {
  enabled: boolean;
  /** The `https://` address the browser opens; empty until one is saved. */
  address: string;
  port: number;
  /** The reverse proxy's IP address, the only one that may connect. */
  proxy: string;
  passwordSet: boolean;
  /** Ruru is listening for the proxy. */
  running: boolean;
  /** Why it is not, when it should be. */
  error: string | null;
  /** The certificate the proxy must trust, as PEM; null until there is one. */
  certificate: string | null;
  /** Where that certificate is on this computer. */
  certificatePath: string | null;
  /** The name the proxy must check the certificate for. */
  certificateName: string;
}

/** Mirrors `RemoteAccessInput` in src-tauri/src/remote.rs. A null `password` keeps the saved one. */
export interface RemoteAccessInput {
  enabled: boolean;
  address: string;
  port: number;
  proxy: string;
  password: string | null;
}

/** How remote access is set up. */
export function remoteAccess(): Promise<RemoteAccess> {
  return invoke<RemoteAccess>("remote_access");
}

/** Saves how remote access is set up. A browser needs `password`, the one it signed in with. */
export function saveRemoteAccess(input: RemoteAccessInput, password?: string): Promise<RemoteAccess> {
  return invoke<RemoteAccess>("save_remote_access", { input }, password);
}

/** Asks the Frigate server at `url` for its version and camera count. */
export function testFrigate(url: string): Promise<FrigateStatus> {
  return invoke<FrigateStatus>("test_frigate", { url });
}

/** The cameras on the Frigate server at `url`, in Frigate's order. */
export function frigateCameras(url: string): Promise<Camera[]> {
  return invoke<Camera[]>("frigate_cameras", { url });
}

/** Mirrors `MqttInput` in src-tauri/src/mqtt.rs: the Home Assistant connection as the page sends it. */
export type MqttInput = Omit<MqttSettings, "deviceId" | "passwordStorage">;

/** Connects to the broker once with `input`, for Test connection. A null `password` uses the saved one. */
export function testMqtt(input: MqttInput, password: string | null): Promise<void> {
  return invoke<void>("test_mqtt", { input, password });
}

/**
 * Saves the Home Assistant connection and connects with it, or disconnects
 * when it is off, and returns the new settings. A null `password` keeps the
 * saved one; an empty username removes it.
 */
export function saveMqtt(input: MqttInput, password: string | null): Promise<Settings> {
  return invoke<Settings>("save_mqtt", { input, password });
}

/** Mirrors `WallReport` in src-tauri/src/mqtt.rs: what Home Assistant hears about the wall. */
export interface WallReport {
  maximised: string | null;
  fullScreen: boolean;
  windowShown: boolean;
  /** The tiles play their streams, rather than showing snapshots. */
  streams: boolean;
  /** The Dynamic wall is turned on in Settings › Appearance. */
  dynamicWall: boolean;
  /** Every camera on the Frigate server, in Frigate's order. */
  cameras: string[];
}

/** Tells the backend the wall's state, for Home Assistant. */
export function reportWallState(report: WallReport): Promise<void> {
  return invoke<void>("report_wall_state", { report });
}

/** Mirrors `Review` in src-tauri/src/mqtt/activity.rs: how far Frigate's review of a camera has got. */
export type ReviewStatus = "none" | "detection" | "alert";

/** Mirrors `CameraActivity` in src-tauri/src/mqtt/activity.rs: what Frigate says is happening on one camera. */
export interface CameraActivity {
  motion: boolean;
  /** How many objects of each label are moving in view; labels with none are left out. */
  objects: Record<string, number>;
  review: ReviewStatus;
}

/** Mirrors `Activity` in src-tauri/src/mqtt/activity.rs: every camera's activity by name. Quiet cameras are left out. */
export type Activity = Record<string, CameraActivity>;

/** Every camera's activity as Frigate last told it over the Home Assistant connection. */
export function cameraActivity(): Promise<Activity> {
  return invoke<Activity>("camera_activity");
}

/**
 * Calls `handler` with every camera's activity whenever Frigate says any of
 * it changed. Resolves to a function that stops listening; a backend
 * without events gives a no-op.
 */
export async function onCameraActivity(handler: (activity: Activity) => void): Promise<() => void> {
  try {
    return await listen<Activity>("camera-activity", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/**
 * Calls `handler` when the Home Assistant connection that brings Frigate's
 * activity drops or is replaced. Resolves to a function that stops
 * listening; a backend without events gives a no-op.
 */
export async function onActivityLost(handler: () => void): Promise<() => void> {
  try {
    return await listen("camera-activity-lost", handler);
  } catch {
    return () => {};
  }
}

/** Tells the backend whether a tile has a problem, for Home Assistant, and whether its video moves, for a browser's Home page. */
export function reportTileProblem(camera: string, problem: boolean, playing: boolean): Promise<void> {
  return invoke<void>("report_tile_problem", { camera, problem, playing });
}

/** Mirrors `StreamPlayback` in src-tauri/src/playback.rs: one stream's playback counters for the last minute. */
export interface StreamPlayback {
  connections: number;
  /** Times playback fell too close to the newest frame and waited to get back to its target. */
  pauses: number;
  skips: number;
  arrived: number;
  presented: number;
  /** Frames whose turn came without the screen showing them. */
  dropped: number;
  lagS: number;
  lagFrames: number;
  targetS: number;
}

/** Writes one line of playback counters to Ruru's journal. Numbers only; nothing leaves the computer. */
export function reportPlayback(streams: StreamPlayback[]): Promise<void> {
  return invoke<void>("report_playback", { streams });
}

/** Mirrors `WallCommand` in src-tauri/src/mqtt/commands.rs: a change Home Assistant asks the wall for. */
export type WallCommand =
  | { kind: "maximise"; camera: string }
  | { kind: "restore" }
  | { kind: "fullScreen"; on: boolean }
  | { kind: "streams"; on: boolean }
  | { kind: "dynamicWall"; on: boolean };

/**
 * Calls `handler` with each command Home Assistant sends the wall. Resolves
 * to a function that stops listening; a backend without events gives a no-op.
 */
export async function onWallCommand(handler: (command: WallCommand) => void): Promise<() => void> {
  try {
    return await listen<WallCommand>("wall-command", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/** Mirrors `HostControlsCredentials` in src-tauri/src/host_controls.rs. */
export interface HostControlsCredentials {
  /** Sign in with Ruru’s saved Home Assistant account; the others are ignored. */
  shared: boolean;
  username: string;
  password: string;
}

/** Mirrors `HostControlsStatus` in src-tauri/src/host_controls.rs. */
export interface HostControlsStatus {
  supported: boolean;
  enabled: boolean;
  connected: boolean;
  cleanupPending: boolean;
  message: string | null;
  rebootEnabled: boolean;
  rebootAvailable: boolean;
  rebootCanAuthorise: boolean;
  rebootMessage: string | null;
}

export function hostControlsStatus(): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("host_controls_status");
}

/** Tests the account on the saved broker. A browser needs `password` here and below, the one it signed in with. */
export function testHostControls(credentials: HostControlsCredentials, password?: string): Promise<void> {
  return invoke<void>("test_host_controls", { credentials }, password);
}

export function enableHostControls(credentials: HostControlsCredentials, consent: boolean, password?: string): Promise<void> {
  return invoke<void>("enable_host_controls", { credentials, consent }, password);
}

export function disableHostControls(password?: string): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("disable_host_controls", {}, password);
}

export function setHostReboot(enabled: boolean, password?: string): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("set_host_reboot", { enabled }, password);
}

/** Asks for an administrator's approval in a prompt on this computer. */
export function authoriseHostReboot(): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("authorise_host_reboot");
}

/** Approves reboot from a browser, with an administrator's password instead of a prompt. */
export function approveHostReboot(administratorPassword: string, password: string): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("approve_host_reboot", { administratorPassword }, password);
}

/** Mirrors `Provider` in src-tauri/src/security.rs: which AI assesses incidents. */
export type AiProvider = "none" | "ollama" | "openrouter" | "openai" | "claude-code";

/** Mirrors `AiInput` in src-tauri/src/security.rs: the AI as the page sends it. */
export interface AiInput {
  provider: AiProvider;
  model: string;
  /** Where Ollama is. The others have fixed addresses. */
  url: string;
  /** Null keeps the saved key. */
  key: string | null;
}

/** Mirrors `Assessment` in src-tauri/src/security.rs: an AI's answer, or why there is none. */
export interface Assessment {
  /** When it was made, in Unix seconds. */
  at: number;
  /** Null for **Not assessed**, which never means safe. */
  threat: "none" | "low" | "medium" | "high" | null;
  confidence: "low" | "medium" | "high" | null;
  /** What happened in a few words. Absent when the AI gave none. */
  title?: string;
  seen: string;
  why: string;
  model: string;
}

/** Mirrors `PastIncident` in src-tauri/src/security.rs: a saved incident to try the AI on. */
export interface PastIncident {
  id: string;
  /** In Unix seconds. */
  started: number;
  title: string;
  saved: Assessment | null;
}

/** Mirrors `MailSecurity` in src-tauri/src/security.rs: how the mail server is spoken to. */
export type MailSecurity = "tls" | "starttls" | "none";

/** Mirrors `MailInput` in src-tauri/src/security.rs: the mail server as the page sends it. */
export interface MailInput {
  /** Empty for no email. */
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  /** Null keeps the saved password. */
  password: string | null;
  from: string;
  /** Addresses with commas between them. */
  to: string;
}

/** Mirrors `ReportInput` in src-tauri/src/security.rs: the report settings as the page sends them. */
export interface ReportInput {
  /** Null for the AI that assesses incidents live. */
  ai: AiInput | null;
  instructions: string;
  gotify: boolean;
  homeAssistant: boolean;
  email: boolean;
  mail: MailInput;
  keepDays: number;
}

/** Mirrors `ReportSettings` in src-tauri/src/security.rs: how reports are written, where they go and how long they stay. */
export interface ReportSettings {
  /** Reports have an AI of their own, described below. */
  ownAi: boolean;
  aiProvider: AiProvider;
  aiModel: string;
  aiUrl: string;
  aiKeySaved: boolean;
  instructions: string;
  defaultInstructions: string;
  gotify: boolean;
  homeAssistant: boolean;
  email: boolean;
  mailHost: string;
  /** 0 until a mail server is saved. */
  mailPort: number;
  mailSecurity: MailSecurity;
  mailUsername: string;
  mailPasswordSaved: boolean;
  mailFrom: string;
  mailTo: string;
  keepDays: number;
  /** What **Analyse recent events** offers, and what Home Assistant chose. */
  targets: string[];
  target: string;
  minutes: number;
}

/** Mirrors `ReportItem` in src-tauri/src/security.rs: a report in the list. */
export interface ReportItem {
  id: string;
  title: string;
  /** In Unix seconds. */
  created: number;
  /** It is done, assessed or not. */
  finished: boolean;
  /** Null for **Not assessed**. */
  threat: Assessment["threat"];
}

/** Mirrors `SecurityAgent` in src-tauri/src/security.rs: the security agent's settings and how its service is doing. */
export interface SecurityAgent {
  supported: boolean;
  enabled: boolean;
  running: boolean;
  /** The service is connected to the broker. */
  connected: boolean;
  message: string | null;
  /** Frigate's reviews open incidents. Home Assistant changes it too. */
  analysis: boolean;
  /** Empty for every camera. */
  cameras: string[];
  alerts: boolean;
  detections: boolean;
  gotifyUrl: string;
  gotifyTokenSaved: boolean;
  linkAddress: string;
  aiProvider: AiProvider;
  aiModel: string;
  aiUrl: string;
  aiKeySaved: boolean;
  instructions: string;
  defaultInstructions: string;
  normal: string;
  defaultNormal: string;
  /** How often the AI was asked in the last hour, and the most it may be. */
  assessments: number;
  assessmentLimit: number;
  report: ReportSettings;
}

/** Mirrors `SecurityInput` in src-tauri/src/security.rs: the security agent's settings as the page sends them. */
export interface SecurityInput {
  enabled: boolean;
  /** Null when it was not changed on the page. */
  analysis: boolean | null;
  cameras: string[];
  alerts: boolean;
  detections: boolean;
  gotifyUrl: string;
  /** Null keeps the saved token. */
  gotifyToken: string | null;
  linkAddress: string;
  ai: AiInput;
  instructions: string;
  normal: string;
  report: ReportInput;
}

/** The security agent's settings and state. */
export function securityAgent(): Promise<SecurityAgent> {
  return invoke<SecurityAgent>("security_agent");
}

/** Saves the security agent's settings and turns its service on or off. */
export function saveSecurityAgent(input: SecurityInput): Promise<SecurityAgent> {
  return invoke<SecurityAgent>("save_security_agent", { input });
}

/** Sends a test message to Gotify from outside the wall. A null `token` uses the saved one. */
export function testSecurityGotify(url: string, token: string | null): Promise<void> {
  return invoke<void>("test_security_gotify", { url, token });
}

/** Asks the AI about a drawn picture, from outside the wall. A null key uses the saved one: the reports' own with `reports`. */
export function testSecurityAi(ai: AiInput, reports: boolean): Promise<Assessment> {
  return invoke<Assessment>("test_security_ai", { ai, reports });
}

/** The newest ended incidents with pictures, newest first. */
export function pastIncidents(): Promise<PastIncident[]> {
  return invoke<PastIncident[]>("security_past_incidents");
}

/** Asks the AI about a saved incident again, from outside the wall. It sends no messages. */
export function trySecurityIncident(id: string, ai: AiInput, instructions: string, normal: string): Promise<Assessment> {
  return invoke<Assessment>("try_security_incident", { id, ai, instructions, normal });
}

/** Every saved report, newest first. */
export function securityReports(): Promise<ReportItem[]> {
  return invoke<ReportItem[]>("security_reports");
}

/** One report as an HTML page that needs nothing else. */
export function securityReport(id: string): Promise<string> {
  return invoke<string>("security_report", { id });
}

/** Saves a report as an HTML file in the Downloads folder, giving back where. */
export function exportSecurityReport(id: string): Promise<string> {
  return invoke<string>("export_security_report", { id });
}

/** Deletes a report with its incident and pictures. */
export function deleteSecurityReport(id: string): Promise<void> {
  return invoke<void>("delete_security_report", { id });
}

/** Asks the service for a report on the last `minutes` of the chosen cameras. */
export function analyseRecentEvents(target: string, minutes: number): Promise<void> {
  return invoke<void>("analyse_recent_events", { target, minutes });
}

/** Sends a test email from outside the wall. A null password uses the saved one. */
export function testSecurityMail(mail: MailInput): Promise<void> {
  return invoke<void>("test_security_mail", { mail });
}

/** Has the AI write a saved report again, from outside the wall, giving it back as HTML. A null `reportAi` uses `ai`. */
export function trySecurityReport(id: string, ai: AiInput, reportAi: AiInput | null, instructions: string, normal: string): Promise<string> {
  return invoke<string>("try_security_report", { id, ai, reportAi, instructions, normal });
}

/** Whether the server at `url` is the computer Ruru runs on. */
export function onThisComputer(url: string): Promise<boolean> {
  return invoke<boolean>("security_on_this_computer", { url });
}

/** Mirrors `Verdict` in src-tauri/src/security.rs: what the owner answered to an incident. */
export type Verdict = "confirmed" | "dismissed";

/** Mirrors `Doing` in src-tauri/src/security.rs: what Ruru is doing about an incident now. */
export interface Doing {
  what: "pictures" | "looking" | "events" | "writing";
  /** When it began. */
  since: number;
  /** How many pictures the AI is looking at. */
  pictures: number;
}

/** Mirrors `IncidentItem` in src-tauri/src/security.rs: an incident in the browser's list, or a report on recent events. */
export interface IncidentItem {
  id: string;
  title: string;
  /** In Unix seconds, like every time here. */
  started: number;
  /** Null while it is open. */
  ended: number | null;
  /** It is a report asked for with **Analyse recent events**. */
  recent: boolean;
  cameras: string[];
  /** Null for **Not assessed**. */
  threat: Assessment["threat"];
  /** The token of the picture that shows it best. */
  picture: string | null;
  summary: string;
  /** The owner's last answer. */
  response: Verdict | null;
  /** Null when nothing is under way. */
  doing: Doing | null;
}

/** Mirrors `IncidentPicture` in src-tauri/src/security.rs. */
export interface IncidentPicture {
  token: string;
  camera: string;
  at: number;
}

/** Mirrors `IncidentEvent` in src-tauri/src/security.rs. Its camera and start name its clip. */
export interface IncidentEvent {
  at: number;
  until: number | null;
  /** Empty for a request, which has no clip. */
  camera: string;
  what: string;
}

/** Mirrors `IncidentAssessment` in src-tauri/src/security.rs. */
export interface IncidentAssessment extends Assessment {
  /** The tokens of the pictures the AI was shown. */
  pictures: string[];
}

/** Mirrors `IncidentResponse` in src-tauri/src/security.rs. */
export interface IncidentResponse {
  response: Verdict;
  at: number;
}

/** Mirrors `Cite` in src-tauri/src/security.rs: a picture's token or an event's place. */
export type Cite = { picture: string } | { event: number };

/** Mirrors `Statement` in src-tauri/src/security.rs. */
export interface Statement {
  text: string;
  cites: Cite[];
}

/** Mirrors `IncidentReport` in src-tauri/src/security.rs. One being written has the sentences finished so far. */
export interface IncidentReport {
  /** It is done, assessed or not. */
  finished: boolean;
  threat: Assessment["threat"];
  confidence: Assessment["confidence"];
  summary: Statement[];
  observations: Statement[];
  conclusions: Statement[];
  uncertainties: string[];
  /** Why it was not assessed. */
  why: string;
  model: string;
}

/** Mirrors `IncidentDetail` in src-tauri/src/security.rs: one incident in depth. */
export interface IncidentDetail extends IncidentItem {
  /** Oldest first. */
  pictures: IncidentPicture[];
  events: IncidentEvent[];
  assessments: IncidentAssessment[];
  responses: IncidentResponse[];
  /** Null while the incident is open. */
  report: IncidentReport | null;
}

/** Every saved incident, newest first. Only in a browser, like the next two. */
export function securityIncidents(): Promise<IncidentItem[]> {
  return invoke<IncidentItem[]>("security_incidents");
}

export function securityIncident(id: string): Promise<IncidentDetail> {
  return invoke<IncidentDetail>("security_incident", { id });
}

/** Saves the owner's answer. Resolves to the incident with it. */
export function respondToIncident(id: string, response: Verdict): Promise<IncidentDetail> {
  return invoke<IncidentDetail>("respond_to_incident", { id, response });
}
