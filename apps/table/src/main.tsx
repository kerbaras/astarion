import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./design/fonts.css";
import "./design/tokens.css";
import "./design/components.css";
import "./design/base.css";
import "./design/mesa.css";
import "./design/sheets.css";
import "./design/screens.css";
import "./styles/app.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
