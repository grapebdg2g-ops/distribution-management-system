import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "DMS — Distribution Management System", template: "%s · DMS" },
  description: "Wholesale and retail distribution management",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
