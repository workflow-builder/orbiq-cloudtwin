import { z } from "zod";
const field = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const scope = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const snapshotSchema = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    capturedAt: z.string().datetime(),
    provider: z.enum(["azure", "aws", "gcp"]),
    account: scope,
    scope,
    missing: z.array(field).max(20).optional(),
    checks: z
      .array(
        z.union([
          z
            .object({ kind: field, count: z.number().int().min(0).max(5000) })
            .strict(),
          z.object({ kind: field, error: field }).strict(),
        ]),
      )
      .min(1)
      .max(20)
      .optional(),
    connections: z
      .array(
        z
          .object({
            source: z.string().min(1).max(1024),
            target: z.string().min(1).max(1024),
            kind: z.enum(["peering", "attachment", "dependency"]),
          })
          .strict(),
      )
      .max(5000)
      .optional(),
    resources: z
      .array(
        z
          .object({
            id: z
              .string()
              .min(1)
              .max(1024)
              .regex(/^[^\x00-\x1f\x7f]+$/),
            name: field,
            region: field,
            type: field,
            state: field,
            category: field.optional(),
            subscription: field.optional(),
            management: field.optional(),
            environment: field.optional(),
            role: field.optional(),
            group: field.optional(),
          })
          .strict(),
      )
      .max(5000),
  })
  .strict()
  .refine((s) => {
    const ids = new Set(s.resources.map((r) => r.id));
    const seen = new Set<string>();
    return (s.connections ?? []).every((c) => {
      const key = JSON.stringify([c.source, c.target, c.kind]);
      if (
        seen.has(key) ||
        c.source === c.target ||
        !ids.has(c.source) ||
        !ids.has(c.target)
      )
        return false;
      seen.add(key);
      return true;
    });
  })
  .refine(
    (s) => new Set(s.resources.map((r) => r.id)).size === s.resources.length,
  )
  .refine(
    (s) =>
      !s.checks ||
      (new Set(s.checks.map((c) => c.kind)).size === s.checks.length &&
        s.checks.reduce((n, c) => n + ("count" in c ? c.count : 0), 0) ===
          s.resources.length &&
        s.checks.every((c) => "error" in c === !!s.missing?.includes(c.kind))),
  );
export type Snapshot = z.infer<typeof snapshotSchema>;
export const source = (s: Snapshot) =>
  JSON.stringify([s.provider, s.account, s.scope]);
export const labels = {
  azure: "Microsoft Azure",
  aws: "AWS",
  gcp: "Google Cloud",
};

export type Resource = Snapshot["resources"][number];
export const columns = {
  name: "Name",
  type: "Type",
  region: "Region",
  state: "State",
  category: "Category",
  subscription: "Subscription",
  management: "Management group",
  environment: "Environment",
  role: "Role",
  group: "Resource group",
  id: "ID",
};
export type Column = keyof typeof columns;
export const keys = Object.keys(columns) as Column[];
export const facets = keys.filter((k) => k !== "id" && k !== "name");
export type Change = {
  id: string;
  name: string;
  field: string;
  previous: string;
  current: string;
};
export function changes(now: Snapshot, before?: Snapshot): Change[] {
  if (!before || source(now) !== source(before)) return [];
  const old = new Map(before.resources.map((r) => [r.id, r]));
  const rows: Change[] = [];
  for (const r of now.resources) {
    const prev = old.get(r.id);
    const common = { id: r.id, name: r.name };
    if (!prev) {
      if (!before.missing?.includes(r.category ?? r.type))
        rows.push({
          ...common,
          field: "Newly visible",
          previous: "—",
          current: r.type,
        });
    } else
      for (const k of keys) {
        if (prev[k] !== r[k])
          rows.push({
            ...common,
            field: columns[k],
            previous: prev[k] ?? "—",
            current: r[k] ?? "—",
          });
      }
    old.delete(r.id);
  }
  for (const r of old.values())
    if (!now.missing?.includes(r.category ?? r.type))
      rows.push({
        id: r.id,
        name: r.name,
        field: "No longer visible",
        previous: r.type,
        current: "—",
      });
  // An omitted link list means unknown. Only compare two declared sets.
  if (now.connections && before.connections) {
    const encode = (c: NonNullable<Snapshot["connections"]>[number]) =>
      JSON.stringify([c.source, c.target, c.kind]);
    for (const [a, b, added] of [
      [now, before, true],
      [before, now, false],
    ] as const) {
      const other = new Set(b.connections!.map(encode));
      const names = new Map(a.resources.map((r) => [r.id, r.name]));
      for (const link of a.connections!) {
        if (other.has(encode(link))) continue;
        const target = names.get(link.target) ?? link.target;
        rows.push({
          id: link.source,
          name: names.get(link.source) ?? link.source,
          field: "Declared " + link.kind,
          previous: added ? "—" : target,
          current: added ? target : "—",
        });
      }
    }
  }
  return rows;
}
export const viewSchema = z
  .object({
    name: field.max(60),
    search: z.string().max(150),
    group: z.enum([
      "type",
      "region",
      "state",
      "category",
      "subscription",
      "management",
      "environment",
      "role",
      "group",
    ]),
    filters: z
      .record(z.string(), z.array(field).max(100))
      .refine((o) => Object.keys(o).every((k) => facets.some((f) => f === k))),
  })
  .strict();
export type View = z.infer<typeof viewSchema>;
export const emptyView: View = {
  name: "",
  search: "",
  group: "type",
  filters: {},
};
export function matches(r: Resource, view: View) {
  const term = view.search.trim().toLowerCase();
  return (
    (!term || keys.some((k) => r[k]?.toLowerCase().includes(term))) &&
    facets.every((k) => {
      const values = view.filters[k];
      return !values?.length || values.includes(r[k] ?? "Unreported");
    })
  );
}
export type Library = {
  labels: Record<string, string>;
  views: Record<string, View[]>;
};
export type Edit =
  | { action: "label"; id: string; label: string }
  | { action: "views"; id: string; views: View[] }
  | { action: "prune"; ids: string[] };
export function metrics(rows: Resource[]) {
  return [
    ["Records", rows.length],
    ["Resource types", new Set(rows.map((r) => r.type)).size],
    [
      "Reported regions",
      new Set(rows.map((r) => r.region).filter((r) => r !== "Unreported")).size,
    ],
    ["Unreported state", rows.filter((r) => r.state === "Unreported").length],
  ] as const;
}
