if (
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("window") === "floating"
) {
  document.documentElement.dataset.window = "floating";
}

import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
