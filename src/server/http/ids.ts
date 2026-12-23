import { z } from "zod";
import { NotFoundError } from "./errors";

/** An id taken from a URL. Anything that is not a UUID is answered as "not found". */
export function parseId(value: string, what = "Item"): string {
  const r = z.uuid().safeParse(value);
  if (!r.success) throw new NotFoundError(`${what} not found`);
  return r.data;
}
