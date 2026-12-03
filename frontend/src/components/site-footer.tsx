import Link from "next/link";

const CONTACT_EMAIL = "emmanuel@fulodev.com";
const COPYRIGHT_YEAR = new Date().getFullYear();

export function SiteFooter() {
  return (
    <footer className="border-t border-zinc-800 bg-[#09090b] text-zinc-300">
      <div className="mx-auto max-w-6xl px-6 py-10">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <p className="text-base font-semibold text-zinc-100">
              Kinetix — Physique &amp; Training
            </p>
            <p className="mt-2 max-w-md text-sm leading-6 text-zinc-400">
              Pose-normalized physique tracking and adaptive daily programming.
            </p>
          </div>

          <nav aria-label="Legal">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Legal
            </h2>
            <ul className="mt-3 space-y-2.5 text-sm">
              <li>
                <Link
                  href="/privacy"
                  className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090b] hover:text-zinc-100 hover:underline"
                >
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link
                  href="/terms"
                  className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090b] hover:text-zinc-100 hover:underline"
                >
                  Terms of Service
                </Link>
              </li>
            </ul>
          </nav>

          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Support
            </h2>
            <ul className="mt-3 space-y-2.5 text-sm">
              <li>
                <a
                  href={`mailto:${CONTACT_EMAIL}`}
                  className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090b] hover:text-zinc-100 hover:underline"
                >
                  {CONTACT_EMAIL}
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-8 border-t border-zinc-800/80 pt-6 text-xs text-zinc-400">
          <p>&copy; {COPYRIGHT_YEAR} Kinetix. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
