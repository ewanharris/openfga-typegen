import { rel, type FgaModel } from "../model.fga";

const r: FgaModel["typeRelation"]["relation"] = rel.document.viewer;
export const t: FgaModel["writeTuple"] = { object: "document:readme", relation: rel.document.viewer, user: "user:anne" };
// @ts-expect-error folder has no editor
rel.folder.editor;
console.log(JSON.stringify({ r, t, folderViewer: rel.folder.viewer }));
