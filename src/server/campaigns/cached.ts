// The cached public lookup, shared by the public page and the embed page. Tagged "campaign:<slug>" so staff changes
// (refreshPublicPage) show on the next visit. Returns data only; callers decide about notFound().
import { cacheLife, cacheTag } from "next/cache";
import { campaignTag } from "./cache";
import { getPublicCampaignView } from "./campaigns";

export async function getCampaignCached(slug: string) {
  "use cache";
  cacheLife({ revalidate: 60 });
  cacheTag(campaignTag(slug));
  return getPublicCampaignView(slug);
}
