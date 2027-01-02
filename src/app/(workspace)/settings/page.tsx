import Link from "next/link";
import { Suspense } from "react";
import ConnectStripeButton from "@/components/settings/ConnectStripeButton";
import OrgDetailsForm from "@/components/settings/OrgDetailsForm";
import { requirePageUser } from "@/server/auth/page";
import { getOrgDetails } from "@/server/org/details";
import { getStripeConnectStatus } from "@/server/org/stripe-connect";

async function StripeCard({ searchParams }: { searchParams: Promise<{ stripe?: string }> }) {
  const user = await requirePageUser("settings.edit");
  const [status, { stripe }] = await Promise.all([getStripeConnectStatus(user.organizationId), searchParams]);

  return (
    <section className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender p-5">
      <h2 className="text-lg font-semibold text-navy">Online payments with Stripe</h2>
      {status === "connected" ? (
        <p role="status">
          <span className="rounded-full bg-lavender px-2.5 py-0.5 text-sm font-semibold text-navy">Connected</span>{" "}
          Your campaigns can take card gifts.
        </p>
      ) : (
        <>
          <p>
            {status === "onboarding"
              ? "Your Stripe account is created, but Stripe has not finished checking it. Finish the setup to take gifts."
              : "Connect a Stripe account so donors can give by card. Test mode only: no real money moves."}
          </p>
          {stripe === "return" && (
            <p role="status" className="text-sm text-gray-600">
              Welcome back. Stripe tells us when the account is ready, which can take a few seconds. Reload this page to check.
            </p>
          )}
          <ConnectStripeButton label={status === "onboarding" ? "Continue Stripe setup" : "Connect Stripe"} />
        </>
      )}
    </section>
  );
}

async function ReceiptDetailsCard() {
  const user = await requirePageUser("settings.edit");
  const o = await getOrgDetails(user.organizationId);
  const missing = !o.legalName?.trim() || !o.taxId?.trim();
  return (
    <section className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender p-5">
      <h2 className="text-lg font-semibold text-navy">Receipt details</h2>
      <p className="text-sm text-gray-600">
        These appear on every donation receipt. Receipts cannot be issued until the legal name and tax ID are filled in.
      </p>
      {missing && (
        <p role="status" className="text-sm font-medium text-give">
          Add your organisation&apos;s legal name and tax ID to start issuing receipts.
        </p>
      )}
      <OrgDetailsForm initial={{ legalName: o.legalName ?? "", address: o.address ?? "", taxId: o.taxId ?? "" }} />
    </section>
  );
}

export default function SettingsPage({ searchParams }: { searchParams: Promise<{ stripe?: string }> }) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Settings</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <StripeCard searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <ReceiptDetailsCard />
      </Suspense>
      <p className="text-sm">
        <Link href="/settings/domain" className="text-brand underline">Custom domain</Link>
      </p>
    </div>
  );
}
