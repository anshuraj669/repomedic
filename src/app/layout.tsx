import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "RepoMedic: maintenance agents that prove every change",
  description:
    "AI agents that upgrade dependencies, fix accessibility violations and keep docs in sync, and attach measured evidence to every pull request.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-zinc-950 text-zinc-100">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-emerald-400 focus:px-3 focus:py-2 focus:text-zinc-950">
          Skip to content
        </a>
        <header className="border-b border-zinc-800/80">
          <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4" aria-label="Main">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span aria-hidden className="grid h-7 w-7 place-items-center rounded-md bg-emerald-400 text-zinc-950 text-sm font-bold">+</span>
              RepoMedic
            </Link>
            <div className="flex items-center gap-5 text-sm">
              {process.env.NEXT_PUBLIC_SOURCE_URL && (
                <a href={process.env.NEXT_PUBLIC_SOURCE_URL} className="text-zinc-400 hover:text-zinc-100">
                  Source<span className="hidden sm:inline"> on GitHub</span>
                </a>
              )}
              <Link
                href="/#new-run-heading"
                className="rounded-lg border border-emerald-400/40 px-3 py-1.5 font-medium text-emerald-300 hover:bg-emerald-400/10"
              >
                New run
              </Link>
            </div>
          </nav>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-6 py-10">
          {children}
        </main>
        <footer className="border-t border-zinc-800/80 py-6 text-center text-xs text-zinc-500">
          Built for the Zyrelyx Global AI Hackathon · Powered by Claude
        </footer>
      </body>
    </html>
  );
}
