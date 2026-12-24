"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { sendJson } from "@/lib/api";
import { centsToInput, parseDollarsToCents } from "@/lib/money";

export type CampaignFormValues = {
  id?: string;
  title: string;
  story: string;
  slug?: string;
  goalCents: number;
  suggestedAmountsCents: number[];
  allowCoverFees: boolean;
  /** True once the campaign has been published: the address can no longer change. */
  slugLocked?: boolean;
};

const EMPTY: CampaignFormValues = { title: "", story: "", goalCents: 0, suggestedAmountsCents: [2500, 5000, 10000], allowCoverFees: true };

/** Create (no id) or edit (with id) a campaign. Money is typed in dollars and sent as whole cents. */
export default function CampaignForm({ initial = EMPTY }: { initial?: CampaignFormValues }) {
  const router = useRouter();
  const editing = Boolean(initial.id);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage("");
    setSaved(false);

    // Dollars typed by a person -> integer cents, with no floating point step (see src/lib/money.ts).
    const problems: Record<string, string> = {};
    const goalText = String(form.get("goal") ?? "").trim();
    const goalCents = goalText === "" ? 0 : parseDollarsToCents(goalText);
    if (goalCents === null) problems.goalCents = "Enter an amount like 5000 or 5000.50";
    const amounts: number[] = [];
    for (const part of String(form.get("amounts") ?? "").split(/\s+/).filter(Boolean)) {
      const cents = parseDollarsToCents(part);
      if (cents === null) problems.suggestedAmountsCents = `"${part}" is not an amount. Use numbers separated by spaces, like 25 50 100`;
      else amounts.push(cents);
    }
    if (Object.keys(problems).length > 0) {
      setFields(problems);
      return;
    }
    setFields({});

    const body: Record<string, unknown> = {
      title: form.get("title"),
      story: form.get("story"),
      goalCents,
      suggestedAmountsCents: amounts,
      allowCoverFees: form.get("allowCoverFees") === "on",
    };
    const slug = String(form.get("slug") ?? "").trim();
    if (editing && !initial.slugLocked && slug) body.slug = slug;

    setPending(true);
    const result = editing
      ? await sendJson<{ campaign: { id: string } }>("PATCH", `/api/v1/campaigns/${initial.id}`, body)
      : await sendJson<{ campaign: { id: string } }>("POST", "/api/v1/campaigns", body);
    setPending(false);

    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    if (editing) {
      setSaved(true);
      router.refresh();
    } else {
      router.push(`/campaigns/${result.data.campaign.id}`);
      router.refresh();
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex max-w-2xl flex-col gap-4" noValidate>
      <Field label="Title" name="title" defaultValue={initial.title} required maxLength={120} error={fields.title} />

      <div className="flex flex-col gap-1">
        <label htmlFor="story" className="text-sm font-medium text-navy">Story</label>
        <textarea
          id="story"
          name="story"
          rows={8}
          defaultValue={initial.story}
          maxLength={10000}
          aria-invalid={fields.story ? true : undefined}
          aria-describedby="story-message"
          className={"rounded-md border px-3 py-2 text-foreground focus:outline-2 focus:outline-brand " + (fields.story ? "border-give" : "border-gray-300")}
        />
        <p id="story-message" className={"text-sm " + (fields.story ? "text-give" : "text-gray-500")}>
          {fields.story ?? "Tell donors who you help and what their gift does. Needed before you can publish."}
        </p>
      </div>

      <Field
        label="Goal in dollars"
        name="goal"
        inputMode="decimal"
        defaultValue={initial.goalCents ? centsToInput(initial.goalCents) : ""}
        hint="Leave empty for no goal"
        error={fields.goalCents}
      />
      <Field
        label="Suggested amounts in dollars"
        name="amounts"
        inputMode="decimal"
        defaultValue={initial.suggestedAmountsCents.map(centsToInput).join(" ")}
        hint="Separate with spaces, for example 25 50 100. At least one is needed to publish."
        error={fields.suggestedAmountsCents}
      />

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="allowCoverFees" defaultChecked={initial.allowCoverFees} className="h-4 w-4" />
        Let donors choose to cover the fees
      </label>

      {editing && (
        <Field
          label="Public address"
          name="slug"
          defaultValue={initial.slug}
          disabled={initial.slugLocked}
          hint={initial.slugLocked ? "The address cannot change after the campaign has been published." : "Lower-case letters, digits and dashes. Fixed once you publish."}
          error={fields.slug}
        />
      )}

      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">{message}</p>
      )}
      {saved && <p role="status" className="text-sm text-navy">Saved.</p>}

      <div className="flex items-center gap-4">
        <SubmitButton pending={pending}>{editing ? "Save changes" : "Create campaign"}</SubmitButton>
        <Link href="/campaigns" className="text-sm text-brand underline">Back to campaigns</Link>
      </div>
    </form>
  );
}
