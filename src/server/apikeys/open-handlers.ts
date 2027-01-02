// What each donor API route does once the key has been accepted. The route files only connect these to an address and a
// scope, so tests can run the same code through runOpenRequest without the Next.js route files.
import { parseId } from "../http/ids";
import { readJson } from "../http/parse";
import type { KeyAuth } from "./guard";
import { openGetDonor, openListDonors, openListGifts, upsertOpenDonor } from "./open-data";

const query = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

export const listDonorsHandler = async (req: Request, auth: KeyAuth) =>
  Response.json(await openListDonors(auth.orgId, query(req)));

export const createDonorHandler = async (req: Request, auth: KeyAuth) => {
  const { donor, created } = await upsertOpenDonor(auth.orgId, await readJson(req));
  return Response.json({ donor, created }, { status: created ? 201 : 200 });
};

export const getDonorHandler = async (_req: Request, auth: KeyAuth, ctx: { params: Promise<{ id: string }> }) =>
  Response.json({ donor: await openGetDonor(auth.orgId, parseId((await ctx.params).id, "Donor")) });

export const listGiftsHandler = async (req: Request, auth: KeyAuth) =>
  Response.json(await openListGifts(auth.orgId, query(req)));
