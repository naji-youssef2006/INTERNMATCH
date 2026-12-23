"use client";

import { useState } from "react";

export function CopyButton({ text, label = "Copier le texte de l'offre" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 2000);
      }}
    >
      {done ? "Copié ✓" : label}
    </button>
  );
}
