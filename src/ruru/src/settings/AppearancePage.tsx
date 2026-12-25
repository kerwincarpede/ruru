import { useState } from "react";
import { saveDynamicWall, saveWallOptions, type DynamicWall, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { ACTIVITY_STYLES } from "../wall/activity";
import type { WallSize } from "../wall/dynamic";
import DynamicWallPreview from "./DynamicWallPreview";
import { Group, Row, SelectRow, SwitchRow, Ticks } from "./rows";
import toggled from "./toggled";
import { message } from "./securityText";
import SettingsForm from "./SettingsForm";

interface AppearancePageProps {
  wall: WallOptions;
  mqttEnabled: boolean;
  server: string | null;
  dynamic: DynamicWall;
  cameras: string[];
  objects: string[];
  layout: SavedLayout | undefined;
  wallSize: WallSize;
  onSaved: (options: WallOptions) => void;
  onDynamicSaved: (settings: Settings) => void;
  onClose?: () => void;
  onDiscard?: () => void;
  remote?: boolean;
}

const sameCameras = (a: string[], b: string[]) => a.length === b.length && a.every((camera) => b.includes(camera));

export default function AppearancePage({ wall, mqttEnabled, server, dynamic, cameras, objects, layout, wallSize, onSaved, onDynamicSaved, onClose, onDiscard, remote = false }: AppearancePageProps) {
  const [activity, setActivity] = useState(wall.activity);
  const [activityStyle, setActivityStyle] = useState(wall.activityStyle);
  const [mainWhenEnlarged, setMainWhenEnlarged] = useState(wall.mainWhenEnlarged);
  const [streamInfo, setStreamInfo] = useState(wall.streamInfo);
  const [dynamicWallPick, setDynamicWallPick] = useState<boolean | null>(null);
  const dynamicWall = dynamicWallPick ?? wall.dynamicWall;
  const [slots, setSlots] = useState<[string, string]>([dynamic.heroSlots[0] ?? "", dynamic.heroSlots[1] ?? ""]);
  const [priority, setPriority] = useState(dynamic.priorityCameras);
  const [ignored, setIgnored] = useState(dynamic.ignoredObjects);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offerChoices = server !== null && cameras.length > 0;
  const slotsShown = offerChoices && dynamicWall;
  const slotsValid = !slotsShown || (slots[0] === slots[1] ? slots[0] === "" : slots[0] !== "" && slots[1] !== "");
  const heroSlots = slotsShown ? (slots[0] && slots[1] ? [...slots] : []) : dynamic.heroSlots;
  const slotsChanged = slotsShown && (slots[0] !== (dynamic.heroSlots[0] ?? "") || slots[1] !== (dynamic.heroSlots[1] ?? ""));
  const dynamicChanged = dynamicWall !== wall.dynamicWall || (server !== null && (slotsChanged || !sameCameras(priority, dynamic.priorityCameras) || !sameCameras(ignored, dynamic.ignoredObjects)));
  const changed = activity !== wall.activity || activityStyle !== wall.activityStyle || streamInfo !== wall.streamInfo || mainWhenEnlarged !== wall.mainWhenEnlarged || dynamicChanged;
  const slotChoices = [...cameras, ...slots.filter((slot) => slot && !cameras.includes(slot))];
  const objectChoices = [...objects, ...ignored.filter((label) => !objects.includes(label))];
  const edit = <T,>(apply: (next: T) => void) => (next: T) => {
    setError(null);
    apply(next);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const options = { ...wall, activity, activityStyle, streamInfo, mainWhenEnlarged, dynamicWall };
    try {
      if (dynamicChanged) onDynamicSaved(await saveDynamicWall(options, server, { heroSlots, priorityCameras: priority, ignoredObjects: ignored }));
      else {
        await saveWallOptions(options);
        onSaved(options);
      }
      onClose?.();
    } catch (error) {
      setError(message(error));
      setSaving(false);
    }
  };

  const source = !mqttEnabled && " Connect to Home Assistant to receive activity from Frigate.";
  const slotOptions = [{ value: "", label: "Automatic" }, ...slotChoices.map((camera) => ({ value: camera, label: cameraLabel(camera) }))];
  return (
    <SettingsForm onSave={() => void save()} unsaved={changed} error={error} saving={saving} disabled={!changed || !slotsValid} remote={remote} onClose={onClose} onDiscard={onDiscard}>
      <Group title="Activity">
        <SwitchRow
          id="show-activity"
          label="Show activity"
          hint={
            <>
              Mark tiles when Frigate detects motion, objects or alerts.
              {source}
            </>
          }
          checked={activity}
          onChange={edit(setActivity)}
        />
        <SelectRow
          id="activity-style"
          label="Activity style"
          hint={ACTIVITY_STYLES.find((choice) => choice.value === activityStyle)?.hint}
          value={activityStyle}
          options={ACTIVITY_STYLES.map(({ value, title }) => ({ value, label: title }))}
          disabled={!activity}
          onChange={edit(setActivityStyle)}
        />
      </Group>
      <Group title="Tile details">
        <SwitchRow id="main-when-enlarged" label="Use main stream for enlarged cameras" hint="A sharper picture while a camera is shown large." checked={mainWhenEnlarged} onChange={edit(setMainWhenEnlarged)} />
        <SwitchRow id="show-stream-info" label="Show stream info" hint="Show the stream, playback method and resolution on each tile." checked={streamInfo} onChange={edit(setStreamInfo)} />
      </Group>
      <Group title="Dynamic wall" about={dynamicWall && !offerChoices && "Connect to Frigate to choose hero slots and priority cameras for its wall."}>
        <SwitchRow
          id="dynamic-wall"
          label="Dynamic wall"
          hint={
            <>
              While Frigate sees something, shows up to two of those cameras large. Your layout comes back afterwards.
              {source}
            </>
          }
          checked={dynamicWall}
          onChange={edit((next: boolean) => setDynamicWallPick(next === wall.dynamicWall ? null : next))}
        />
        {offerChoices && dynamicWall && (
          <>
            <Row stacked>
              <DynamicWallPreview cameras={cameras} layout={layout} heroSlots={heroSlots} priority={priority} size={wallSize} />
            </Row>
            <SelectRow
              id="hero-slot-0"
              label="First hero slot"
              hint="Automatic puts active cameras in a row above the others. Or pick two tiles of your layout for them to swap places with."
              value={slots[0]}
              options={slotOptions}
              onChange={edit((slot: string) => setSlots((now) => [slot, now[1]]))}
            />
            <SelectRow
              id="hero-slot-1"
              label="Second hero slot"
              value={slots[1]}
              options={slotOptions}
              wrong={slotsValid ? null : "Pick two different cameras, or leave both on Automatic."}
              onChange={edit((slot: string) => setSlots((now) => [now[0], slot]))}
            />
            {objectChoices.length > 0 && (
              <Ticks
                label="Hero objects"
                hint="What makes a camera large. Untick a dog, say, to leave its cameras where they are."
                ticks={objectChoices.map((label) => ({ value: label, label: cameraLabel(label) }))}
                chosen={objectChoices.filter((label) => !ignored.includes(label))}
                onToggle={(label, on) => {
                  setError(null);
                  setIgnored((now) => toggled(now, label, !on));
                }}
              />
            )}
            <Ticks
              label="Priority cameras"
              hint="With a person in view, one of these fills the wall until they leave. Esc goes back."
              ticks={cameras.map((camera) => ({ value: camera, label: cameraLabel(camera) }))}
              chosen={priority}
              onToggle={(camera, on) => {
                setError(null);
                setPriority((now) => toggled(now, camera, on));
              }}
            />
          </>
        )}
      </Group>
    </SettingsForm>
  );
}
