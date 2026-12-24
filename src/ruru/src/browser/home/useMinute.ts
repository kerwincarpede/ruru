import { useEffect, useState } from "react";

const minuteNow = () => Math.floor(Date.now() / 60_000) * 60;

export function useMinute(): number {
  const [minute, setMinute] = useState(minuteNow);
  useEffect(() => {
    const timer = window.setInterval(() => setMinute(minuteNow()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return minute;
}
