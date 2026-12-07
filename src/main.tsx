import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router";
import App from "./App";
import "./index.css";
import { initNative } from "./lib/native";
import { initNetwork } from "./lib/network";
import { initTheme } from "./lib/theme";
import { initTransfers } from "./lib/transfers";

initNative();
initTheme();
initNetwork();

initTransfers();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>,
);
