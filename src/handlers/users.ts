import type express from "express";
import { v4 as uuid } from "uuid";
import type { MockDataStore } from "../data-store";
import type { MockAuthConfig } from "../auth";
import type {
  CreateUserBody,
  UpdateUserBody,
  UserPreferences,
  XoUser,
} from "../types";
import { applyFilter, applyLimit, sendObjects } from "../utils";
import { forbiddenOperation, resolveRequestUser } from "./auth";

// `OBFUSCATED_VALUE` of `@vates/obfuscate`.
const OBFUSCATED_VALUE = "obfuscated-q3oi6d9X8uenGvdLnHk2";

// `merge` of `@vates/obfuscate`: an incoming `OBFUSCATED_VALUE` keeps the
// stored value, anything else replaces it.
function merge(newValue: unknown, oldValue: unknown): unknown {
  if (newValue === OBFUSCATED_VALUE) return oldValue;
  if (
    newValue === null ||
    oldValue === null ||
    typeof newValue !== "object" ||
    typeof oldValue !== "object" ||
    Array.isArray(newValue) !== Array.isArray(oldValue)
  ) {
    return newValue;
  }
  const old = oldValue as Record<string, unknown>;
  return Array.isArray(newValue)
    ? newValue.map((v, i) => merge(v, old[i]))
    : Object.fromEntries(
        Object.entries(newValue).map(([k, v]) => [k, merge(v, old[k])]),
      );
}

// Like XO's `#normalizeUser(user, { obfuscate: true })`.
function view(user: XoUser): XoUser {
  const viewed = structuredClone(user);
  const preferences = (viewed.preferences ?? {}) as UserPreferences;
  if (viewed.pw_hash !== undefined) viewed.pw_hash = OBFUSCATED_VALUE;
  if (preferences.otp !== undefined) preferences.otp = OBFUSCATED_VALUE;
  if (preferences.xsCredentials?.apikey !== undefined) {
    preferences.xsCredentials.apikey = OBFUSCATED_VALUE;
  }
  return viewed;
}

// Fields a user synchronized by an auth provider cannot change
// (`getUserIdentityFields` in xo-server).
const IDENTITY_FIELDS = [
  "email",
  "firstname",
  "lastname",
  "name",
  "password",
  "username",
] as const;

/**
 * User endpoints of XO's user controller the generic Swagger CRUD cannot
 * express: the `me` alias (XO redirects it to the current user's id, the
 * simulator resolves it in place), secrets obfuscated on every read, and the
 * create/update rules of xo-server's `createUser`/`updateUser`.
 */
export function registerUserHandlers(
  app: express.Application,
  dataStore: MockDataStore,
  authConfig: MockAuthConfig,
) {
  // Sends the error and returns undefined when the user cannot be resolved.
  const findUser = (
    req: express.Request,
    res: express.Response,
  ): XoUser | undefined => {
    let { id } = req.params;
    if (id === "me") {
      const result = resolveRequestUser(req, dataStore, authConfig);
      if ("status" in result) {
        res.status(result.status).json({ error: result.error });
        return undefined;
      }
      id = result.user.id;
    }
    const user = dataStore.findById("users", id) as XoUser | undefined;
    if (!user) {
      res.status(404).json({
        error: `no such user ${id}`,
        data: { id, type: "user" },
      });
    }
    return user;
  };

  app.get("/rest/v0/users/:id", (req, res) => {
    const user = findUser(req, res);
    if (user) res.json(view(user));
  });

  app.patch("/rest/v0/users/:id", (req, res) => {
    const user = findUser(req, res);
    if (!user) return;
    const body = (req.body ?? {}) as UpdateUserBody;

    const current = resolveRequestUser(req, dataStore, authConfig);
    if (
      body.permission !== undefined &&
      "user" in current &&
      current.user.id === user.id
    ) {
      return res
        .status(403)
        .json(
          forbiddenOperation("update user", "cannot change own permission"),
        );
    }
    if (user.authProviders && Object.keys(user.authProviders).length > 0) {
      const unallowed = IDENTITY_FIELDS.filter(
        (key) => (body as Record<string, unknown>)[key] !== undefined,
      );
      if (unallowed.length > 0) {
        return res
          .status(403)
          .json(
            forbiddenOperation(
              "update user",
              `cannot change ${unallowed.join(" or ")} of synchronized user`,
            ),
          );
      }
    }

    const updates: Record<string, unknown> = {};
    const name = body.name?.trim();
    // XO stores the name as the email.
    if (name) Object.assign(updates, { name, email: name });
    if (body.firstname !== undefined) updates.firstname = body.firstname;
    if (body.lastname !== undefined) updates.lastname = body.lastname;
    const username = body.username?.trim();
    if (username) updates.username = username;
    if (body.permission) updates.permission = body.permission;
    if (body.password !== undefined) updates.pw_hash = body.password;
    if (body.preferences !== undefined) {
      // Like XO, preferences are replaced as a whole, except OTP (managed by
      // the enable_otp/disable_otp actions); a null value removes one.
      const stored = (user.preferences ?? {}) as UserPreferences;
      const merged = merge(body.preferences, stored) as Record<string, unknown>;
      updates.preferences = Object.fromEntries(
        Object.entries({ ...merged, otp: stored.otp }).filter(
          ([, v]) => v != null,
        ),
      );
    }
    dataStore.updateItem("users", user.id, updates);
    res.status(204).end();
  });

  app.delete("/rest/v0/users/:id", (req, res) => {
    const user = findUser(req, res);
    if (!user) return;
    dataStore.deleteItem("users", user.id);
    res.status(204).end();
  });

  app.post("/rest/v0/users", (req, res) => {
    const body = (req.body ?? {}) as CreateUserBody;
    // XO's request validation (tsoa) answers 422 `invalid parameters`.
    for (const field of ["name", "password"] as const) {
      if (typeof body[field] !== "string") {
        return res.status(422).json({
          error: "invalid parameters",
          data: { [`body.${field}`]: { message: `'${field}' is required` } },
        });
      }
    }
    // XO stores the name as the email; email and username are unique.
    const users = dataStore.getResource("users") as XoUser[];
    const conflict = users.find(
      (u) =>
        u.email === body.name ||
        (body.username !== undefined &&
          (u as { username?: string }).username === body.username),
    );
    if (conflict) {
      return res.status(409).json({
        error: "user already exists",
        data: { objectId: conflict.id, objectType: "user" },
      });
    }
    const id = uuid();
    const user = {
      id,
      name: body.name,
      email: body.name,
      ...(body.firstname !== undefined && { firstname: body.firstname }),
      ...(body.lastname !== undefined && { lastname: body.lastname }),
      ...(body.username !== undefined && { username: body.username }),
      permission: body.permission ?? "none",
      groups: [],
      preferences: {},
      pw_hash: body.password,
    } as unknown as XoUser;
    dataStore.addItem("users", user);
    res.status(201).json({ id });
  });

  app.get("/rest/v0/users", (req, res) => {
    const users = applyFilter(dataStore.getResource("users"), req) as XoUser[];
    sendObjects(res, req, applyLimit(users, req).map(view), "/rest/v0/users");
  });
}
