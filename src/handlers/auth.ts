import type express from "express";
import type { MockDataStore } from "../data-store";
import type { MockAuthConfig } from "../auth";
import {
  TOKENS_COLLECTION,
  authenticateRequest,
  extractToken,
  issueToken,
  resolveLoginUser,
} from "../auth";
import type {
  CreateAuthTokenBody,
  XoAuthenticationToken,
  XoUser,
} from "../types";
import { applyFilter, applyLimit } from "../utils";

/**
 * Auth endpoints for XO's token login flow:
 *
 * - `POST /users/:id/authentication_tokens` — HTTP Basic login, returns 201
 *   `{ token: { id, ... } }`. `:id` must be `me` or the user's own id. Also
 *   mounted under `/users/authentication_tokens` (deprecated form).
 * - `GET  /users/:id/authentication_tokens` — the user's own tokens (`me` or
 *   their id).
 * - `DELETE /users/me/authentication_tokens/:id` — revoke a token (logout).
 *   Simulator extension: not part of the XO OpenAPI contract.
 */
export function registerAuthHandlers(
  app: express.Application,
  dataStore: MockDataStore,
  config: MockAuthConfig,
) {
  // Like XO, the token is created for the authenticated user, whichever
  // method (basic credentials or a token cookie) authenticated the request.
  const createToken = (req: express.Request, res: express.Response) => {
    if (!extractToken(req) && !req.headers.authorization) {
      return res.status(401).json({ error: "invalid credentials" });
    }
    const result = resolveRequestUser(req, dataStore, config);
    if ("status" in result) {
      return res.status(result.status).json({ error: result.error });
    }
    const { user } = result;

    const pathId = req.params.id;
    if (pathId !== undefined && pathId !== "me" && pathId !== user.id) {
      return res
        .status(403)
        .json(
          forbiddenOperation(
            "create authentication token",
            "you can only create token for yourself",
          ),
        );
    }

    const body = (req.body ?? {}) as CreateAuthTokenBody;

    // Like XO's `createAuthenticationToken`: these are plain errors there, so
    // the REST API answers 500.
    let duration = config.tokenTtlMs;
    if (body.expiresIn !== undefined) {
      const parsed = parseDuration(body.expiresIn);
      if (parsed === undefined) {
        return res
          .status(500)
          .json({ error: `not a valid duration: ${body.expiresIn}` });
      }
      if (parsed < 60e3) {
        return res
          .status(500)
          .json({ error: `invalid expiresIn duration: ${body.expiresIn}` });
      }
      if (parsed > MAX_TOKEN_VALIDITY_MS) {
        return res
          .status(500)
          .json({ error: `too high expiresIn duration: ${body.expiresIn}` });
      }
      duration = parsed;
    }
    const now = Date.now();

    // Like XO, a client id is unique per user: a live token with the same
    // client id is updated (same secret, new description and expiration), an
    // expired one is replaced by a new token.
    const clientId = body.client?.id;
    const previous =
      clientId === undefined
        ? undefined
        : (dataStore
            .getResource(TOKENS_COLLECTION)
            .find(
              (t: XoAuthenticationToken) =>
                t.user_id === user.id && t.client?.id === clientId,
            ) as XoAuthenticationToken | undefined);
    if (previous && previous.expiration > now) {
      const token = dataStore.updateItem(TOKENS_COLLECTION, previous.id, {
        description: body.description,
        expiration: now + duration,
      });
      return res.status(201).json({ token });
    }
    if (previous) {
      dataStore.deleteItem(TOKENS_COLLECTION, previous.id);
    }

    const token = issueToken(dataStore, config, {
      user,
      description: body.description,
      client: body.client,
      now,
      expiration: now + duration,
    });

    return res.status(201).json({ token });
  };

  app.post("/rest/v0/users/authentication_tokens", createToken);
  app.post("/rest/v0/users/:id/authentication_tokens", createToken);

  // "You can only see your own authentication tokens."
  app.get("/rest/v0/users/:id/authentication_tokens", (req, res) => {
    const result = resolveRequestUser(req, dataStore, config);
    if ("status" in result) {
      return res.status(result.status).json({ error: result.error });
    }
    const { user } = result;
    const userId = req.params.id === "me" ? user.id : req.params.id;
    if (!dataStore.findById("users", userId)) {
      return res.status(404).json({
        error: `no such user ${userId}`,
        data: { id: userId, type: "user" },
      });
    }
    if (userId !== user.id) {
      return res
        .status(403)
        .json(
          forbiddenOperation(
            "get authentication tokens",
            "can only see own authentication tokens",
          ),
        );
    }
    // Like XO, expired tokens are not listed.
    const now = Date.now();
    const tokens = dataStore
      .getResource(TOKENS_COLLECTION)
      .filter(
        (t: XoAuthenticationToken) =>
          t.user_id === user.id && !(t.expiration < now),
      );
    res.json(applyLimit(applyFilter(tokens, req), req));
  });

  // Revoke a token (logout).
  app.delete("/rest/v0/users/me/authentication_tokens/:id", (req, res) => {
    const result = resolveRequestUser(req, dataStore, config);
    if ("status" in result) {
      return res.status(result.status).json({ error: result.error });
    }
    const { user } = result;
    const token = dataStore.findById(TOKENS_COLLECTION, req.params.id) as
      | XoAuthenticationToken
      | undefined;
    // Only the token owner (or an admin) may revoke; 404 otherwise to avoid
    // leaking token existence.
    if (!token || (token.user_id !== user.id && user.permission !== "admin")) {
      return res.status(404).json({
        error: `no such authentication token ${req.params.id}`,
        data: { id: req.params.id, type: "authentication-token" },
      });
    }
    dataStore.deleteItem(TOKENS_COLLECTION, req.params.id);
    res.json({ success: true });
  });
}

