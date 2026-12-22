import { useState, type FormEvent } from "react";
import { saveDynamicWall, saveWallOptions, type ActivityStyle, type DynamicWall, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { ACTIVITY_STYLES } from "../wall/activity";
import type { WallSize } from "../wall/dynamic";
import DynamicWallPreview from "./DynamicWallPreview";
import SaveBar from "./SaveBar";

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
  remote?: boolean;
}

const sameCameras = (a: string[], b: string[]) => a.length === b.length && a.every((camera) => b.includes(camera));

export default function AppearancePage({ wall, mqttEnabled, server, dynamic, cameras, objects, layout, wallSize, onSaved, onDynamicSaved, onClose, remote = false }: AppearancePageProps) {
  const [Title, Section] = remote ? (["h1", "h2"] as const) : (["h3", "h4"] as const);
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
  const slotsValid = slots[0] === slots[1] ? slots[0] === "" : slots[0] !== "" && slots[1] !== "";
  const heroSlots = slots[0] && slots[1] ? [...slots] : [];
  const dynamicChanged = dynamicWall !== wall.dynamicWall || (server !== null && (heroSlots.join("\n") !== dynamic.heroSlots.join("\n") || !sameCameras(priority, dynamic.priorityCameras) || !sameCameras(ignored, dynamic.ignoredObjects)));
  const changed = activity !== wall.activity || activityStyle !== wall.activityStyle || streamInfo !== wall.streamInfo || mainWhenEnlarged !== wall.mainWhenEnlarged || dynamicChanged;
  const offerChoices = server !== null && cameras.length > 0;
  const slotChoices = [...cameras, ...slots.filter((slot) => slot && !cameras.includes(slot))];
  const objectChoices = [...objects, ...ignored.filter((label) => !objects.includes(label))];

  const save = async (event: FormEvent) => {
    event.preventDefault();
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
      setError(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  };

  return (
    <form className="settings-body" onSubmit={save}>
      <Title className="settings-title">Appearance</Title>
      <div className="settings-content">
        <section className="settings-section" aria-labelledby="card-highlighting">
          <Section id="card-highlighting">Activity</Section>
          <div className="field-check">
            <input
              id="show-activity"
              type="checkbox"
              checked={activity}
              aria-describedby={mqttEnabled ? "activity-hint" : "activity-hint activity-source"}
              onChange={(event) => setActivity(event.target.checked)}
            />
            <label className="field-label" htmlFor="show-activity">Show activity</label>
            <span id="activity-hint" className="field-hint">
              Mark tiles when Frigate detects motion, objects or alerts.
            </span>
            {!mqttEnabled && (
              <span id="activity-source" className="field-hint">Connect to Home Assistant to receive activity from Frigate.</span>
            )}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="activity-style">Activity style</label>
            <select
              id="activity-style"
              aria-describedby="activity-style-hint"
              value={activityStyle}
              disabled={!activity}
              onChange={(event) => setActivityStyle(event.target.value as ActivityStyle)}
            >
              {ACTIVITY_STYLES.map((choice) => (
                <option key={choice.value} value={choice.value}>{choice.title}</option>
              ))}
            </select>
            <span id="activity-style-hint" className="field-hint">
              {ACTIVITY_STYLES.find((choice) => choice.value === activityStyle)?.hint}
            </span>
          </div>
        </section>
        <section className="settings-section" aria-labelledby="tile-details">
          <Section id="tile-details">Tile details</Section>
          <div className="field-check">
            <input
              id="main-when-enlarged"
              type="checkbox"
              checked={mainWhenEnlarged}
              aria-describedby="main-when-enlarged-hint"
              onChange={(event) => setMainWhenEnlarged(event.target.checked)}
            />
            <label className="field-label" htmlFor="main-when-enlarged">Use main stream for enlarged cameras</label>
            <span id="main-when-enlarged-hint" className="field-hint">A sharper picture while a camera is shown large.</span>
          </div>
          <div className="field-check">
            <input
              id="show-stream-info"
              type="checkbox"
              checked={streamInfo}
              aria-describedby="stream-info-hint"
              onChange={(event) => setStreamInfo(event.target.checked)}
            />
            <label className="field-label" htmlFor="show-stream-info">Show stream info</label>
            <span id="stream-info-hint" className="field-hint">Show the stream, playback method and resolution on each tile.</span>
          </div>
        </section>
        <section className="settings-section" aria-labelledby="dynamic-wall-title">
          <Section id="dynamic-wall-title">Dynamic wall</Section>
          <div className="field-check">
            <input
              id="dynamic-wall"
              type="checkbox"
              checked={dynamicWall}
              aria-describedby={mqttEnabled ? "dynamic-wall-hint" : "dynamic-wall-hint dynamic-wall-source"}
              onChange={(event) => setDynamicWallPick(event.target.checked === wall.dynamicWall ? null : event.target.checked)}
            />
            <label className="field-label" htmlFor="dynamic-wall">Dynamic wall</label>
            <span id="dynamic-wall-hint" className="field-hint">
              While Frigate sees something, shows up to two of those cameras large. Your layout comes back afterwards.
            </span>
            {!mqttEnabled && (
              <span id="dynamic-wall-source" className="field-hint">Connect to Home Assistant to receive activity from Frigate.</span>
            )}
          </div>
          {dynamicWall && !offerChoices && <p className="field-hint">Connect to Frigate to choose hero slots and priority cameras for its wall.</p>}
          {offerChoices && (
            <div className="settings-part" hidden={!dynamicWall}>
              <DynamicWallPreview cameras={cameras} layout={layout} heroSlots={heroSlots} priority={priority} size={wallSize} />
              <div className="dynamic-slots">
                {(["First hero slot", "Second hero slot"] as const).map((label, index) => (
                  <div className="field" key={label}>
                    <label className="field-label" htmlFor={`hero-slot-${index}`}>{label}</label>
                    <select
                      id={`hero-slot-${index}`}
                      aria-describedby="hero-slot-hint"
                      value={slots[index]}
                      onChange={(event) => setSlots((now) => (index === 0 ? [event.target.value, now[1]] : [now[0], event.target.value]))}
                    >
                      <option value="">Automatic</option>
                      {slotChoices.map((camera) => (
                        <option key={camera} value={camera}>{cameraLabel(camera)}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <span id="hero-slot-hint" className="field-hint">
                {slotsValid
                  ? "Automatic puts active cameras in a row above the others. Or pick two tiles of your layout for them to swap places with."
                  : "Pick two different cameras, or leave both on Automatic."}
              </span>
              {objectChoices.length > 0 && (
                <fieldset className="dynamic-priority" aria-describedby="hero-objects-hint">
                  <legend className="field-label">Hero objects</legend>
                  <span id="hero-objects-hint" className="field-hint">
                    What makes a camera large. Untick a dog, say, to leave its cameras where they are.
                  </span>
                  <div className="choices">
                    {objectChoices.map((label) => (
                      <label key={label} className="field-check">
                        <input
                          type="checkbox"
                          checked={!ignored.includes(label)}
                          onChange={(event) => setIgnored((now) => (event.target.checked ? now.filter((name) => name !== label) : [...now, label]))}
                        />
                        <span>{cameraLabel(label)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <fieldset className="dynamic-priority" aria-describedby="priority-hint">
                <legend className="field-label">Priority cameras</legend>
                <span id="priority-hint" className="field-hint">
                  With a person in view, one of these fills the wall until they leave. Esc goes back.
                </span>
                <div className="choices">
                  {cameras.map((camera) => (
                    <label key={camera} className="field-check">
                      <input
                        type="checkbox"
                        checked={priority.includes(camera)}
                        onChange={(event) => setPriority((now) => (event.target.checked ? [...now, camera] : now.filter((name) => name !== camera)))}
                      />
                      <span>{cameraLabel(camera)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          )}
        </section>
      </div>
      <SaveBar unsaved={changed} error={error} saving={saving} disabled={!changed || !slotsValid} remote={remote} onClose={onClose} />
    </form>
  );
}
