import type express from "express";
import type { MockDataStore } from "../data-store";
import type { MockAuthConfig } from "../auth";
import { resolveRequestUser } from "./auth";
import { applyFilter, applyLimit, sendObjects } from "../utils";

export function registerTasksHandlers(
  app: express.Application,
  dataStore: MockDataStore,
  authConfig: MockAuthConfig,
) {
  app.get("/rest/v0/:resource/:id/tasks", (req, res) => {
    // Like XO, the `me` alias resolves to the currently authenticated user.
    let id = req.params.id;
    if (req.params.resource === "users" && id === "me") {
      const result = resolveRequestUser(req, dataStore, authConfig);
      if ("status" in result) {
        return res.status(result.status).json({ error: result.error });
      }
      id = result.user.id;
    }
    const item = dataStore.findById(req.params.resource, id);
    if (!item) {
      return res.status(404).json({
        error: `no such ${req.params.resource} ${id}`,
        data: { id, type: req.params.resource },
      });
    }
    const tasks = dataStore
      .getResource("tasks")
      .filter(
        (t: any) =>
          t.properties?.objectId === id || t.properties?.params?.id === id,
      );
    const filteredTasks = applyFilter(tasks, req);
    sendObjects(res, req, applyLimit(filteredTasks, req), "/rest/v0/tasks");
  });
}
