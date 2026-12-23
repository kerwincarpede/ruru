import { useCallback, useState } from "react";
import { useGuard } from "../browser/address";
import LeaveDialog from "./LeaveDialog";

export default function LeaveGuard({ unsaved, children }: { unsaved: boolean; children?: string }) {
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  useGuard(
    unsaved,
    useCallback((go: () => void) => setLeaving({ go }), []),
  );
  if (!leaving) return null;
  return (
    <LeaveDialog onStay={() => setLeaving(null)} onLeave={leaving.go}>
      {children}
    </LeaveDialog>
  );
}
