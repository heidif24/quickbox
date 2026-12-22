import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "QuickBox — deliveries that move with people", description: "A smarter local delivery network powered by everyday journeys.", applicationName: "QuickBox" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }