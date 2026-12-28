import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";

/**
 * The one address that is open without the password: the transcript webhook. A recording tool cannot
 * sign in; its lock is the signature checked in the route itself. Exactly this path and this method, nothing wider.
 */
const TRANSCRIPT_WEBHOOK_PATH = "/api/webhooks/transcript";

/**
 * The gate. Every page and API route needs a valid signed session cookie.
 * Server actions check the session again themselves, because this file alone is not enough.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === TRANSCRIPT_WEBHOOK_PATH && request.method === "POST") return NextResponse.next();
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
