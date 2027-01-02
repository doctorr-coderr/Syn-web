// Custom domains (Plus). Runs before every page. Requests on Syn's own host go straight through; requests on a
// verified custom domain are rewritten to that organisation's public campaign pages; anything else on a foreign
// host is a 404. The decision logic lives in server/domains/routing.ts (tested without Next.js).
import { NextResponse, type NextRequest } from "next/server";
import { databaseRoutingDeps } from "@/server/domains/lookup";
import { appHost } from "@/server/domains/hostname";
import { decideRoute } from "@/server/domains/routing";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export async function proxy(req: NextRequest) {
  const own = [appHost(), "localhost", "127.0.0.1", "[::1]"];
  const host = req.headers.get("host");
  let decision;
  try {
    decision = await decideRoute(host, req.nextUrl.pathname, own, databaseRoutingDeps);
  } catch {
    // Database trouble must not take Syn's own site down; a foreign host just gets a 503.
    const foreign = host && !own.includes(host.toLowerCase().replace(/:\d+$/, ""));
    return foreign ? new NextResponse("Temporarily unavailable", { status: 503 }) : NextResponse.next();
  }
  if (decision.kind === "pass") return NextResponse.next();
  if (decision.kind === "notFound") return new NextResponse("Not found", { status: 404 });
  const url = req.nextUrl.clone();
  url.pathname = decision.path;
  return NextResponse.rewrite(url);
}
