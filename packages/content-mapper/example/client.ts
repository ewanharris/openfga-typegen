import { OpenFgaClient } from "@openfga/sdk";
import type { TypedClient } from "@awam/openfga-content-mapper/client";
import type { FgaModel } from "./model.fga";

const fga = new OpenFgaClient({ apiUrl: "http://localhost:8080" }) as TypedClient<FgaModel>;

export async function examples() {
  await fga.check({ object: "document:readme", relation: "can_view", user: "user:anne" });
  // @ts-expect-error folders have no "can_view"
  await fga.check({ object: "folder:plans", relation: "can_view", user: "user:anne" });

  await fga.writeTuples([{ object: "document:readme", relation: "viewer", user: "user:*" }]);
  // @ts-expect-error "editor" doesn't allow wildcards
  await fga.writeTuples([{ object: "document:readme", relation: "editor", user: "user:*" }]);
  // @ts-expect-error "can_view" is computed, so you can't write it
  await fga.writeTuples([{ object: "document:readme", relation: "can_view", user: "user:anne" }]);

  const { objects } = await fga.listObjects({ type: "document", relation: "viewer", user: "user:anne" });
  const documents: `document:${string}`[] = objects;
  // @ts-expect-error these are documents, not folders
  const folders: `folder:${string}`[] = objects;

  return { documents, folders };
}
