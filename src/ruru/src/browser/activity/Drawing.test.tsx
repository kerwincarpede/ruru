import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scroller } from "./Drawing";
import { createPlayer, useWheel, type Player } from "./player";
import Still from "./Still";

let player: Player;
let moves: number[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.advanceTimersByTime(10_000);
  player = createPlayer();
  player.load({ total: 10, stops: [], live: false }, 0);
  moves = [];
  Element.prototype.scrollTo = function (this: Element, { top }: ScrollToOptions) {
    moves.push(top as number);
    this.scrollTop = top as number;
  } as typeof Element.prototype.scrollTo;
});
afterEach(() => {
  delete (Element.prototype as Partial<Element>).scrollTo;
  vi.useRealTimers();
});

const rowAt = (play: number) => Math.floor(play);
const open = (seen: number) => {
  render(
    <Scroller player={player} view={{ x: 0, y: 0, w: 300, h: 150 }} rows={{ height: 50, count: 10, seen }} rowAt={rowAt} still={false} label="Cameras">
      {null}
    </Scroller>,
  );
  return screen.getByRole("group", { name: "Cameras" });
};
const seek = (play: number) => act(() => player.seek(play));

describe("the cameras that scroll", () => {
  it("follow what happens, in whole rows, with the next one in view", () => {
    const view = open(3);
    seek(2);
    expect(moves).toEqual([]);
    seek(3);
    seek(9);
    seek(1);
    expect(moves).toEqual([100, 350, 50]);
    expect(view.querySelectorAll(".activity-snap")).toHaveLength(10);
  });

  it("stay where they are put for a while, then follow again", () => {
    const view = open(3);
    fireEvent.touchMove(view);
    view.scrollTop = 200;
    seek(1);
    expect(moves).toEqual([]);
    act(() => vi.advanceTimersByTime(3000));
    seek(1.1);
    expect(moves).toEqual([50]);
  });

  it("do not scroll when all are in view", () => {
    const view = open(10);
    seek(9);
    expect(moves).toEqual([]);
    expect(view.querySelector(".activity-snap")).toBeNull();
  });
});

function Turned({ onMove }: { onMove: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useWheel(player, box, onMove);
  return <div ref={box} data-testid="box" />;
}

describe("the wheel", () => {
  it("goes through the time, but leaves zooming alone", () => {
    const onMove = vi.fn();
    render(<Turned onMove={onMove} />);
    const box = screen.getByTestId("box");
    fireEvent.wheel(box, { deltaY: 90 });
    expect(player.now().play).toBeCloseTo(1);
    fireEvent.wheel(box, { deltaX: -45, deltaY: 2 });
    expect(player.now().play).toBeCloseTo(0.5);
    fireEvent.wheel(box, { deltaY: 90, ctrlKey: true });
    expect(player.now().play).toBeCloseTo(0.5);
    expect(onMove).toHaveBeenCalledTimes(2);
  });
});

describe("a picture", () => {
  it("is shown whole when it is not wide, and gives way when it is lost", () => {
    const { container } = render(<Still src="/one.jpg" alt="Yard" />);
    const image = screen.getByAltText("Yard");
    Object.defineProperties(image, { naturalWidth: { value: 480 }, naturalHeight: { value: 640 } });
    fireEvent.load(image);
    expect(image).toHaveClass("is-whole");
    fireEvent.error(image);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