/**
 * Resolves the user for the `/users/me` endpoints.
 *
 * Explicit failures from `authenticateRequest` (e.g. 400 for a cookie plus an
 * `Authorization` header) are returned as-is, with one accept-any exception:
 * the XO 6 web UI stores an opaque XO 5 token (pasted into its `/dev/token`
 * page) that the simulator never issued, so it won't resolve to a stored token.
 * Such requests, and requests without credentials, are bound to the default
 * admin, matching how logins resolve, so the web UI's account panel works
 * without a real login round-trip.
 */
export function resolveRequestUser(
  req: express.Request,
  dataStore: MockDataStore,
  config: MockAuthConfig,
): { user: XoUser } | { status: 400 | 401; error: string } {
  const result = authenticateRequest(req, dataStore, config);
  const token = extractToken(req);
  const unknownToken =
    "status" in result && result.status === 401 && token !== null;
  const user =
    "user" in result && result.user
      ? result.user
      : config.allowAny && ("user" in result || unknownToken)
        ? resolveLoginUser(dataStore, "")
        : undefined;

  if (user) {
    // Like XO, the token a request presents is one of the user's tokens:
    // store a static or accept-any token so it is listed (and can be used).
    if (token && !dataStore.findById(TOKENS_COLLECTION, token)) {
      issueToken(dataStore, config, { user, id: token, now: Date.now() });
    }
    return { user };
  }

  return "status" in result
    ? result
    : { status: 401, error: "invalid credentials" };
}

// Default `maxTokenValidity` of xo-server's config.toml ('0.5 year').
const MAX_TOKEN_VALIDITY_MS = 0.5 * 365.25 * 86_400_000;

// Same grammar as the `ms` package that XO's `@vates/parse-duration` uses:
// a number is milliseconds, a string is "<number> [unit]" ("1 hour", "2d",
// "60" = 60 ms).
const DURATION_UNITS: [RegExp, number][] = [
  [/^(years?|yrs?|y)$/, 365.25 * 86_400_000],
  [/^(weeks?|w)$/, 7 * 86_400_000],
  [/^(days?|d)$/, 86_400_000],
  [/^(hours?|hrs?|h)$/, 3_600_000],
  [/^(minutes?|mins?|m)$/, 60_000],
  [/^(seconds?|secs?|s)$/, 1_000],
  [/^(milliseconds?|msecs?|ms|)$/, 1],
];
function parseDuration(value: string | number): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || value.length > 100) return undefined;
  const match = /^(-?(?:\d+)?\.?\d+) *([a-z]*)$/i.exec(value);
  if (!match) return undefined;
  const unit = DURATION_UNITS.find(([re]) => re.test(match[2].toLowerCase()));
  return unit && parseFloat(match[1]) * unit[1];
}

/** XO's `forbiddenOperation` API error body (`xo-common/api-errors`). */
export function forbiddenOperation(operation: string, reason: string) {
  return {
    error: `forbidden operation: ${operation}`,
    data: { operation, reason },
  };
}
