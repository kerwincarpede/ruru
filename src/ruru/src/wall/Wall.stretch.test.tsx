import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MOST_ROWS, rowHeight } from "./layout";
import Wall from "./Wall";

const camera = (name: string) => ({ name, enabled: true, mainStream: name, subStream: `${name}_sub` });

it("stops a tile from growing taller than Ruru can save", () => {
  const onLayout = vi.fn();
  const { container } = render(<Wall base="http://f" cameras={[camera("a"), camera("b")]} layout={undefined} live={false} editing lockRatio={false} refresh={0} onLayout={onLayout} />);
  const corner = container.querySelector('[data-cell="a"] .react-resizable-handle') as HTMLElement;
  fireEvent.mouseDown(corner, { clientX: 0, clientY: 0 });
  fireEvent.mouseMove(document, { clientX: 0, clientY: rowHeight(window.innerWidth) * 200 });
  fireEvent.mouseUp(document, { clientX: 0, clientY: rowHeight(window.innerWidth) * 200 });
  expect(onLayout.mock.calls[0][0].tiles[0]).toMatchObject({ camera: "a", h: MOST_ROWS });
});
