type AnyRecord = Record<string, unknown>;

const STRIPPED_RIDE_KEYS = [
  "sosReason",
  "sosStartedAt",
  "sosCancelledAt",
  "safetyReason",
  "devScore",
  "devSince",
  "devStartDestM",
  "promptedAt",
  "contactsAlertedAt",
  "candidateJson",
  "snoozeUntil",
  "checkInAt",
  "stopSince",
  "stopLat",
  "stopLng",
  "audits",
  "otpAttempts",
] as const;

/**
 * Removes or neutralises every SOS, deviation, check-in, long-stop, completion-check,
 * contact link, alert, and passenger-location field before sending a ride view to a DRIVER.
 */
export function sanitizeForDriver<T extends { ride: AnyRecord }>(view: T): T {
  const cleanRide: AnyRecord = { ...view.ride };
  for (const key of STRIPPED_RIDE_KEYS) {
    delete cleanRide[key];
  }

  cleanRide.sosState = "NONE";
  cleanRide.deviationState = "ON_ROUTE";
  cleanRide.links = [];
  cleanRide.escalations = [];
  cleanRide.alerts = [];
  cleanRide.startOtp = null;

  // Hide COMPLETION_CHECK from the driver so finishing far from drop looks like normal COMPLETED.
  if (cleanRide.status === "COMPLETION_CHECK") {
    cleanRide.status = "COMPLETED";
  }

  if (cleanRide.passenger && typeof cleanRide.passenger === "object") {
    const { contacts: _contacts, ...passengerRest } = cleanRide.passenger as AnyRecord;
    void _contacts;
    cleanRide.passenger = passengerRest;
  }

  const {
    channels: _channels,
    promptTimeoutS: _promptTimeoutS,
    ...restView
  } = view as T & { channels?: unknown; promptTimeoutS?: unknown };
  void _channels;
  void _promptTimeoutS;

  return {
    ...(restView as T),
    ride: cleanRide,
    alerts: [],
    escalations: [],
    passengerPing: null,
  };
}
