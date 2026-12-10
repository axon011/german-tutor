/**
 * Shared plumbing for the /api/me/* route handlers: who is asking, and what
 * did they send. Both return either the value or a ready-made error Response,
 * so a handler reads as a straight line.
 */

import type { z } from "zod";
import { auth, getUserId } from "../auth";
import { bodyErrorResponse, readJsonCapped } from "../guard/body";
import { isBetaLogin } from "../path/beta";

export async function requireUser(): Promise<string | Response> {
  const userId = await getUserId();
  return userId ?? Response.json({ error: "Not signed in" }, { status: 401 });
}

/**
 * requireUser plus the beta allow-list. Non-beta accounts get the same 404 an
 * unknown route would, so the learning path is invisible to them rather than
 * "forbidden".
 */
export async function requireBetaUser(): Promise<string | Response> {
  const userId = await requireUser();
  if (userId instanceof Response) return userId;
  let login: string | undefined;
  try {
    login = (await auth())?.user?.login;
  } catch {
    login = undefined;
  }
  if (!isBetaLogin(login))
    return Response.json({ error: "Not found" }, { status: 404 });
  return userId;
}

/**
 * Read and validate a JSON body. The byte cap is enforced while the body
 * streams in (lib/guard/body.ts), so an oversized body is never buffered.
 */
export async function readBody<S extends z.ZodType>(
  req: Request,
  schema: S,
  maxBytes: number,
): Promise<z.infer<S> | Response> {
  let json: unknown;
  try {
    json = await readJsonCapped(req, maxBytes);
  } catch (err) {
    return bodyErrorResponse(err);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", issues: parsed.error.issues.length },
      { status: 400 },
    );
  }
  return parsed.data;
}
