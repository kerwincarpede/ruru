import { useState } from "react";
import { deleteSecurityReport, type IncidentItem } from "../../app/api";
import { SignedOut } from "../../app/bridge";
import { message } from "../../settings/securityText";
import Button from "../../ui/Button";
import Menu from "../../ui/Menu";
import { showMessage } from "../../ui/message";
import Question from "../../ui/Question";
import { useAccess } from "../access";
import { HOME } from "../address";
import { useDetails } from "../details";
import { replacePath, visitNow } from "../history";
import { reportAddress } from "../incidentData";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";

function download(id: string): void {
  const link = document.createElement("a");
  link.href = reportAddress(id);
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

export default function More({ item, last = false }: { item: IncidentItem; last?: boolean }) {
  const access = useAccess();
  const details = useDetails();
  const { show } = usePlaceActions();
  const next = usePlacePart(({ older, newer }) => (older ?? newer)?.id ?? null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const deletable = access === "admin" && item.ended !== null;
  const close = () => {
    setAsking(null);
    setFailure(null);
  };
  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await deleteSecurityReport(id);
      close();
      showMessage("Deleted");
      const { page, incident, over } = visitNow();
      if (page === "incidents" && incident === id && !over) {
        if (next) show(next);
        else replacePath(HOME);
      }
      details.forget(id);
    } catch (problem) {
      if (!(problem instanceof SignedOut)) setFailure(message(problem));
    }
    setBusy(false);
  };
  if (last && !deletable) {
    return (
      <Button icon="download" kind="flat" onClick={() => download(item.id)}>
        Export
      </Button>
    );
  }
  return (
    <>
      <Menu
        label="More"
        kind="flat"
        items={[
          { label: "Export", icon: "download", onSelect: () => download(item.id) },
          ...(deletable ? [{ label: "Delete", icon: "trash" as const, danger: true, onSelect: () => setAsking(item.id) }] : []),
        ]}
      />
      {asking && (
        <Question title="Delete this incident?" about="Its pictures and report are deleted from Ruru’s computer. This can’t be undone. Frigate keeps its own recordings." yes="Delete" icon="trash" danger disabled={busy} onYes={() => void remove(asking)} onNo={close}>
          {failure && <p role="alert">{failure}</p>}
        </Question>
      )}
    </>
  );
}
