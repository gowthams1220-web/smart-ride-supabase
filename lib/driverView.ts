type AnyRecord = Record<string, unknown>;

/**
 * Strips all SOS, deviation prompt/escalation, contact share link, alert, OTP, and passenger GPS
 * fields from a ride view payload before returning it to a DRIVER viewer.
 */
export function sanitizeForDriver<T extends { ride: AnyRecord }>(view: T): T {
  const cleanRide: AnyRecord = {
    ...view.ride,
    sosState: "NONE",
    sosReason: null,
    sosStartedAt: null,
    sosCancelledAt: null,
    deviationState: "ON_ROUTE",
    devScore: null,
    devSince: null,
    devStartDestM: null,
    promptedAt: null,
    contactsAlertedAt: null,
    candidateJson: null,
    snoozeUntil: null,
    links: [],
    escalations: [],
    alerts: [],
    audits: [],
    startOtp: null,
    otpAttempts: 0,
  };

  if (cleanRide.passenger && typeof cleanRide.passenger === "object") {
    const { contacts: _contacts, ...passengerRest } = cleanRide.passenger as AnyRecord;
    void _contacts;
    cleanRide.passenger = passengerRest;
  }

  return {
    ...view,
    ride: cleanRide,
    alerts: [],
    escalations: [],
    passengerPing: null,
  };
}
