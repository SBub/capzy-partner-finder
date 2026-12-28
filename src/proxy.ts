import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";

/**
 * The two addresses that are open without the password, because a machine calls them and cannot sign in.
 * Exactly these paths and methods, nothing wider. Each has its own lock, checked in the route itself:
 *   the transcript webhook    the signature made with WEBHOOK_SECRET
 *   the job runner's address  the runner's signature, made with INNGEST_SIGNING_KEY and checked by `serve`
 */
const OPEN_TO_MACHINES: Record<string, string[]> = {
  "/api/webhooks/transcript": ["POST"],
  "/api/inngest": ["GET", "POST", "PUT"],
};

/**
 * The gate. Every page and API route needs a valid signed session cookie.
 * Server actions check the session again themselves, because this file alone is not enough.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    Object.hasOwn(OPEN_TO_MACHINES, pathname) &&
    OPEN_TO_MACHINES[pathname].includes(request.method)
  )
    return NextResponse.next();
  const session = verifySession(
    request.cookies.get(SESSION_COOKIE)?.value,
    process.env.SESSION_SECRET,
  );
  const isApi = pathname.startsWith("/api/");

  if (!session) {
    if (pathname === "/login") return NextResponse.next();
    if (isApi) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (!session.name || !session.role) {
    if (pathname === "/welcome") return NextResponse.next();
    if (isApi)
      return NextResponse.json({ error: "Please tell us your name first." }, { status: 401 });
    return NextResponse.redirect(new URL("/welcome", request.url));
  }
  if (pathname === "/login" || pathname === "/welcome") {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
