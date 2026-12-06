"use client";
import { inr } from "@/lib/client";

export type FareT = { kind: string; total: number; distanceKm: number; lines: { key: string; label: string; detail: string; amount: number }[]; differences?: string[] };

export default function FareBreakdown({ fare, estimate }: { fare: FareT; estimate?: FareT }) {
  return (
    <div className="fare">
      <table>
        <tbody>
          {fare.lines.map((l) => (
            <tr key={l.key}>
              <td><strong>{l.label}</strong><small>{l.detail}</small></td>
              <td className="amt">{inr(l.amount)}</td>
            </tr>
          ))}
          <tr className="total">
            <td>{fare.kind === "FINAL" ? "Final fare" : "Estimated fare"}</td>
            <td className="amt">{inr(fare.total)}</td>
          </tr>
          {estimate && fare.kind === "FINAL" && (
            <tr><td><small>Estimate at booking</small></td><td className="amt"><small>{inr(estimate.total)}</small></td></tr>
          )}
        </tbody>
      </table>
      {fare.differences && <ul className="diff">{fare.differences.map((d, i) => <li key={i}>{d}</li>)}</ul>}
    </div>
  );
}
