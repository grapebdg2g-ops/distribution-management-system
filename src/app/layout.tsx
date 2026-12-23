import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "DMS — Distribution Management System", template: "%s · DMS" },
  description: "Wholesale and retail distribution management",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Every page is made per request, "not found" too: a page built in advance cannot carry the nonce of its answer (CSP).
  await connection();
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
