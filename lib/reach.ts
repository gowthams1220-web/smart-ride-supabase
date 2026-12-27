export type ChannelStatus = "PENDING" | "LINK_LIVE" | "SENT" | "DELIVERED" | "FAILED" | "NOT_CONFIGURED";
export type GatewayStatus = "SENT" | "DELIVERED" | "FAILED" | "NOT_CONFIGURED";
export type ContactReachState = "ALERTING" | "REACHED" | "PARTIAL" | "UNREACHED" | "UNCONFIGURED";

export function isChannelDelivered(status?: string | null): boolean {
  return status === "SENT" || status === "DELIVERED";
}

/**
 * Decides whether a trusted contact has been reached across automated channels.
 * Returns UNREACHED when configured channels failed after retries (unlocking manual fallbacks).
 */
export function reachState(input: {
  smsStatus?: string | null;
  waStatus?: string | null;
  lastViewedAt?: string | Date | null;
  anyConfigured?: boolean;
  pending?: boolean;
}): ContactReachState {
  const { smsStatus, waStatus, lastViewedAt, anyConfigured = true, pending = false } = input;
  if (pending || smsStatus === "PENDING" || waStatus === "PENDING") return "ALERTING";

  const smsOk = isChannelDelivered(smsStatus);
  const waOk = isChannelDelivered(waStatus);
  const smsFailed = smsStatus === "FAILED";
  const waFailed = waStatus === "FAILED";

  if (!anyConfigured && !smsOk && !waOk && !smsFailed && !waFailed) {
    return "UNCONFIGURED";
  }

  if (lastViewedAt) return "REACHED";
  if (smsOk && waOk) return "REACHED";
  if ((smsOk && !waFailed) || (waOk && !smsFailed)) return "REACHED";
  if (smsOk || waOk) return "PARTIAL";
  return "UNREACHED";
}
