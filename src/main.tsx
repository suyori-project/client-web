import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles/tokens.css";
import "./styles/primitives.css";
import "./styles/shell.css";
import "./styles/modals-settings.css";
import "./styles/hero.css";
import "./styles/cards.css";
import "./styles/discover-library.css";
import "./styles/calendar.css";
import "./styles/detail.css";
import "./styles/episodes.css";
import "./styles/stream-selector.css";
import "./styles/playback.css";
import "./styles/player-timeline.css";
import "./styles/player-popovers.css";
import "./styles/player-stats.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
