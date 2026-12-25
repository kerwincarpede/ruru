import { useEffect, useRef, useState } from "react";
import type { IncidentDetail, Video } from "../../app/api";
import { IconButton } from "../../ui/Button";
import { showMessage } from "../../ui/message";
import Working from "../../ui/Working";

const READ_MS = 8000;

const NOTES: Record<Exclude<Video, "partial" | "kept">, string> = {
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
      {video === "making" ? <Working /> : <IconButton icon="close" label="Close this note" kind="flat" onClick={() => setClosed(true)} />}
    </div>
  );
}

export default function VideoNote({ detail }: { detail: IncidentDetail }) {
  const { id, ended, footage, video } = detail;
  const number = footage?.number ?? null;
  const growing = footage?.more ?? false;
  const last = useRef({ id, video, number });
  const was = useRef<number | null>(null);
  useEffect(() => {
    const before = last.current;
    last.current = { id, video, number };
    if (before.id !== id) was.current = null;
    if (video === "making" && (before.id !== id || before.video !== "making")) was.current = growing ? null : number;
    if (before.id !== id || before.video !== "making" || video === "making") return;
    if (video === "kept") showMessage("The video could not be made again, so the old one stays. Frigate may no longer have all the recordings.", undefined, READ_MS, "The old video stays.");
    if (video === null && was.current !== null && number !== was.current) showMessage("The video was made again.");
    if (video === "partial") showMessage("Frigate no longer had all the recordings, so parts of the video are missing.", undefined, READ_MS, "Parts of the video are missing.");
  }, [id, video, number, growing]);
  if (ended === null || footage || video === null || video === "partial" || video === "kept") return null;
  return <Note key={`${id} ${video}`} video={video} />;
}
