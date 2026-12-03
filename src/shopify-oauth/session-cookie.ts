import { Request, Response } from 'express';

export const SESSION_COOKIE = 'smart_search_session';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The merchant session travels as a cookie rather than a query parameter.
 *
 * A credential in a URL is copied into browser history, into anything that
 * logs request lines — Azure Container Apps does — and into a link the
 * merchant might paste to support. The cookie keeps it out of all three.
 *
 * `SameSite=Lax` is what makes this safe to rely on: it still arrives on the
 * top-level GET that Shopify uses to open the app, but it is withheld from
 * cross-site POSTs, which is the shape a CSRF attempt on the billing form
 * would take.
 */
export function setSessionCookie(res: Response, session: string): void {
  res.cookie(SESSION_COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: MAX_AGE_MS,
    path: '/',
  });
}

/**
 * Reads the session straight from the Cookie header.
 *
 * Parsed here rather than with cookie-parser: one header is not worth a
 * dependency in the install path, which is the most security-sensitive code in
 * the service.
 */
export function readSessionCookie(req: Request): string | null {
  const header = req.headers?.cookie;
  if (!header) return null;

  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    if (pair.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const value = pair.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value) || null;
    } catch {
      return value || null;
    }
  }
  return null;
}
