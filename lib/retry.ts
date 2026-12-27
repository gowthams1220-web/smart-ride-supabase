export const isRetryableHttpStatus = (status: number): boolean => status === 429 || status >= 500;

export const waitMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs an async gateway attempt up to maxAttempts times when transient failures occur. */
export async function runWithRetries<T>(
  maxAttempts: number,
  retryDelayMs: number,
  attemptFn: (attempt: number) => Promise<{ done: true; value: T } | { done: false; fallback: T }>,
): Promise<T> {
  const limit = Math.max(1, maxAttempts);
  let last!: T;
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    const res = await attemptFn(attempt);
    if (res.done) return res.value;
    last = res.fallback;
    if (attempt < limit && retryDelayMs > 0) {
      await waitMs(retryDelayMs * attempt);
    }
  }
  return last;
}
