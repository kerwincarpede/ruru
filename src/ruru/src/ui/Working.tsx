import "./ui.css";

export default function Working({ label }: { label?: string }) {
  return (
    <>
      <i className="working" aria-hidden="true" />
      {label && <span className="visually-hidden">{label}</span>}
    </>
  );
}

export function WorkingDot() {
  return <i className="working-dot" aria-hidden="true" />;
}
