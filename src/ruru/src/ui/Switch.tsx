import "./ui.css";

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  id?: string;
  disabled?: boolean;
  describedBy?: string;
}

export default function Switch({ label, checked, onChange, id, disabled = false, describedBy }: SwitchProps) {
  return <button type="button" id={id} className="switch" role="switch" aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} onClick={() => onChange(!checked)} />;
}
