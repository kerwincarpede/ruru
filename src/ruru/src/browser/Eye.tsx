/** One of the owl's eyes: the playhead, and beside what Ruru is doing, where it looks around while `busy`. */
export default function Eye({ busy = false, resting = false }: { busy?: boolean; resting?: boolean }) {
  return (
    <svg className={`eye${busy ? " is-busy" : ""}${resting ? " is-resting" : ""}`} viewBox="0 0 24 24" aria-hidden="true">
      <circle className="eye-iris" cx="12" cy="12" r="10.5" />
      <g>
        <circle className="eye-pupil" cx="12" cy="12.5" r="6" />
        <circle className="eye-light" cx="14.5" cy="9.5" r="2" />
      </g>
    </svg>
  );
}
