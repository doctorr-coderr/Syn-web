import Link from "next/link";
import { Suspense } from "react";
import ComposeForm from "@/components/messages/ComposeForm";
import MessagingGate from "@/components/messages/MessagingGate";
import { listCampaigns } from "@/server/campaigns/campaigns";
import { listTemplates } from "@/server/messaging/templates";
import { getOrgDetails } from "@/server/org/details";

export default function NewMessagePage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Write a message</h1>
        <Link href="/messages" className="text-sm text-brand underline">Messages</Link>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <MessagingGate>
          {async (user) => {
            const [templates, campaigns, org] = await Promise.all([listTemplates(user.organizationId), listCampaigns(user.organizationId), getOrgDetails(user.organizationId)]);
            return (
              <ComposeForm
                templates={templates.map((t) => ({ id: t.id, name: t.name, subject: t.subject, body: t.body }))}
                campaigns={campaigns.map((c) => ({ id: c.id, title: c.title }))}
                organisationName={org.legalName?.trim() || org.name}
              />
            );
          }}
        </MessagingGate>
      </Suspense>
    </div>
  );
}
