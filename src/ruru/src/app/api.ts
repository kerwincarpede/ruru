import { listen } from "@tauri-apps/api/event";
import { invoke, invokeKept } from "./bridge";
import type { Camera, FrigateStatus } from "./frigate";

export interface AppInfo {
  name: string;
  version: string;
  securityAgent: boolean;
}

export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export function decoderCommand(): Promise<string | null> {
  return invoke<string | null>("decoder_command");
}

export interface TilePlacement {
  camera: string;
  x: number;
  y: number;
  w: number;
  h: number;
  stream?: "main" | "sub";
}

export interface SavedLayout {
  tiles: TilePlacement[];
  hidden: string[];
}

export interface WallOptions {
  lockRatio: boolean;
  fitToWindow: boolean;
  mainWhenEnlarged: boolean;
  streamInfo: boolean;
  activity: boolean;
  activityStyle: ActivityStyle;
  dynamicWall: boolean;
}

export interface DynamicWall {
  heroSlots: string[];
  priorityCameras: string[];
  ignoredObjects: string[];
}

export const DEFAULT_DYNAMIC_WALL: DynamicWall = { heroSlots: [], priorityCameras: [], ignoredObjects: [] };

export type ActivityStyle = "ring" | "outline" | "corners" | "strip" | "caption";

export const DEFAULT_WALL_OPTIONS: WallOptions = { lockRatio: true, fitToWindow: true, streamInfo: false, activity: true, activityStyle: "ring", mainWhenEnlarged: true, dynamicWall: false };

export type UpdateChannel = "stable" | "edge";

export type PasswordStorage = "none" | "keychain" | "file";

export interface MqttSettings {
  enabled: boolean;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  discoveryPrefix: string;
  frigatePrefix: string;
  deviceId: string;
  passwordStorage: PasswordStorage;
}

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

export interface Settings {
  frigateUrl: string | null;
  fullScreen: boolean;
  wall: WallOptions;
  updateChannel: UpdateChannel;
  mqtt: MqttSettings;
  autoUpdate: boolean;
  layouts: Record<string, SavedLayout>;
  dynamicWalls: Record<string, DynamicWall>;
}

export function getSettings(): Promise<Settings> {
  return invokeKept<Settings>("get_settings");
}

export function startOverSettings(): Promise<Settings> {
  return invoke<Settings>("start_over_settings");
}

export function saveFrigateUrl(url: string): Promise<Settings> {
  return invoke<Settings>("save_frigate_url", { url });
}

export function setUpdateChannel(channel: UpdateChannel): Promise<Settings> {
  return invoke<Settings>("set_update_channel", { channel });
}

export function setAutoUpdate(enabled: boolean): Promise<Settings> {
  return invoke<Settings>("set_auto_update", { enabled });
}

export function setFullScreen(fullScreen: boolean): Promise<void> {
  return invoke<void>("set_full_screen", { fullScreen });
}

export function saveLayout(server: string, layout: SavedLayout): Promise<void> {
  return invoke<void>("save_layout", { server, layout });
}

export interface LayoutAnswer {
  saved: boolean;
  settings: Settings;
}

export function replaceLayout(server: string, before: SavedLayout | null, layout: SavedLayout): Promise<LayoutAnswer> {
  return invoke<LayoutAnswer>("replace_layout", { server, before, layout });
}

export function saveWallOptions(options: WallOptions): Promise<void> {
  return invoke<void>("save_wall_options", { options });
}

export function saveDynamicWall(options: WallOptions, server: string | null, dynamic: DynamicWall): Promise<Settings> {
  return invoke<Settings>("save_dynamic_wall", { options, server, dynamic });
}

