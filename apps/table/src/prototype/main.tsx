import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Prototype } from "./Prototype";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/base.css";
import "./styles/mesa.css";
import "./styles/sheets.css";
import "./styles/screens.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

createRoot(root).render(
  <StrictMode>
    <Prototype />
  </StrictMode>,
);
