import { describe, expect, it } from "vitest";
import { found, homeNow, offered, savedHomeDraft } from "./homeDraft";

const draft = savedHomeDraft({ url: "http://ha:8123", tokenSaved: true, entities: [], alarm: "", cameras: [], checks: 0, checkLimit: 60 });

describe("the Home Assistant settings", () => {
  it("says what is followed", () => {
    expect(homeNow({ ...draft, url: " " }, false)).toBe("Not connected. Nothing is checked for the alarm");
    expect(homeNow(draft, false)).toBe("No sensors. No alarm chosen");
    expect(homeNow({ ...draft, entities: ["lock.a"], alarm: "alarm_control_panel.home" }, false)).toBe("1 sensor. Checks the cameras while the alarm is on");
    expect(homeNow({ ...draft, entities: ["lock.a"], alarm: "alarm_control_panel.home" }, true)).toBe("1 sensor. Nothing is checked for the alarm without an AI");
    expect(homeNow({ ...draft, entities: ["lock.a", "lock.b"] }, false)).toBe("2 sensors. No alarm chosen");
  });

  it("says what Home Assistant no longer has", () => {
    const listed = [{ id: "lock.a", name: "A" }];
    const alarm = "alarm_control_panel.old";
    expect(found(listed, { ...draft, entities: ["lock.a"] })).toBe("Connected. Found 1 entity.");
    expect(found(listed, { ...draft, alarm })).toBe("Connected. Found 1 entity, but not your alarm.");
    expect(found(listed, { ...draft, entities: ["lock.b"] })).toBe("Connected. Found 1 entity, but not 1 chosen sensor.");
    expect(found([], { ...draft, alarm, entities: ["lock.a", "lock.b"] })).toBe("Connected. Found 0 entities, but not your alarm or 2 chosen sensors.");
  });

  it("offers the chosen entities first and says how many are left out", () => {
    const listed = Array.from({ length: 60 }, (_, at) => ({ id: `sensor.s${at}`, name: `Sensor ${at}` }));
    const { shown, more } = offered([{ id: "alarm_control_panel.home", name: "Alarm" }, ...listed], ["sensor.s59", "lock.gone"], "");
    expect(shown.slice(0, 2).map(({ id }) => id)).toEqual(["lock.gone", "sensor.s59"]);
    expect(shown).toHaveLength(40);
    expect(more).toBe(21);
    expect(offered(listed, [], "SENSOR s59").shown).toEqual([listed[59]]);
  });
});
