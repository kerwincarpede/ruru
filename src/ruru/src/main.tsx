import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import RemoteApp from "./RemoteApp";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isTauri() ? <App /> : <RemoteApp />}
  </React.StrictMode>,
);
