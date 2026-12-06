"use client";
import { useEffect, useRef, useState } from "react";

/** Press-and-hold control with a progress ring. Used for SOS (passenger) and escalation (trusted contact). */
export default function HoldButton({ label, hint, holdMs, onComplete, tone = "danger", disabled }: {
  label: string; hint?: string; holdMs: number; onComplete: () => void; tone?: "danger" | "warn"; disabled?: boolean;
}) {
  const [p, setP] = useState(0);
  const raf = useRef<number>(0), start = useRef(0), done = useRef(false);
  const stop = () => { cancelAnimationFrame(raf.current); start.current = 0; setP(0); };
  const step = () => {
    const f = Math.min(1, (performance.now() - start.current) / holdMs);
    setP(f);
    if (f >= 1) { if (!done.current) { done.current = true; onComplete(); } stop(); return; }
    raf.current = requestAnimationFrame(step);
  };
  const begin = () => { if (disabled) return; done.current = false; start.current = performance.now(); raf.current = requestAnimationFrame(step); };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const C = 2 * Math.PI * 54;
  return (
    <div className="hold">
      <button
        type="button" disabled={disabled} className={`hold-btn ${tone}`} aria-label={`${label}. ${hint ?? ""}`}
        onPointerDown={begin} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) begin(); }} onKeyUp={stop}
      >
        <svg viewBox="0 0 120 120" aria-hidden>
          <circle cx="60" cy="60" r="54" className="ring-bg" />
          <circle cx="60" cy="60" r="54" className="ring-fg" strokeDasharray={C} strokeDashoffset={C * (1 - p)} transform="rotate(-90 60 60)" />
        </svg>
        <span>{p > 0 ? "Keep holding" : label}</span>
      </button>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
