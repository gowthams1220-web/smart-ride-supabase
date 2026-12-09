"use client";
import { useState } from "react";
import { inr } from "@/lib/client";
import { buildUpiLink } from "@/lib/upi";

export default function UpiPaymentBox({
  amount,
  upiId,
  payeeName = "Smart Ride",
  note = "Smart Ride cab fare",
  refId,
  confirmLabel,
  disabled,
  busy,
  onConfirm,
}: {
  amount: number;
  upiId: string;
  payeeName?: string;
  note?: string;
  refId?: string;
  confirmLabel: string;
  disabled?: boolean;
  busy?: boolean;
  onConfirm: (upiRef: string) => void | Promise<void>;
}) {
  const [utr, setUtr] = useState("");
  const [copied, setCopied] = useState(false);
  const upiLink = buildUpiLink({ pa: upiId, pn: payeeName, am: amount, tn: note, tr: refId });

  async function copyUpi() {
    try {
      await navigator.clipboard?.writeText(upiId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }

  return (
    <div style={{ marginTop: ".6rem", padding: ".75rem", background: "#F5F9FA", border: "1px solid var(--line)", borderRadius: 4 }}>
      <p style={{ margin: "0 0 .35rem" }}>
        <strong>Pay {inr(amount)} via UPI</strong> to <strong>{payeeName}</strong>
      </p>
      <div className="row" style={{ marginBottom: ".5rem" }}>
        <code>{upiId}</code>
        <button type="button" className="btn secondary sm" onClick={copyUpi}>{copied ? "Copied UPI ID" : "Copy UPI ID"}</button>
        <a className="btn secondary sm" href={upiLink}>Open UPI app</a>
      </div>
      <label htmlFor={`utr-${refId ?? "prepaid"}`} style={{ marginTop: ".35rem" }}>UPI Ref / UTR (optional)</label>
      <input
        id={`utr-${refId ?? "prepaid"}`}
        placeholder="e.g. 432198765432"
        maxLength={64}
        value={utr}
        onChange={(e) => setUtr(e.target.value)}
      />
      <small style={{ marginTop: ".35rem" }}>Works with GPay, PhonePe, Paytm, BHIM, or any UPI app. Tap confirm after paying.</small>
      <button
        type="button"
        className="btn"
        style={{ marginTop: ".6rem" }}
        disabled={disabled || busy}
        onClick={() => onConfirm(utr.trim())}
      >
        {busy ? "Processing..." : confirmLabel}
      </button>
    </div>
  );
}
