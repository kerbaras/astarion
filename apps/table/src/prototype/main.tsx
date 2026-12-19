import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Prototype } from "./Prototype";
import "../design/fonts.css";
import "../design/tokens.css";
import "../design/components.css";
import "../design/base.css";
import "../design/mesa.css";
import "../design/sheets.css";
import "../design/screens.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

createRoot(root).render(
  <StrictMode>
    <Prototype />
  </StrictMode>,
);
