import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scroller } from "./Drawing";
import { createPlayer, useWheel, type Player } from "./player";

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

const rowAt = (play: number) => [Math.floor(play)];
const open = (seen: number, at: (play: number) => number[] = rowAt) => {
  render(
    <Scroller player={player} view={{ x: 0, y: 0, w: 300, h: 150 }} rows={{ height: 50, count: 10, seen }} rowAt={at} still={false} label="Cameras">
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

  it("keep a second camera in view when there is room, and never lose the first for it", () => {
    open(3, (play) => (play < 5 ? [2, 4, 0] : [2, 9, 1]));
    seek(1);
    expect(moves).toEqual([100]);
    seek(6);
    expect(moves).toEqual([100, 50]);
  });

  it("show how far down they are", () => {
    const view = open(3);
    const thumb = document.querySelector<HTMLElement>(".activity-thumb");
    expect(thumb).not.toBeNull();
    view.scrollTop = 250;
    fireEvent.scroll(view);
    expect(thumb?.style.transform).toBe("translateY(69.0px)");
  });

  it("do not scroll when all are in view", () => {
    const view = open(10);
    seek(9);
    expect(moves).toEqual([]);
    expect(view.querySelector(".activity-snap")).toBeNull();
    expect(document.querySelector(".activity-thumb")).toBeNull();
  });

  it("resets scrollTop and reports 0 when resized so every row fits", () => {
    const onScrolled = vi.fn();
    const { rerender } = render(
      <Scroller player={player} view={{ x: 0, y: 0, w: 300, h: 150 }} rows={{ height: 50, count: 10, seen: 3 }} rowAt={rowAt} still={false} label="Cameras" onScrolled={onScrolled}>
        {null}
      </Scroller>,
    );
    const view = screen.getByRole("group", { name: "Cameras" });
    view.scrollTop = 200;
    fireEvent.scroll(view);
    expect(onScrolled).toHaveBeenLastCalledWith(200);
    rerender(
      <Scroller player={player} view={{ x: 0, y: 0, w: 300, h: 500 }} rows={{ height: 50, count: 10, seen: 10 }} rowAt={rowAt} still={false} label="Cameras" onScrolled={onScrolled}>
        {null}
      </Scroller>,
    );
    expect(view.scrollTop).toBe(0);
    expect(onScrolled).toHaveBeenLastCalledWith(0);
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
