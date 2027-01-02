"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";
import { fillTemplate, LIMITS, PLACEHOLDERS } from "@/server/messaging/template";

type Template = { id: string; name: string; subject: string; body: string };
type Campaign = { id: string; title: string };
type Preview = { count: number; skippedNoContact: number; skippedNoConsent: number; tooMany: boolean; sample: { firstName: string; address: string } | null };

const input = "rounded-md border border-gray-300 px-3 py-2 text-base focus:outline-2 focus:outline-brand";

export default function ComposeForm({ templates, campaigns, organisationName }: { templates: Template[]; campaigns: Campaign[]; organisationName: string }) {
  const router = useRouter();
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [templateId, setTemplateId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [tag, setTag] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [days, setDays] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");

  const audience = () => ({
    ...(tag.trim() ? { tag: tag.trim() } : {}),
    ...(campaignId ? { campaignId } : {}),
    ...(days.trim() ? { givenInLastDays: Number(days) } : {}),
  });
  const changed = () => { setPreview(null); setConfirming(false); };

  function pickTemplate(id: string) {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    if (t) { setSubject(t.subject); setBody(t.body); changed(); }
  }

  async function check() {
    setPending(true); setErrors({}); setMessage("");
    const res = await sendJson<{ preview: Preview }>("POST", "/api/v1/messages/audience", { channel, audience: audience() });
    setPending(false);
    if (!res.ok) { setErrors(res.error.fields); setMessage(res.error.message); return; }
    setPreview(res.data.preview);
  }

  async function send() {
    setPending(true); setErrors({}); setMessage("");
    const res = await sendJson<{ batch: { id: string } }>("POST", "/api/v1/messages/batches", {
      channel, templateId: templateId || undefined, subject, body, audience: audience(),
    });
    setPending(false);
    if (!res.ok) { setErrors(res.error.fields); setMessage(res.error.message); setConfirming(false); return; }
    router.push(`/messages/campaigns/${res.data.batch.id}`);
  }

  const campaignTitle = campaigns.find((c) => c.id === campaignId)?.title ?? "";
  const values = { first_name: preview?.sample?.firstName ?? "Alex", organisation: organisationName, campaign_title: campaignTitle };
  const canSend = preview !== null && preview.count > 0 && !preview.tooMany && body.trim().length > 0 && (channel === "sms" || subject.trim().length > 0);

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-navy">Send by</span>
          <select value={channel} onChange={(e) => { setChannel(e.target.value as "email" | "sms"); changed(); }} className={input}>
            <option value="email">Email</option>
            <option value="sms">SMS (simulated, nothing is really sent)</option>
          </select>
        </label>
        {templates.length > 0 && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-navy">Start from a template</span>
            <select value={templateId} onChange={(e) => pickTemplate(e.target.value)} className={input}>
              <option value="">No template</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
      </div>

      {channel === "email" && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-navy">Subject</span>
          <input value={subject} onChange={(e) => { setSubject(e.target.value); changed(); }} maxLength={LIMITS.subjectMax} aria-invalid={!!errors.subject} className={input} />
          {errors.subject && <span role="alert" className="text-give">{errors.subject}</span>}
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-navy">Message</span>
        <textarea value={body} onChange={(e) => { setBody(e.target.value); changed(); }} rows={9} aria-invalid={!!errors.body} className={input} />
        <span className="text-gray-500">You can use {PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")}. {channel === "email" ? "An unsubscribe link and your organisation's details are added at the bottom automatically." : `At most ${LIMITS.smsMax} characters.`}</span>
        {errors.body && <span role="alert" className="text-give">{errors.body}</span>}
      </label>

      <fieldset className="flex flex-col gap-3 rounded-lg border border-lavender p-4">
        <legend className="px-1 text-sm font-semibold text-navy">Who gets it</legend>
        <p className="text-sm text-gray-600">Only donors who agreed to {channel === "email" ? "email" : "SMS"} are included. Leave everything empty for all of them.</p>
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-navy">Tag</span>
            <input value={tag} onChange={(e) => { setTag(e.target.value); changed(); }} placeholder="for example: volunteer" className={input} />
            {errors.tag && <span role="alert" className="text-give">{errors.tag}</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-navy">Gave to campaign</span>
            <select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); changed(); }} className={input}>
              <option value="">Any</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            {errors.campaignId && <span role="alert" className="text-give">{errors.campaignId}</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-navy">Gave in the last (days)</span>
            <input value={days} onChange={(e) => { setDays(e.target.value.replace(/\D/g, "")); changed(); }} inputMode="numeric" className={`${input} w-32`} />
            {errors.givenInLastDays && <span role="alert" className="text-give">{errors.givenInLastDays}</span>}
          </label>
        </div>
        <button type="button" onClick={check} disabled={pending} className="w-fit rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender disabled:opacity-60">Check who gets it</button>
      </fieldset>

      {preview && (
        <section aria-label="Preview" className="flex flex-col gap-3 rounded-lg bg-lavender p-4" role="status">
          <p className="text-navy"><strong>{preview.count}</strong> {preview.count === 1 ? "person" : "people"} will get this.</p>
          {(preview.skippedNoConsent > 0 || preview.skippedNoContact > 0) && (
            <p className="text-sm text-gray-700">
              Left out: {preview.skippedNoConsent} did not agree to {channel === "email" ? "email" : "SMS"}, {preview.skippedNoContact} have no {channel === "email" ? "email address" : "phone number"}.
            </p>
          )}
          {preview.tooMany && <p role="alert" className="text-sm font-medium text-give">That is more than {2000} people. Narrow the audience (a tag or a campaign) and check again.</p>}
          {preview.count === 0 && <p className="text-sm text-gray-700">No one matches yet, so there is nothing to send.</p>}
          {preview.sample && (
            <div className="rounded-md bg-white p-3 text-sm">
              <p className="mb-1 text-gray-500">How it looks for {preview.sample.firstName} ({preview.sample.address}):</p>
              {channel === "email" && <p className="font-semibold text-navy">{fillTemplate(subject, values) || "(no subject yet)"}</p>}
              <p className="whitespace-pre-line">{fillTemplate(body, values) || "(no message yet)"}</p>
            </div>
          )}
        </section>
      )}

      {message && <p role="alert" className="text-sm font-medium text-give">{message}</p>}

      {!confirming ? (
        <button type="button" onClick={() => setConfirming(true)} disabled={!canSend || pending} className="w-fit rounded-md bg-navy px-5 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-50">
          {canSend ? "Review and send" : "Check who gets it first"}
        </button>
      ) : (
        <div className="flex max-w-xl flex-col gap-3 rounded-md border border-give p-4">
          <p className="text-sm">You are about to {channel === "email" ? "email" : "text"} <strong>{preview?.count}</strong> {preview?.count === 1 ? "person" : "people"}. It cannot be recalled once sending starts.</p>
          <div className="flex gap-3">
            <button type="button" onClick={send} disabled={pending} className="rounded-md bg-give px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">{pending ? "Queuing..." : "Send now"}</button>
            <button type="button" onClick={() => setConfirming(false)} disabled={pending} className="text-sm text-brand underline">Go back</button>
          </div>
        </div>
      )}
    </div>
  );
}
