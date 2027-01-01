import { useState } from "react";
import { DEFAULT_DYNAMIC_WALL, getSettings, saveDynamicWall, saveWallOptions, type DynamicWall, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { ACTIVITY_STYLES } from "../wall/activity";
import type { WallSize } from "../wall/dynamic";
import DynamicWallPreview from "./DynamicWallPreview";
import { same, useEdits } from "./edits";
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

interface Draft extends Pick<WallOptions, "activity" | "activityStyle" | "mainWhenEnlarged" | "streamInfo" | "dynamicWall"> {
  slots: { first: string; second: string };
  priority: string[];
  ignored: string[];
}

const slotsOf = ({ heroSlots: [first = "", second = ""] }: DynamicWall) => ({ first, second });

const draftOf = ({ activity, activityStyle, mainWhenEnlarged, streamInfo, dynamicWall }: WallOptions, dynamic: DynamicWall): Draft => ({
  activity,
  activityStyle,
  mainWhenEnlarged,
  streamInfo,
  dynamicWall,
  slots: slotsOf(dynamic),
  priority: dynamic.priorityCameras,
  ignored: dynamic.ignoredObjects,
});

export default function AppearancePage({ wall, mqttEnabled, server: shownServer, dynamic, cameras, objects, layout, wallSize, onSaved, onDynamicSaved, onClose, onDiscard, remote = false }: AppearancePageProps) {
  const edits = useEdits(draftOf(wall, dynamic));
  const { activity, activityStyle, mainWhenEnlarged, streamInfo, dynamicWall, slots, priority, ignored } = edits.draft;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState(shownServer);
  if (server !== shownServer) {
    setServer(shownServer);
    edits.change((now) => ({ ...now, slots: edits.from.slots, priority: edits.from.priority, ignored: edits.from.ignored }));
  }
  const offerChoices = server !== null && cameras.length > 0;
  const outcome = ({ slots, priority, ignored, ...looks }: Draft, before: WallOptions, choices: DynamicWall) => {
    const slotsShown = offerChoices && looks.dynamicWall;
    const heroSlots = !slotsShown ? choices.heroSlots : slots.first && slots.second ? [slots.first, slots.second] : [];
    const slotsChanged = slotsShown && !same(slots, slotsOf(choices));
    const chosen = server !== null && (slotsChanged || !same(priority, choices.priorityCameras) || !same(ignored, choices.ignoredObjects));
    return {
      options: { ...before, ...looks },
      dynamic: { heroSlots, priorityCameras: priority, ignoredObjects: ignored },
      dynamicChanged: looks.dynamicWall !== before.dynamicWall || chosen,
    };
  };
  const shown = outcome(edits.draft, wall, dynamic);
  const { heroSlots } = shown.dynamic;
  const slotsShown = offerChoices && dynamicWall;
  const slotsValid = !slotsShown || (slots.first === slots.second ? slots.first === "" : slots.first !== "" && slots.second !== "");
  const changed = shown.dynamicChanged || !same(shown.options, wall);
  const slotChoices = [...cameras, ...[slots.first, slots.second].filter((slot) => slot && !cameras.includes(slot))];
  const objectChoices = [...objects, ...ignored.filter((label) => !objects.includes(label))];
  const edit = (next: Partial<Draft>) => {
    setError(null);
    edits.change(next);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const newest = await getSettings();
      const choices = (server && newest.dynamicWalls[server]) || DEFAULT_DYNAMIC_WALL;
      const { options, dynamic, dynamicChanged } = outcome(edits.onto(draftOf(newest.wall, choices)).draft, newest.wall, choices);
      if (dynamicChanged) onDynamicSaved(await saveDynamicWall(options, server, dynamic));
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
          onChange={(next) => edit({ activity: next })}
        />
        <SelectRow
          id="activity-style"
          label="Activity style"
          hint={ACTIVITY_STYLES.find((choice) => choice.value === activityStyle)?.hint}
          value={activityStyle}
          options={ACTIVITY_STYLES.map(({ value, title }) => ({ value, label: title }))}
          disabled={!activity}
          onChange={(next) => edit({ activityStyle: next })}
        />
      </Group>
      <Group title="Tile details">
        <SwitchRow id="main-when-enlarged" label="Use main stream for enlarged cameras" hint="A sharper picture while a camera is shown large." checked={mainWhenEnlarged} onChange={(next) => edit({ mainWhenEnlarged: next })} />
        <SwitchRow id="show-stream-info" label="Show stream info" hint="Show the stream, playback method and resolution on each tile." checked={streamInfo} onChange={(next) => edit({ streamInfo: next })} />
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
          onChange={(next) => edit({ dynamicWall: next })}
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
              value={slots.first}
              options={slotOptions}
              onChange={(first) => edit({ slots: { ...slots, first } })}
            />
            <SelectRow
              id="hero-slot-1"
              label="Second hero slot"
              value={slots.second}
              options={slotOptions}
              wrong={slotsValid ? null : "Pick two different cameras, or leave both on Automatic."}
              onChange={(second) => edit({ slots: { ...slots, second } })}
            />
            {objectChoices.length > 0 && (
              <Ticks
                label="Hero objects"
                hint="What makes a camera large. Untick a dog, say, to leave its cameras where they are."
                ticks={objectChoices.map((label) => ({ value: label, label: cameraLabel(label) }))}
                chosen={objectChoices.filter((label) => !ignored.includes(label))}
                onToggle={(label, on) => edit({ ignored: toggled(ignored, label, !on) })}
              />
            )}
            <Ticks
              label="Priority cameras"
              hint="With a person in view, one of these fills the wall until they leave. Esc goes back."
              ticks={cameras.map((camera) => ({ value: camera, label: cameraLabel(camera) }))}
              chosen={priority}
              onToggle={(camera, on) => edit({ priority: toggled(priority, camera, on) })}
            />
          </>
        )}
      </Group>
    </SettingsForm>
  );
}
