import { InvalidError } from "../http/errors";
import { readJson } from "../http/parse";
import { MAX_BYTES } from "./parse";

/** A file travels as JSON text. Refuse an oversized body before reading it. */
export async function readImportBody(req: Request): Promise<unknown> {
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES + 64 * 1024) throw new InvalidError("The file is too large. The limit is 5 MB.");
  return readJson(req);
}
