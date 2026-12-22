import { createContext, useContext } from "react";
import type { IncidentItem } from "../app/api";

export interface SavedIncidents {
  items: IncidentItem[] | null;
  error: string | null;
}

export const Saved = createContext<SavedIncidents>({ items: null, error: null });

export const useSaved = () => useContext(Saved);
