import Link from "next/link";
export default function NotFound() {
  return (<main className="page" style={{ maxWidth: 520 }}><h1>Page not found</h1><p className="muted">That page does not exist.</p><Link className="btn" href="/">Go to home</Link></main>);
}
