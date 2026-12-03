import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy | Kinetix AI Coach",
  description:
    "How Kinetix AI Coach collects, processes, stores, and protects your account, workout, and physique data.",
};

const LAST_UPDATED = "December 3, 2026";
const CONTACT_EMAIL = "emmanuel@fulodev.com";
const APP_ORIGIN = "https://kinetix.fulodev.com";

export default function PrivacyPolicyPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12 text-slate-900">
      <div className="mb-8 border-b border-slate-200 pb-6">
        <p className="text-sm font-medium text-slate-500">
          Kinetix AI Coach • Last updated: {LAST_UPDATED}
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">
          Privacy Policy
        </h1>
        <p className="mt-3 text-base leading-7 text-slate-700">
          This Privacy Policy explains how Kinetix AI Coach
          (&ldquo;Kinetix&rdquo;, &ldquo;we&rdquo;, &ldquo;our&rdquo;, or
          &ldquo;us&rdquo;) handles information when you visit or use our web
          application and API services.
        </p>
      </div>

      <div className="space-y-8 text-sm leading-7 text-slate-700 sm:text-base">
        <section>
          <h2 className="text-xl font-semibold text-slate-900">
            1. Information We Collect
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-6">
            <li>
              <strong>Google Account &amp; Authentication Data:</strong> When
              you sign in with Google, we verify your Google ID token and
              receive identity claims such as your Google subject identifier (
              <code>sub</code>), verified email address, and basic profile
              details according to the scopes you approve.
            </li>
            <li>
              <strong>Fitness, Profile &amp; Workout Data:</strong> Training
              goals, workout logs, daily workout plans, body metrics, and
              preferences you enter or generate inside Kinetix.
            </li>
            <li>
              <strong>Uploaded Media &amp; AI Prompts:</strong> Physique or
              movement photos and text prompts you submit for AI analysis or
              coaching. Avoid including sensitive personal details or unrelated
              bystanders in uploaded images.
            </li>
            <li>
              <strong>Technical, Security &amp; Telemetry Data:</strong> Request
              metadata, rate-limit counters, error logs, and diagnostic
              telemetry used to keep the service reliable, secure, and free of
              abuse.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-900">
            2. How We Use Your Information
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-6">
            <li>Authenticate your session and map your account securely.</li>
            <li>
              Generate and personalize workout plans, coaching feedback, and
              progress insights.
            </li>
            <li>
              Store and retrieve your profile records and private uploads on
              your behalf.
            </li>
            <li>
              Enforce rate limits, prevent unauthorized access or abuse, and
              diagnose production errors.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-900">
            3. AI Processing &amp; Infrastructure Subprocessors
          </h2>
          <p className="mt-3">
            We do not sell your personal data to data brokers or advertising
            networks. To operate Kinetix, data may be processed by trusted
            infrastructure and AI service providers under appropriate security
            and confidentiality terms:
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-6">
            <li>
              <strong>Cloudflare:</strong> Edge hosting, delivery, and private
              object storage (R2) for user uploads.
            </li>
            <li>
              <strong>Render:</strong> Backend API hosting and runtime
              execution.
            </li>
            <li>
              <strong>Supabase:</strong> Managed PostgreSQL database storage for
              application records.
            </li>
            <li>
              <strong>
                AI Model Providers (e.g., Google Gemini, OpenAI, xAI):
              </strong>{" "}
              Processing prompts or media you explicitly submit for AI coaching
              and vision features.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-900">
            4. Data Retention &amp; Security
          </h2>
          <p className="mt-3">
            We use HTTPS/TLS in transit, non-root containerized services, token
            validation, access controls, and environment-isolated configuration
            to protect your data. Uploaded photos, workout logs, and profile
            records remain stored in your account until you delete them or
            request account deletion (unless retention is required by law or
            security/operational obligations).
          </p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-900">
            5. Your Rights &amp; Contact
          </h2>
          <p className="mt-3">
            Depending on where you live (including under UK/EU data protection
            laws), you may have rights to access, correct, export, or delete
            your personal data, or withdraw consent where applicable. You can
            also revoke Kinetix&apos;s access from your Google Account
            permissions at any time.
          </p>
          <p className="mt-3">
            Privacy questions or deletion requests:{" "}
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="font-medium underline hover:text-slate-900"
            >
              {CONTACT_EMAIL}
            </a>{" "}
            ({APP_ORIGIN}).
          </p>
        </section>
      </div>

      <footer className="mt-12 flex flex-wrap gap-6 border-t border-slate-200 pt-6 text-sm text-slate-600">
        <Link href="/" className="hover:text-slate-900 hover:underline">
          Home
        </Link>
        <Link href="/terms" className="hover:text-slate-900 hover:underline">
          Terms of Service
        </Link>
      </footer>
    </main>
  );
}
