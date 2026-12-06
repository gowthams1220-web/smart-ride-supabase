import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Smart Ride", description: "Cab booking with transparent fares and built-in passenger safety.",
  manifest: "/manifest.webmanifest", icons: { icon: "/icon.svg" },
};
export const viewport: Viewport = { themeColor: "#0F1E26", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body>{children}</body></html>);
}
