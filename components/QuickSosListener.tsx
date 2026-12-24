"use client";
import { useEffect, useRef } from "react";
import { createTapDetector } from "@/lib/tapPattern";

export const QUICK_SOS_STORAGE_KEY = "sr_quick_sos";
const ACTIVE_STATUSES = new Set(["ACCEPTED", "ARRIVED", "STARTED"]);
const EXCLUDED_SELECTOR =
  "button, a, input, select, textarea, label, [role='button'], .leaflet-control, .leaflet-control-container";

export function getQuickSosEnabled(): boolean {
  try {
    if (typeof window === "undefined") return true;
    const raw = window.localStorage.getItem(QUICK_SOS_STORAGE_KEY);
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function setQuickSosEnabled(enabled: boolean) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(QUICK_SOS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

function isExcludedTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined") return false;
  const el = target instanceof Element ? target : (target as Node).parentElement;
  if (!el) return false;
  return !!el.closest(EXCLUDED_SELECTOR);
}

/**
 * Listens globally for 5 rapid taps in capture phase on non-interactive targets
 * to activate SOS silently without interfering with normal scrolling or controls.
 */
export default function QuickSosListener({
  enabled,
  status,
  sosActive,
  onTrigger,
}: {
  enabled: boolean;
  status?: string;
  sosActive: boolean;
  onTrigger: () => void;
}) {
  const onTriggerRef = useRef(onTrigger);
  onTriggerRef.current = onTrigger;

  const listen = enabled && !sosActive && !!status && ACTIVE_STATUSES.has(status);

  useEffect(() => {
    if (!listen) return;
    const detector = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900, lockoutMs: 5000 });
    const activePointers = new Map<number, { downAt: number; valid: boolean }>();
    let multiTouch = false;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const excluded = isExcludedTarget(e.target);
      activePointers.set(e.pointerId, { downAt: Date.now(), valid: !excluded && e.isPrimary });
      if (activePointers.size > 1 || !e.isPrimary) {
        multiTouch = true;
        activePointers.forEach((p) => { p.valid = false; });
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const entry = activePointers.get(e.pointerId);
      activePointers.delete(e.pointerId);
      const wasMulti = multiTouch || activePointers.size > 0;
      if (activePointers.size === 0) multiTouch = false;
      if (wasMulti || !entry || !entry.valid) return;
      if (isExcludedTarget(e.target)) return;

      const now = Date.now();
      if (now - entry.downAt > 400) return; // Ignore long presses held longer than 400 ms.

      if (detector.register(now)) {
        try {
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            navigator.vibrate(60);
          }
        } catch {
          // Ignore unsupported vibrate errors.
        }
        onTriggerRef.current();
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) multiTouch = false;
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      detector.reset();
    };
  }, [listen]);

  return null;
}
