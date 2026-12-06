"use client";
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <h1>Something went wrong</h1>
      <p className="err">{error.message}</p>
      <p className="muted">If this keeps happening, open <a href="/api/health">/api/health</a> to check the setup.</p>
      <button className="btn" onClick={reset}>Try again</button>
    </main>
  );
}
