// The public page /c/<slug> is cached for up to 60 seconds under the tag "campaign:<slug>".
// Whenever staff change a campaign, the route handler calls refreshPublicPage so the change shows
// on the very next visit. { expire: 0 } means stale content is never served (updateTag, the other
// option, only works in Server Actions, which this project does not use yet).
import { revalidateTag } from "next/cache";

export const campaignTag = (slug: string) => `campaign:${slug}`;

export function refreshPublicPage(...slugs: string[]): void {
  for (const slug of new Set(slugs)) revalidateTag(campaignTag(slug), { expire: 0 });
}
