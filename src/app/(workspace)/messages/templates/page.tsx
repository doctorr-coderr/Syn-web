import Link from "next/link";
import { Suspense } from "react";
import MessagingGate from "@/components/messages/MessagingGate";
import TemplateManager from "@/components/messages/TemplateManager";
import { listTemplates } from "@/server/messaging/templates";

export default function TemplatesPage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Templates</h1>
        <Link href="/messages" className="text-sm text-brand underline">Messages</Link>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <MessagingGate>
          {async (user) => {
            const templates = await listTemplates(user.organizationId);
            return <TemplateManager canWrite templates={templates.map((t) => ({ id: t.id, name: t.name, subject: t.subject, body: t.body }))} />;
          }}
        </MessagingGate>
      </Suspense>
    </div>
  );
}
