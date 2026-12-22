import { InvalidError } from "./errors";

/** Read a JSON request body. A missing or broken body is an "invalid" error, not a crash. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new InvalidError("The request body must be JSON");
  }
}
