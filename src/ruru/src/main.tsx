import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import BrowserApp from "./browser/BrowserApp";

// A browser is always dark: see browser/theme.css.
if (!isTauri()) document.documentElement.classList.add("is-browser");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isTauri() ? <App /> : <BrowserApp />}
  </React.StrictMode>,
);
