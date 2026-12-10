import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyHostTheme, pane } from "./lib/pane";
import "./styles/workbench-base.css";
import "./styles/themes.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/sidebar.css";
import "./styles/components.css";
import "./styles/pages.css";
import "./styles/workbench.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

void pane.ready().then(applyHostTheme).catch(() => {
  // Standalone `vite dev` has no host; the local neutral palette stays.
});
pane.onTheme(applyHostTheme);

requestAnimationFrame(() => {
  requestAnimationFrame(() => pane.markPainted());
});

