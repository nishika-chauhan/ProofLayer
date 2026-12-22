import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { WalletContextProvider } from "@/components/WalletContext";

export const metadata: Metadata = {
  title: "ProofLayer — Maintainer-Endorsed Contribution Records",
  description:
    "Portable, contributor-controlled records of maintainer-endorsed pull requests anchored on Solana Devnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col font-sans">
        <a href="#main-content" className="skip-link visually-hidden">
          Skip to main content
        </a>
        <WalletContextProvider>
          <SiteHeader />
          <main className="mx-auto w-full max-w-[72rem] flex-1 px-4 py-8 sm:py-12">
            {children}
          </main>
          <SiteFooter />
        </WalletContextProvider>
      </body>
    </html>
  );
}
