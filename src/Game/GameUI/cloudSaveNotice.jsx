// How the open game's own cloud saving stands, said in the game: a few words
// when it saved, and a note that stays when it has not, because a player who
// closes the page then would not find the turn on another device.

import React, { useEffect, useState } from "react";
import { useCloudSaves } from "../../runtime/cloudSaves.js";
import { useLibraryState } from "../../runtime/library.js";
import { useIsMobile } from "../../runtime/useIsMobile.js";

const SAVED_FOR_MS = 4_000;

const noticeStyle = {
  position: "fixed",
  top: "4.25rem",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 9998,
  display: "flex",
  alignItems: "flex-start",
  gap: "0.6rem",
  width: "max-content",
  maxWidth: "min(34rem, calc(100vw - 2rem))",
  padding: "0.6rem 0.8rem",
  border: "1px solid color-mix(in srgb, var(--oh-ui-accent, #2bc1f3) 32%, transparent)",
  backgroundColor: "var(--oh-ui-overlay-strong, rgba(16,21,24,0.96))",
  color: "var(--oh-ink, #e5e7eb)",
  fontSize: "0.76rem",
  lineHeight: 1.45,
};

export const CloudSaveNotice = () => {
  const { auto } = useCloudSaves();
  const { activeGameId } = useLibraryState();
  const isMobile = useIsMobile();
  const [hidden, setHidden] = useState(null);

  useEffect(() => {
    if (auto?.status !== "saved") return undefined;
    const timer = setTimeout(() => setHidden(auto), SAVED_FOR_MS);
    return () => clearTimeout(timer);
  }, [auto]);

  if (!auto || auto === hidden || auto.gameId !== activeGameId) return null;
  const saved = auto.status === "saved";
  return (
    <div role="status" aria-live="polite" style={{ ...noticeStyle, ...(isMobile ? { top: "4.75rem" } : null), pointerEvents: saved ? "none" : "auto" }}>
      <span style={{ flex: 1 }}>
        {saved && "Saved to the cloud."}
        {auto.status === "waiting" && <>Not saved to the cloud yet. The game is safe on this device. <span>{auto.message}</span></>}
        {auto.status === "conflict" && "Another device saved this game too, so this one stopped saving to the cloud. Open the Games page to choose which one to keep."}
      </span>
      {!saved && (
        <button
          type="button"
          className="oh-tap"
          aria-label="Dismiss"
          onClick={() => setHidden(auto)}
          style={{ background: "transparent", border: "none", color: "inherit", cursor: "pointer", fontSize: "0.9rem", lineHeight: 1, padding: 0 }}
        >
          ×
        </button>
      )}
    </div>
  );
};

export default CloudSaveNotice;
