"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";

export default function TopBar({ name, home }: { name?: string; home: string }) {
  const router = useRouter();
  return (
    <header className="top">
      <Link href={home} className="brand">Smart Ride</Link>
      <span className="who">{name}</span>
      <Link href={home} className="link">Dashboard</Link>
      {name && <button className="link" onClick={async () => { await api("/api/auth/logout", "POST"); router.push("/"); }}>Log out</button>}
    </header>
  );
}
