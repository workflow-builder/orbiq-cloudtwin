import React, { useState } from "react";
import { z } from "zod";
import { CloudTwinBrand, CloudMark } from "./CloudMark";
import { Hierarchy } from "./Hierarchy";
import { labels, networks, type Snapshot, type Resource } from "./model";
import { layerData, type Item } from "./topology";
import { download } from "./reports";

type Provider = Snapshot["provider"];
const text = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const entry = z
  .object({
    network: text,
    subnet: text,
    region: text,
    zone: text.optional(),
    workload: text.optional(),
  })
  .strict();
type Entry = z.infer<typeof entry>;
const format = z
  .object({
    kind: z.literal("cloudtwin-sketch"),
    provider: z.enum(["azure", "aws", "gcp"]),
    entries: z.array(entry).max(200),
  })
  .strict();

function build(provider: Provider, entries: Entry[]) {
  const nodes = new Map<string, Resource>(),
    zones = new Map<string, string>();
  for (const e of entries) {
    if (provider === "aws" && !e.zone)
      throw Error("AWS subnets require an Availability Zone.");
    const networkId = JSON.stringify([
      e.network,
      provider === "gcp" ? "Global" : e.region,
    ]);
    const subnetId = JSON.stringify([networkId, e.subnet, e.region]);
    if (zones.has(subnetId) && zones.get(subnetId) !== e.zone)
      throw Error("Use the same Availability Zone for this AWS subnet.");
    if (provider === "aws") zones.set(subnetId, e.zone!);
    const base = {
      network: e.network,
      networkId,
      region: e.region,
      state: "Planned",
    };
    nodes.set(networkId, {
      ...base,
      id: networkId,
      name: e.network,
      type: networks[provider].singular,
      region: provider === "gcp" ? "Global" : e.region,
    });
    const subnet = {
      ...base,
      subnet: e.subnet,
      zone: provider === "aws" ? e.zone : undefined,
    };
    nodes.set(subnetId, {
      ...subnet,
      id: subnetId,
      name: e.subnet,
      type: "Subnet",
    });
    if (e.workload) {
      const id = JSON.stringify([subnetId, e.workload]);
      nodes.set(id, {
        ...subnet,
        id,
        name: e.workload,
        type: {
          azure: "Virtual machine",
          aws: "EC2 instance",
          gcp: "Compute Engine",
        }[provider],
      });
    }
  }
  return Array.from(nodes.values());
}

export function NetworkSketch({
  initial,
  close,
}: {
  initial: Provider;
  close: () => void;
}) {
  const [provider, setProvider] = useState(initial),
    [entries, update] = useState<Entry[]>([]),
    [error, warn] = useState(""),
    [selected, select] = useState<Item>(),
    [revision, bump] = useState(0);
  const name = networks[provider];
  const rows = React.useMemo(
    () => build(provider, entries),
    [provider, entries],
  );
  function change(next: Entry[], cloud = provider) {
    if (next.length > 200)
      throw Error("A sketch can contain up to 200 placements.");
    build(cloud, next);
    update(next);
    setProvider(cloud);
    select(undefined);
    warn("");
    bump((n) => n + 1);
  }
  const leave = () =>
    !entries.length ||
    window.confirm("Leave this sketch? Download a copy first to keep it.");
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const parsed = entry.safeParse(
      Object.fromEntries(
        [...new FormData(form)].filter(([, v]) => String(v).trim()),
      ),
    );
    if (!parsed.success) return warn("Enter a network, subnet and region.");
    if (entries.some((x) => JSON.stringify(x) === JSON.stringify(parsed.data)))
      return warn("This placement already exists.");
    try {
      change([...entries, parsed.data]);
      (form.elements.namedItem("workload") as HTMLInputElement).value = "";
    } catch (err) {
      warn((err as Error).message);
    }
  };
  return (
    <>
      <div id="top">
        <CloudTwinBrand />
        <b>Network sketch</b>
        <span className="spacer" />
        <button
          disabled={!entries.length}
          onClick={() =>
            download(
              "cloudtwin-sketch.json",
              JSON.stringify(
                { kind: "cloudtwin-sketch", provider, entries },
                null,
                2,
              ),
            )
          }
        >
          Download sketch
        </button>
        <button
          onClick={() => {
            if (leave()) close();
          }}
        >
          Close sketch
        </button>
      </div>
      <div className="ct-sketch">
        <aside id="side">
          <section>
            <div className="row">
              <CloudMark provider={provider} />
              <select
                aria-label="Sketch provider"
                value={provider}
                onChange={(e) => {
                  if (leave()) change([], e.target.value as Provider);
                }}
              >
                {Object.entries(labels).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <p>{name.scope}</p>
            <p className="muted">
              Draft only. Nothing is provisioned or published. Download to keep
              your work.
            </p>
          </section>
          <form key={provider} onSubmit={submit}>
            {(
              [
                ["network", name.singular],
                ["region", provider === "gcp" ? "Subnet region" : "Region"],
                ["subnet", "Subnet"],
                ...(provider === "aws" ? [["zone", "Availability Zone"]] : []),
                ["workload", "Workload (optional)"],
              ] as [keyof Entry, string][]
            ).map(([key, title]) => (
              <label key={key}>
                {title}
                <input
                  name={key}
                  list={"ct-options-" + key}
                  maxLength={120}
                  required={key !== "workload"}
                />
                <datalist id={"ct-options-" + key}>
                  {[...new Set(entries.map((e) => e[key]))].map((v) =>
                    v ? <option value={v} key={v} /> : null,
                  )}
                </datalist>
              </label>
            ))}
            <button className="primary">Add placement</button>{" "}
            <button
              disabled={!entries.length}
              type="button"
              onClick={() => change(entries.slice(0, -1))}
            >
              Undo
            </button>
          </form>
          {error && <p role="alert">{error}</p>}
          {selected && (
            <section>
              <b>{selected.label}</b>
              {selected.members.map((r) => (
                <p key={r.id}>
                  {r.name} · {r.type} · {r.zone || r.region}
                </p>
              ))}
            </section>
          )}
          <section>
            <label>
              Open saved sketch
              <input
                type="file"
                accept=".json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  try {
                    if (file.size > 512000) throw Error();
                    const imported = format.parse(
                      JSON.parse(await file.text()),
                    );
                    if (leave()) change(imported.entries, imported.provider);
                  } catch {
                    warn("Choose a valid CloudTwin sketch JSON file.");
                  }
                }}
              />
            </label>
          </section>
        </aside>
        <div id="graphPane">
          {rows.length ? (
            <Hierarchy
              key={revision}
              provider={provider}
              rows={rows}
              group="network"
              resourcesMenu={null}
              connections={[]}
              overlay={{ active: [], data: layerData(rows, []) }}
              changed={new Set()}
              compare={false}
              select={select}
              investigate={select}
              focus={undefined}
              file="cloudtwin-sketch"
              levels
              initiallyExpanded
              changesOnly={false}
              setChanges={() => {}}
              reset={() => select(undefined)}
            />
          ) : (
            <div className="ct-sketch-empty">
              <CloudMark provider={provider} />
              <h2>Start with a {name.singular}</h2>
              <p>
                Add a subnet and an optional workload. Reuse a network name to
                extend it.
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
