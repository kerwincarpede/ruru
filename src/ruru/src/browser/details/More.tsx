import { useState, useSyncExternalStore } from "react";
import { deleteSecurityReport, editIncidentVideo, makeIncidentVideo, type IncidentItem } from "../../app/api";
import { SignedOut } from "../../app/bridge";
import { message } from "../../settings/securityText";
import Menu from "../../ui/Menu";
import { showMessage } from "../../ui/message";
import Question from "../../ui/Question";
import { useAccess } from "../access";
import { HOME } from "../address";
import { useDetails, useKnownDetail } from "../details";
import { replacePath, visitNow } from "../history";
import { reportAddress } from "../incidentData";
import { usePlaceActions, usePlacePart, usePlaceStore } from "../incidents/usePlace";
import { keepCut } from "./kept";

const READ_MS = 6000;

function download(id: string): void {
  const link = document.createElement("a");
  link.href = reportAddress(id);
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

export default function More({ item }: { item: IncidentItem }) {
  const access = useAccess();
  const details = useDetails();
  const known = useKnownDetail(item.id);
  const { show, awaitVideo, watch } = usePlaceActions();
  const store = usePlaceStore();
  const next = usePlacePart(({ older, newer }) => (older ?? newer)?.id ?? null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cutting = useSyncExternalStore(details.subscribe, () => details.cutting(item.id));
  const [failure, setFailure] = useState<string | null>(null);
  const deletable = access === "admin" && item.ended !== null;
  const makeable = deletable && !item.recent && known !== null && known.video !== "making";
  const cuttable = makeable && known.footage !== null && !known.footage.more && !cutting;
  const close = () => {
    setAsking(null);
    setFailure(null);
  };
  const make = async () => {
    awaitVideo(item.id);
    try {
      details.replace(await makeIncidentVideo(item.id));
    } catch (problem) {
      if (!(problem instanceof SignedOut)) showMessage(message(problem), undefined, READ_MS);
    }
  };
  const letAiCut = async () => {
    if (details.cutting(item.id)) return;
    details.setCutting(item.id, true);
    showMessage("The AI is choosing what to show. This can take 2 minutes.", undefined, READ_MS);
    try {
      const detail = await editIncidentVideo(item.id);
      keepCut(true);
      details.replace(detail);
      showMessage("The AI cut is ready");
      if (store.now().item?.id === item.id) watch();
    } catch (problem) {
      if (!(problem instanceof SignedOut)) showMessage(message(problem), undefined, READ_MS);
    } finally {
      details.setCutting(item.id, false);
    }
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
  return (
    <>
      <Menu
        label="More"
        kind="flat"
        items={[
          ...(makeable ? [{ label: known.footage ? "Make video again" : "Make video", icon: "film" as const, onSelect: () => void make() }] : []),
          ...(cuttable ? [{ label: known.edit ? "Make AI cut again" : "Make AI cut", icon: "sparkles" as const, onSelect: () => void letAiCut() }] : []),
          { label: "Export", icon: "download", onSelect: () => download(item.id) },
          ...(deletable ? [{ label: "Delete", icon: "trash" as const, danger: true, onSelect: () => setAsking(item.id) }] : []),
        ]}
      />
      {asking && (
        <Question title="Delete this incident?" about="Its pictures and report are deleted from Ruru’s computer. This can’t be undone. Frigate keeps its own recordings." yes="Delete" icon="trash" danger busy={busy} onYes={() => void remove(asking)} onNo={close}>
          {failure && <p role="alert">{failure}</p>}
        </Question>
      )}
    </>
  );
}
