import { useEffect, useState } from "react";
import { decoderCommand } from "../app/api";
import WallNotice from "./WallNotice";

export default function NoDecoder() {
  const [command, setCommand] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    decoderCommand()
      .then((found) => {
        if (current) setCommand(found);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  return (
    <WallNotice mood="puzzled" title="This computer can't play the video" overlay>
      <p>It has no H.264 decoder. {command ? "Run this command" : "Install one for GStreamer"}, then restart Ruru.</p>
      {command && <code className="wall-notice-command">{command}</code>}
    </WallNotice>
  );
}
