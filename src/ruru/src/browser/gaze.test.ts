import { afterEach, describe, expect, it, vi } from "vitest";
import { calm, gesture, glance, lookAt } from "./gaze";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function owl() {
  document.body.innerHTML = '<div class="browser"><svg class="owl"></svg><p></p></div>';
  return document.querySelector<SVGElement>(".owl")!;
}

describe("where the owl looks", () => {
  it("goes all the way for something far, and part of it for something near", () => {
    expect(glance({ x: 0, y: 0 }, { x: 500, y: 0 })).toEqual({ x: 13, y: 0 });
    expect(glance({ x: 0, y: 0 }, { x: 0, y: -80 })).toEqual({ x: 0, y: -4.5 });
    expect(glance({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({ x: 0, y: 0 });
  });

  it("follows a point or an element, and looks straight out for neither", () => {
    const drawn = owl();
    lookAt({ x: 400, y: 0 });
    expect(drawn.style.getPropertyValue("--look-x")).toBe("13.0px");
    lookAt(document.querySelector("p"));
    expect(drawn.style.getPropertyValue("--look-x")).toBe("0.0px");
    lookAt(null);
    expect(drawn.style.getPropertyValue("--look-y")).toBe("0.0px");
  });

  it("nods or shakes its head, unless motion is unwanted", () => {
    const animate = vi.fn();
    owl().animate = animate;
    gesture(true);
    gesture(false);
    expect(animate).toHaveBeenCalledTimes(2);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    gesture(true);
    expect(calm()).toBe(true);
    expect(animate).toHaveBeenCalledTimes(2);
  });
});
