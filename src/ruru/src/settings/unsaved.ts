import { createContext } from "react";

export const Unsaved = createContext<((unsaved: boolean) => void) | null>(null);
