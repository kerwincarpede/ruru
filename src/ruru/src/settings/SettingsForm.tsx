import type { ComponentProps, FormEvent, ReactNode, Ref } from "react";
import SaveBar from "./SaveBar";

interface SettingsFormProps extends ComponentProps<typeof SaveBar> {
  form?: Ref<HTMLFormElement>;
  onSave: () => void;
  children: ReactNode;
}

export default function SettingsForm({ form, onSave, children, ...bar }: SettingsFormProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!bar.disabled && !bar.saving && (bar.unsaved || bar.offered || bar.error)) onSave();
  };
  return (
    <form ref={form} className="settings-pane" noValidate onSubmit={submit}>
      <div className="settings-groups">{children}</div>
      <SaveBar {...bar} />
    </form>
  );
}
