import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Linuxtermial — GhostNet Browser & Bash",
  description: "A privacy-minded web workspace with a browser proxy and isolated Linux Bash terminal.",
  applicationName: "Linuxtermial"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
