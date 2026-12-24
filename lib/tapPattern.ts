export type TapDetectorOptions = {
  taps: number;
  windowMs: number;
  maxGapMs: number;
  lockoutMs?: number;
};

/**
 * Pure timestamp pattern detector (e.g. 5 taps within 3s, gaps <= 900ms) with
 * automatic reset and post-fire lockout to prevent duplicate SOS triggers.
 */
export function createTapDetector(opts: TapDetectorOptions) {
  const { taps, windowMs, maxGapMs, lockoutMs = 5000 } = opts;
  let timestamps: number[] = [];
  let lockedUntil: number | null = null;

  return {
    register(timestampMs: number): boolean {
      if (!Number.isFinite(timestampMs)) return false;
      if (lockedUntil !== null && timestampMs < lockedUntil) return false;

      const prev = timestamps[timestamps.length - 1];
      if (prev !== undefined) {
        if (timestampMs < prev || timestampMs - prev > maxGapMs) {
          timestamps = [timestampMs];
          return false;
        }
      }

      timestamps.push(timestampMs);
      while (timestamps.length > 0 && timestampMs - timestamps[0] > windowMs) {
        timestamps.shift();
      }

      if (timestamps.length >= taps) {
        timestamps = [];
        lockedUntil = timestampMs + lockoutMs;
        return true;
      }
      return false;
    },
    reset() {
      timestamps = [];
      lockedUntil = null;
    },
  };
}
