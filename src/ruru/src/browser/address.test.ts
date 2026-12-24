import { describe, expect, it } from "vitest";
import { activityAddress, dayAddress, incidentAddress, incidentIn, reportAddress, settingsAddress, whereAt } from "./address";

describe("what an address shows", () => {
  it.each([
    ["/", "home"],
    ["/wall", "wall"],
    ["/wall/", "wall"],
    ["/incidents", "incidents"],
    ["/incidents/", "incidents"],
    ["/incidents/all", "grid"],
    ["/something", "home"],
  ])("knows the page at %s", (path, page) => {
    expect(whereAt(path)).toMatchObject({ page, incident: null, report: false, over: null });
  });

  it("knows an incident, and its report", () => {
    expect(whereAt(incidentAddress("1000-ab"))).toMatchObject({ page: "incidents", incident: "1000-ab", report: false });
    expect(whereAt(reportAddress("1000-ab"))).toMatchObject({ page: "incidents", incident: "1000-ab", report: true });
    expect(incidentIn("/incidents/1000-ab/report")).toBe("1000-ab");
    expect(incidentIn("/activity/1000-ab")).toBe("1000-ab");
    expect(incidentIn("/activity/day")).toBeNull();
  });

  it("keeps the page beneath settings and activity", () => {
    expect(whereAt(settingsAddress("people"), "/incidents/all")).toMatchObject({ page: "grid", beneath: "/incidents/all", over: { kind: "settings", page: "people" } });
    expect(whereAt("/settings", null)).toMatchObject({ page: "home", over: { kind: "settings", page: null } });
    expect(whereAt(activityAddress("1000-ab"), "/wall")).toMatchObject({ page: "wall", over: { kind: "activity", incident: "1000-ab", day: null } });
    expect(whereAt(activityAddress("1000-ab"))).toMatchObject({ page: "incidents", incident: "1000-ab" });
    expect(whereAt("/activity")).toMatchObject({ page: "home", over: { kind: "activity", incident: null, day: null } });
  });

  it("knows the day in an activity address", () => {
    const at = new Date(2026, 2, 5, 23, 59).getTime() / 1000;
    expect(dayAddress(at)).toBe("/activity/day/2026-03-05");
    expect(whereAt(dayAddress(at)).over).toEqual({ kind: "activity", incident: null, day: "2026-03-05" });
    expect(whereAt(dayAddress()).over).toEqual({ kind: "activity", incident: null, day: null });
  });
});
