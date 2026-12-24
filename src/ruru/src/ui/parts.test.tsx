import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { incidentItem } from "../test/incidents";
import AnswerButtons from "./AnswerButtons";
import Button, { IconButton } from "./Button";
import CauseLines from "./CauseLines";
import Name from "./Name";
import Picture, { PictureLabel } from "./Picture";
import Segments from "./Segments";
import Select from "./Select";
import State, { Loading } from "./State";
import Switch from "./Switch";
import TextField, { Search } from "./TextField";
import ThreatChip, { LiveTag } from "./ThreatChip";

describe("controls", () => {
  it("name, press and submit buttons", () => {
    const press = vi.fn();
    render(
      <>
        <Button kind="main" icon="check" iconAfter="chevron-right" onClick={press}>
          Save
        </Button>
        <IconButton icon="grid" label="Show as grid" hint="Grid (G)" pressed />
        <Button submit>Send</Button>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(press).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "Show as grid", pressed: true })).toHaveAttribute("title", "Grid (G)");
    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("type", "submit");
  });

  it("tell which segment, option and switch was chosen", () => {
    const choose = vi.fn();
    const options = [
      { value: "all", label: "All" },
      { value: "grid", label: "Grid", icon: "grid" as const },
    ];
    render(
      <>
        <Segments label="Show" value="all" options={options} onChange={choose} />
        <Select label="Camera" value="all" options={options} onChange={choose} />
        <Switch label="Reports" checked={false} onChange={choose} />
      </>,
    );
    expect(screen.getByRole("button", { name: "All", pressed: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Grid", pressed: false }));
    fireEvent.change(screen.getByRole("combobox", { name: "Camera" }), { target: { value: "grid" } });
    fireEvent.click(screen.getByRole("switch", { name: "Reports", checked: false }));
    expect(choose.mock.calls).toEqual([["grid"], ["grid"], [true]]);
  });

  it("show what is chosen in full words, and let the list say the whole name", () => {
    render(<Select label="Camera" value="b" options={[{ value: "a", label: "Any camera" }, { value: "b", label: "Back yard left" }]} onChange={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Camera" })).toHaveDisplayValue("Back yard left");
    expect(screen.getByTitle("Back yard left").parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("say beside a field what it is for, and what is wrong with it", () => {
    const type = vi.fn();
    const { rerender } = render(<TextField label="Address" value="" hint="Where Frigate answers" onChange={type} />);
    const field = screen.getByLabelText("Address");
    expect(field).toHaveAccessibleDescription("Where Frigate answers");
    expect(field).not.toHaveAttribute("aria-invalid");
    fireEvent.change(field, { target: { value: "x" } });
    expect(type).toHaveBeenCalledWith("x");
    rerender(<TextField long label="Address" value="x" wrong="That is not an address." onChange={type} />);
    expect(screen.getByLabelText("Address").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Address")).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("That is not an address.");
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "y" } });
    rerender(<Search label="Search incidents" value="" onChange={type} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search incidents" }), { target: { value: "gate" } });
    expect(type.mock.calls).toEqual([["x"], ["y"], ["gate"]]);
  });

  it("say beside a choice what it is for, and mark a wrong one", () => {
    render(
      <>
        <Select label="Encryption" value="a" options={[{ value: "a", label: "A" }]} describedBy="why" wrong onChange={vi.fn()} />
        <p id="why">Choose TLS or STARTTLS.</p>
      </>,
    );
    const select = screen.getByRole("combobox", { name: "Encryption" });
    expect(select).toBeInvalid();
    expect(select).toHaveAccessibleDescription("Choose TLS or STARTTLS.");
  });

  it("show the answer given, and take another", () => {
    const answer = vi.fn();
    render(<AnswerButtons wide answer="dismissed" onAnswer={answer} />);
    expect(screen.getByRole("button", { name: "All fine", pressed: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Real concern", pressed: false }));
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    expect(answer.mock.calls).toEqual([["confirmed"], ["dismissed"]]);
  });
});

describe("what an incident shows", () => {
  it("names the threat in words", () => {
    render(
      <>
        {([null, "none", "low", "medium", "high"] as const).map((threat) => (
          <ThreatChip key={threat} threat={threat} />
        ))}
        <LiveTag alarm />
      </>,
    );
    for (const text of ["Not assessed", "No threat", "Low threat", "Medium threat", "High threat", "Happening now"]) expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("says what set it off, and which alarm came later", () => {
    const sensors = [{ name: "Gate beam", at: 1024 }];
    const later = incidentItem({ alarms: [{ at: 1024, mode: "home", sensors }] });
    const { container, rerender } = render(<CauseLines item={later} />);
    expect([...container.querySelectorAll(".cause")].map((line) => line.textContent)).toEqual(["Front Door", "Alarm 24 s later: Gate beam"].map((text) => expect.stringMatching(new RegExp(`^${text}$`, "i"))));
    rerender(<CauseLines alarmsOnly item={later} />);
    expect(container.querySelectorAll(".cause")).toHaveLength(1);
    rerender(<CauseLines named item={incidentItem({ startedBy: { kind: "alarm", camera: null, mode: "home", sensors } })} />);
    expect(container).toHaveTextContent("Alarm: Gate beam");
  });

  it("keeps the whole name for a reader when a small place cuts it", () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(60);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 60.4, 20));
    Range.prototype.getBoundingClientRect = function () {
      return new DOMRect(0, 0, this.toString().length * 6.04, 20);
    };
    const { container, rerender } = render(<Name>Back yard left</Name>);
    const cut = container.querySelector(".name") as HTMLElement;
    expect(cut).toHaveTextContent("Back …");
    expect(cut).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".visually-hidden")).toHaveTextContent("Back yard left");
    rerender(<Name oneLine>Pool</Name>);
    expect(container.querySelector(".name")).toHaveTextContent("Pool");
    expect(container.querySelector(".visually-hidden")).toBeNull();
  });

  it("shows a picture once it is there, or that there is none", () => {
    const { container, rerender } = render(
      <Picture src="/a.jpg" alt="Gate">
        <PictureLabel>Gate</PictureLabel>
      </Picture>,
    );
    const image = screen.getByRole("img", { name: "Gate" });
    expect(image).not.toHaveClass("is-loaded");
    fireEvent.load(image);
    expect(image).toHaveClass("is-loaded");
    rerender(<Picture src="/b.jpg" alt="Yard" fit="whole" eager />);
    fireEvent.error(screen.getByRole("img", { name: "Yard" }));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(container.querySelector("svg")).toBeInTheDocument();
    rerender(<Picture src={null} />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("has the owl where there is nothing to show", () => {
    render(
      <>
        <State title="Nothing happened" />
        <State alert mood="puzzled" title="Ruru can’t be reached" />
        <Loading />
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Ruru can’t be reached");
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(document.querySelectorAll(".owl")).toHaveLength(3);
  });
});

describe("a name that must fit", () => {
  it("is fitted again when the box around it changes, or the one asked for", () => {
    const seen: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = (element: Element) => void seen.push(element);
        unobserve = () => {};
      },
    );
    render(
      <figure>
        <p>
          <Name>Front door</Name>
          <Name within="figure">Garage</Name>
        </p>
      </figure>,
    );
    expect(seen.map((element) => element.tagName)).toEqual(["P", "FIGURE"]);
    vi.unstubAllGlobals();
  });
});
