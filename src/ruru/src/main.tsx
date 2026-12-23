import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/hanken-grotesk";
import "./app/tokens.css";
import "./app/aliases.css";
import "./app/base.css";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import BrowserApp from "./browser/BrowserApp";
import { startLayout } from "./browser/layout";

if (!isTauri()) {
  document.documentElement.classList.add("is-browser");
  startLayout();
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isTauri() ? <App /> : <BrowserApp />}
  </React.StrictMode>,
);