export async function onFullScreenChanged(handler: (fullScreen: boolean) => void): Promise<() => void> {
  try {
    return await listen<boolean>("full-screen-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

export async function onOpenSettings(handler: () => void): Promise<() => void> {
  try {
    return await listen("open-settings", handler);
  } catch {
    return () => {};
  }
}

export async function onSettingsChanged(handler: (settings: Settings) => void): Promise<() => void> {
  try {
    return await listen<Settings>("settings-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

export interface LayoutChange {
  server: string;
  layout: SavedLayout;
}

export async function onLayoutChanged(handler: (change: LayoutChange) => void): Promise<() => void> {
  try {
    return await listen<LayoutChange>("layout-changed", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

export interface WallHealth {
  reported: boolean;
  cameras: number;
  shown: boolean;
  streams: boolean;
  problems: string[];
  recovered: Recovered[];
}

export interface Recovered {
  camera: string;
  at: number[];
}

export interface AgentHealth {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  analysis: boolean;
  message: string | null;
}

export interface HouseState {
  alarm: { state: string; since: number } | null;
  doors: { name: string; open: boolean | null; since: number }[];
}

export interface RuruStatus {
  version: string;
  up: number;
  wall: WallHealth;
  homeAssistant: boolean | null;
  agent: AgentHealth | null;
  house: HouseState | null;
}

export function ruruStatus(): Promise<RuruStatus> {
  return invoke<RuruStatus>("ruru_status");
}

export interface RemoteAccess {
  enabled: boolean;
  address: string;
  port: number;
  proxy: string;
  passwordSet: boolean;
  running: boolean;
  error: string | null;
  certificate: string | null;
  certificatePath: string | null;
  certificateName: string;
}

export interface RemoteAccessInput {
  enabled: boolean;
  address: string;
  port: number;
  proxy: string;
  password: string | null;
}

export function remoteAccess(): Promise<RemoteAccess> {
  return invoke<RemoteAccess>("remote_access");
}

export function saveRemoteAccess(input: RemoteAccessInput, password?: string): Promise<RemoteAccess> {
  return invoke<RemoteAccess>("save_remote_access", { input }, password);
}

export type PersonAccess = "admin" | "incidents";

export interface Device {
  id: string;
  name: string;
  current: boolean;
  lastUsed: number;
  until: number;
}

export interface Person {
  id: string;
  name: string;
  access: PersonAccess;
  owner: boolean;
  gotifyUrl: string;
  gotifyTokenSaved: boolean;
  gotifyError: string | null;
  devices: Device[];
}

export interface People {
  remote: boolean;
  alerts: boolean;
  problem?: string | null;
  people: Person[];
}

export interface GotifyInput {
  url: string;
  token: string | null;
}

export interface PersonInput {
  id: string | null;
  name: string;
  access: PersonAccess;
  gotify: GotifyInput | null;
}

export interface DeviceLink {
  link: string;
  until: number;
}

export function people(): Promise<People> {
  return invoke<People>("people");
}

export function savePerson(input: PersonInput, password?: string): Promise<People> {
  return invoke<People>("save_person", { input }, password);
}

export function removePerson(id: string, password?: string): Promise<People> {
  return invoke<People>("remove_person", { id }, password);
}

export function addDevice(person: string, password?: string): Promise<DeviceLink> {
  return invoke<DeviceLink>("add_device", { person }, password);
}

export function testPersonGotify(id: string | null, gotify: GotifyInput): Promise<void> {
  return invoke<void>("test_person_gotify", { id, gotify });
}

export function signOutDevice(id: string): Promise<People> {
  return invoke<People>("sign_out_device", { id });
}

export function testFrigate(url: string): Promise<FrigateStatus> {
  return invoke<FrigateStatus>("test_frigate", { url });
}

export function frigateCameras(url: string): Promise<Camera[]> {
  return invoke<Camera[]>("frigate_cameras", { url });
}

export type MqttInput = Omit<MqttSettings, "deviceId" | "passwordStorage">;

export function testMqtt(input: MqttInput, password: string | null): Promise<void> {
  return invoke<void>("test_mqtt", { input, password });
}

export function saveMqtt(input: MqttInput, password: string | null): Promise<Settings> {
  return invoke<Settings>("save_mqtt", { input, password });
}

export interface WallReport {
  maximised: string | null;
  fullScreen: boolean;
  windowShown: boolean;
  streams: boolean;
  dynamicWall: boolean;
  cameras: string[];
}

export function reportWallState(report: WallReport): Promise<void> {
  return invoke<void>("report_wall_state", { report });
}

export type ReviewStatus = "none" | "detection" | "alert";

export interface CameraActivity {
  motion: boolean;
  objects: Record<string, number>;
  review: ReviewStatus;
}

export type Activity = Record<string, CameraActivity>;

export function cameraActivity(): Promise<Activity> {
  return invoke<Activity>("camera_activity");
}

export async function onCameraActivity(handler: (activity: Activity) => void): Promise<() => void> {
  try {
    return await listen<Activity>("camera-activity", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

export async function onActivityLost(handler: () => void): Promise<() => void> {
  try {
    return await listen("camera-activity-lost", handler);
  } catch {
    return () => {};
  }
}

export function reportTileProblem(camera: string, problem: boolean, playing: boolean): Promise<void> {
  return invoke<void>("report_tile_problem", { camera, problem, playing });
}

export interface StreamPlayback {
  connections: number;
  pauses: number;
  skips: number;
  arrived: number;
  presented: number;
  dropped: number;
  lagS: number;
  lagFrames: number;
  targetS: number;
}

export function reportPlayback(streams: StreamPlayback[]): Promise<void> {
  return invoke<void>("report_playback", { streams });
}

export type WallCommand =
  | { kind: "maximise"; camera: string }
  | { kind: "restore" }
  | { kind: "fullScreen"; on: boolean }
  | { kind: "streams"; on: boolean }
  | { kind: "dynamicWall"; on: boolean };

export async function onWallCommand(handler: (command: WallCommand) => void): Promise<() => void> {
  try {
    return await listen<WallCommand>("wall-command", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

export interface HostControlsCredentials {
  shared: boolean;
  username: string;
  password: string;
}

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

export function testHostControls(credentials: HostControlsCredentials): Promise<void> {
  return invoke<void>("test_host_controls", { credentials });
}

export function enableHostControls(credentials: HostControlsCredentials, consent: boolean): Promise<void> {
  return invoke<void>("enable_host_controls", { credentials, consent });
}

export function disableHostControls(): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("disable_host_controls");
}

export function setHostReboot(enabled: boolean): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("set_host_reboot", { enabled });
}

export function authoriseHostReboot(): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("authorise_host_reboot");
}

export function approveHostReboot(administratorPassword: string, password: string): Promise<HostControlsStatus> {
  return invoke<HostControlsStatus>("approve_host_reboot", { administratorPassword }, password);
}

export type AiProvider = "none" | "ollama" | "openrouter" | "openai" | "claude-code";

export interface AiInput {
  provider: AiProvider;
  model: string;
  url: string;
  key: string | null;
}

export type SeenAnswer = "yes" | "no" | "unclear";
export type SeenPlace = "on_property" | "entering" | "at_gate" | "outside" | "unclear" | "nowhere";

export interface Sighting {
  person: SeenAnswer;
  person_where: SeenPlace;
  vehicle: SeenAnswer;
  vehicle_where: SeenPlace;
  vehicle_moving: SeenAnswer;
}

export interface HomeEntity {
  id: string;
  name: string;
}

export interface HomeInput {
  url: string;
  token: string | null;
  entities: string[];
  alarm: string;
  cameras: string[];
}

export interface HomeSettings {
  url: string;
  tokenSaved: boolean;
  entities: string[];
  alarm: string;
  cameras: string[];
  checks: number;
  checkLimit: number;
}

export interface Assessment {
  at: number;
  threat: "none" | "low" | "medium" | "high" | null;
  confidence: "low" | "medium" | "high" | null;
  title?: string;
  seen: string;
  why: string;
  model: string;
  sighting?: Sighting;
}

export interface PastIncident {
  id: string;
  started: number;
  title: string;
  saved: Assessment | null;
}

export type MailSecurity = "tls" | "starttls" | "none";

export interface MailInput {
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  password: string | null;
  from: string;
  to: string;
}

export interface ReportInput {
  ai: AiInput | null;
  instructions: string;
  gotify: boolean;
  homeAssistant: boolean;
  email: boolean;
  mail: MailInput;
  keepDays: number;
  reviewer: string;
}

export interface ReportSettings {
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
  mailPort: number;
  mailSecurity: MailSecurity;
  mailUsername: string;
  mailPasswordSaved: boolean;
  mailFrom: string;
  mailTo: string;
  keepDays: number;
  reviewer: string;
  defaultReviewer: string;
  targets: string[];
  target: string;
  minutes: number;
}

export interface ReportItem {
  id: string;
  title: string;
  created: number;
  finished: boolean;
  threat: Assessment["threat"];
}

export interface SecurityAgent {
  supported: boolean;
  enabled: boolean;
  running: boolean;
  connected: boolean;
  message: string | null;
  analysis: boolean;
  cameras: string[];
  gone: string[];
  alerts: boolean;
  detections: boolean;
  before: number;
  linkAddress: string;
  aiProvider: AiProvider;
  aiModel: string;
  aiUrl: string;
  aiKeySaved: boolean;
  instructions: string;
  defaultInstructions: string;
  normal: string;
  defaultNormal: string;
  assessments: number;
  assessmentLimit: number;
  report: ReportSettings;
  home: HomeSettings;
}

export interface SecurityInput {
  enabled: boolean;
  analysis: boolean | null;
  cameras: string[];
  alerts: boolean;
  detections: boolean;
  before: number;
  linkAddress: string;
  ai: AiInput;
  instructions: string;
  normal: string;
  report: ReportInput;
  home: HomeInput;
}

export function securityAgent(): Promise<SecurityAgent> {
  return invoke<SecurityAgent>("security_agent");
}

export function saveSecurityAgent(input: SecurityInput): Promise<SecurityAgent> {
  return invoke<SecurityAgent>("save_security_agent", { input });
}

export function testSecurityAi(ai: AiInput, reports: boolean): Promise<Assessment> {
  return invoke<Assessment>("test_security_ai", { ai, reports });
}

export function pastIncidents(): Promise<PastIncident[]> {
  return invoke<PastIncident[]>("security_past_incidents");
}

export function trySecurityIncident(id: string, ai: AiInput, instructions: string, normal: string): Promise<Assessment> {
  return invoke<Assessment>("try_security_incident", { id, ai, instructions, normal });
}

export function securityReports(): Promise<ReportItem[]> {
  return invoke<ReportItem[]>("security_reports");
}

export function securityReport(id: string): Promise<string> {
  return invoke<string>("security_report", { id });
}

export function exportSecurityReport(id: string): Promise<string> {
  return invoke<string>("export_security_report", { id });
}

export function deleteSecurityReport(id: string): Promise<void> {
  return invoke<void>("delete_security_report", { id });
}

export function analyseRecentEvents(target: string, minutes: number): Promise<void> {
  return invoke<void>("analyse_recent_events", { target, minutes });
}

export function testSecurityHome(home: HomeInput): Promise<HomeEntity[]> {
  return invoke<HomeEntity[]>("test_security_home", { home });
}

export function testSecurityMail(mail: MailInput): Promise<void> {
  return invoke<void>("test_security_mail", { mail });
}

export function trySecurityReport(id: string, ai: AiInput, reportAi: AiInput | null, reviewer: string, instructions: string, normal: string): Promise<string> {
  return invoke<string>("try_security_report", { id, ai, reportAi, reviewer, instructions, normal });
}

export function onThisComputer(url: string): Promise<boolean> {
  return invoke<boolean>("security_on_this_computer", { url });
}

export type Verdict = "confirmed" | "dismissed";

export interface Doing {
  what: "pictures" | "looking" | "events" | "writing" | "checking";
  since: number;
  pictures: number;
}

export interface IncidentAlarm {
  at: number;
  mode: "off" | "home" | "away" | "night" | "vacation" | "custom" | null;
  sensors: { name: string; at: number }[] | null;
}

export interface StartedBy {
  kind: "alarm" | "camera" | "request" | "recent";
  camera: string | null;
  mode: IncidentAlarm["mode"];
  sensors: IncidentAlarm["sensors"];
  what?: string | null;
}

export interface IncidentItem {
  id: string;
  title: string;
  started: number;
  ended: number | null;
  recent: boolean;
  cameras: string[];
  threat: Assessment["threat"];
  picture: string | null;
  summary: string;
  response: Verdict | null;
  doing: Doing | null;
  startedBy: StartedBy;
  alarms: IncidentAlarm[];
  moments: { camera: string; at: number }[];
}

export interface IncidentPicture {
  token: string;
  camera: string;
  at: number;
}

export interface IncidentEvent {
  at: number;
  until: number | null;
  camera: string;
  what: string;
}

export interface IncidentAssessment extends Assessment {
  pictures: string[];
}

export interface IncidentResponse {
  response: Verdict;
  at: number;
  by: string | null;
}

export type Cite = { picture: string } | { event: number };

export interface Statement {
  text: string;
  cites: Cite[];
}

export interface DiagramPlace {
  name: string;
  kind: "outside" | "gate" | "open" | "building";
  column: number;
  row: number;
}

export interface DiagramActor {
  name: string;
  picture: string | null;
}

export interface DiagramStep {
  at: number;
  actor: number | null;
  place: number;
  text: string;
  seen: boolean;
  cites: Cite[];
}

export interface Diagram {
  places: DiagramPlace[];
  actors: DiagramActor[];
  steps: DiagramStep[];
}

export interface IncidentReport {
  finished: boolean;
  threat: Assessment["threat"];
  confidence: Assessment["confidence"];
  summary: Statement[];
  observations: Statement[];
  conclusions: Statement[];
  uncertainties: string[];
  diagram: Diagram | null;
  why: string;
  model: string;
  reviewer: string;
  corrected: string;
}

export interface FootagePiece {
  camera: string;
  from: number;
  to: number;
  at: number;
  tracked: [number, number][] | null;
}

export interface Footage {
  number: number;
  length: number;
  pieces: FootagePiece[];
  triggers: number[];
  more: boolean;
  cut: boolean;
  missing: boolean;
}

export interface IncidentDetail extends IncidentItem {
  pictures: IncidentPicture[];
  events: IncidentEvent[];
  assessments: IncidentAssessment[];
  responses: IncidentResponse[];
  report: IncidentReport | null;
  footage: Footage | null;
  video: Video | null;
  edit: AiCut | null;
}

export interface Scene {
  cameras: string[];
  from: number;
  to: number;
  why: string;
}

export interface AiCut {
  at: number;
  model: string;
  scenes: Scene[];
}

export type Video = "making" | "partial" | "gone" | "failed" | "kept";

export function securityIncidents(): Promise<IncidentItem[]> {
  return invokeKept<IncidentItem[]>("security_incidents");
}

export function securityIncident(id: string): Promise<IncidentDetail> {
  return invokeKept<IncidentDetail>("security_incident", { id });
}

export function makeIncidentVideo(id: string): Promise<IncidentDetail> {
  return invoke<IncidentDetail>("make_incident_video", { id });
}

export function editIncidentVideo(id: string): Promise<IncidentDetail> {
  return invoke<IncidentDetail>("edit_incident_video", { id });
}

export interface IncidentCost {
  recorded: boolean;
  cost: number | null;
  tokens: number;
  atLeast: boolean;
  questions: number;
}

export function incidentCost(id: string): Promise<IncidentCost> {
  return invoke<IncidentCost>("incident_cost", { id });
}

export function respondToIncident(id: string, response: Verdict): Promise<IncidentDetail> {
  return invoke<IncidentDetail>("respond_to_incident", { id, response });
}
