// Turns an authorization model into the sorted form that types are generated from.
//
// Input is the JSON AuthorizationModel produced by
// @openfga/syntax-transformer (snake_case, the same shape as the API).

export interface UserTypeRef {
  type: string;
  relation: string;
  wildcard: boolean;
  condition: string;
}
export interface Relation {
  name: string;
  allowedUsers: UserTypeRef[];
}
export interface Type {
  name: string;
  relations: Relation[];
}
export interface ConditionParam {
  name: string;
  type: string;
}
export interface Condition {
  name: string;
  parameters: ConditionParam[];
}
export interface Model {
  types: Type[];
  conditions: Condition[];
}

/**
 * The parts of the JSON AuthorizationModel that the mapper reads. The transformer
 * takes its own type from @openfga/sdk, which it doesn't install.
 */
export interface AuthorizationModel {
  schema_version?: string;
  type_definitions?: TypeDefinition[];
  conditions?: Record<string, ConditionDefinition>;
}
export interface TypeDefinition {
  type?: string;
  relations?: Record<string, unknown>;
  metadata?: { relations?: Record<string, { directly_related_user_types?: RelationReference[] }> };
}
export interface RelationReference {
  type?: string;
  relation?: string;
  wildcard?: object;
  condition?: string;
}
export interface ConditionDefinition {
  name?: string;
  parameters?: Record<string, ParamType>;
}
export interface ParamType {
  type_name: string;
  generic_types?: ParamType[];
}

// Not localeCompare, so that the order doesn't depend on the machine's locale.
const byteCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * From converts an AuthorizationModel (JSON form) into the generator IR.
 * Assumes the model already passed validation.
 */
export function from(m: AuthorizationModel | null | undefined): Model {
  if (m == null) {
    throw new Error("generate: nil authorization model");
  }

  const types = (m.type_definitions ?? []).map((td) => {
    try {
      return lowerType(td);
    } catch (err) {
      throw new Error(`lowering type ${JSON.stringify(td.type ?? "")}: ${errorMessage(err)}`, { cause: err });
    }
  });
  types.sort((a, b) => byteCompare(a.name, b.name));

  const conds = m.conditions ?? {};
  const conditions = Object.keys(conds)
    .sort(byteCompare)
    .map((name) => {
      try {
        return lowerCondition(conds[name]!);
      } catch (err) {
        throw new Error(`lowering condition ${JSON.stringify(name)}: ${errorMessage(err)}`, { cause: err });
      }
    });

  return { types, conditions };
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

function lowerType(td: TypeDefinition): Type {
  const t: Type = { name: td.type ?? "", relations: [] };
  const relNames = Object.keys(td.relations ?? {}).sort(byteCompare);
  const metaRelations = td.metadata?.relations ?? {};

  for (const name of relNames) {
    const meta = metaRelations[name];
    if (meta === undefined || meta === null) {
      throw new Error(
        `relation ${JSON.stringify(name)} has no type restrictions (schema 1.0 models are not supported)`,
      );
    }
    t.relations.push({
      name,
      allowedUsers: (meta.directly_related_user_types ?? []).map(lowerUserTypeRef),
    });
  }
  return t;
}

function lowerUserTypeRef(ref: RelationReference): UserTypeRef {
  const out = { type: ref.type ?? "", relation: "", wildcard: false, condition: ref.condition ?? "" };
  // Proto oneof: relation_or_wildcard. In JSON, either `relation` or `wildcard: {}`.
  if (ref.relation) {
    out.relation = ref.relation;
  } else if (ref.wildcard !== undefined && ref.wildcard !== null) {
    out.wildcard = true;
  }
  return out;
}

function lowerCondition(c: ConditionDefinition): Condition {
  const params = c.parameters ?? {};
  const parameters = Object.keys(params)
    .sort(byteCompare)
    .map((name) => {
      try {
        return { name, type: lowerParamType(params[name]!) };
      } catch (err) {
        throw new Error(`parameter ${JSON.stringify(name)}: ${errorMessage(err)}`, { cause: err });
      }
    });
  return { name: c.name ?? "", parameters };
}

const PARAM_TYPE_NAMES: Record<string, string> = {
  TYPE_NAME_STRING: "string",
  TYPE_NAME_INT: "int",
  TYPE_NAME_UINT: "uint",
  TYPE_NAME_DOUBLE: "double",
  TYPE_NAME_BOOL: "bool",
  TYPE_NAME_TIMESTAMP: "timestamp",
  TYPE_NAME_DURATION: "duration",
  TYPE_NAME_IPADDRESS: "ipaddress",
  TYPE_NAME_ANY: "any",
  TYPE_NAME_LIST: "list",
  TYPE_NAME_MAP: "map",
};

function lowerParamType(p: ParamType): string {
  const base = PARAM_TYPE_NAMES[p.type_name];
  if (base === undefined) {
    throw new Error(`unknown condition parameter type: ${p.type_name}`);
  }
  const generics = p.generic_types ?? [];
  switch (p.type_name) {
    case "TYPE_NAME_LIST":
      if (generics.length !== 1) throw new Error(`list expects 1 generic type, got ${generics.length}`);
      return `list<${lowerParamType(generics[0]!)}>`;
    case "TYPE_NAME_MAP":
      // CEL maps are always string-keyed in practice.
      if (generics.length !== 1) throw new Error(`map expects 1 generic type, got ${generics.length}`);
      return `map<string,${lowerParamType(generics[0]!)}>`;
    default:
      return base;
  }
}
