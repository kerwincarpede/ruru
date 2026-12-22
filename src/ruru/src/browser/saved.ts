import { createContext, useContext } from "react";
import type { IncidentItem } from "../app/api";

/** The saved incidents, which every page's navigation counts too. */
export interface SavedIncidents {
  /** Newest first, or null before the first answer. */
  items: IncidentItem[] | null;
  error: string | null;
}

export const Saved = createContext<SavedIncidents>({ items: null, error: null });

export const useSaved = () => useContext(Saved);
