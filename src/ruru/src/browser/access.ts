import { createContext, useContext } from "react";
import type { Session } from "../app/bridge";

export const Access = createContext<Session["access"]>("admin");

export const useAccess = () => useContext(Access);
