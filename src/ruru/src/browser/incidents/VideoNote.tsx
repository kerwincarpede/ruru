import { useEffect, useRef, useState } from "react";
import type { IncidentDetail, Video } from "../../app/api";
import { IconButton } from "../../ui/Button";
import { showMessage } from "../../ui/message";

const READ_MS = 8000;

const NOTES: Record<Exclude<Video, "partial">, string> = {
  making: "Making the video…",
  gone: "No video: Frigate no longer has the recordings.",
  failed: "The video could not be made. Check that Frigate works, then try again.",
};

function Note({ video }: { video: keyof typeof NOTES }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <div className="stage-pill is-video" role="status">
      <span>{NOTES[video]}</span>
      {video !== "making" && <IconButton icon="close" label="Close this note" kind="flat" onClick={() => setClosed(true)} />}
    </div>
  );
}

export default function VideoNote({ detail }: { detail: IncidentDetail }) {
  const { id, ended, footage, video } = detail;
  const last = useRef({ id, video });
  useEffect(() => {
    const before = last.current;
    last.current = { id, video };
    if (before.id === id && before.video === "making" && video === "partial") showMessage("Frigate no longer had all the recordings, so parts of the video are missing.", undefined, READ_MS, "Parts of the video are missing.");
  }, [id, video]);
  if (ended === null || footage || video === null || video === "partial") return null;
  return <Note key={`${id} ${video}`} video={video} />;
}
