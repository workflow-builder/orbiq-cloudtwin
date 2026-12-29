import { CloudMark, CloudTwinBrand } from "./CloudMark";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Cloud, Monitor, RefreshCw, ArrowRight, ShieldCheck } from "lucide-react";
import { Machine } from "./Machine";
import { CloudTwin } from "./Console";
import { NetworkSketch } from "./NetworkSketch";
import { Hierarchy } from "./Hierarchy";
import { layerData, type Item } from "./topology";
import { type Resource, labels, type Snapshot, type Library } from "./model";
const resumeKey = "cloudtwin-local-snapshot";
const opening = /^#[a-zA-Z0-9_-]{43}$/.test(location.hash);
if (opening) sessionStorage.removeItem(resumeKey);
const token = opening
  ? location.hash.slice(1)
  : sessionStorage.getItem("ct") || "";
sessionStorage.setItem("ct", token);
if (opening) history.replaceState(null, "", "/");
const root = createRoot(document.getElementById("root")!);
async function request<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(path, {
    signal,
    headers: { "X-CloudTwin": token, "Content-Type": "application/json" },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const problem = await r.json().catch(() => null);
    throw Error(problem?.error || "Request failed");
  }
  return r.json();
}
type Provider = keyof typeof labels;
const states = {
  missing: "CLI not installed",
  active: "Local sign-in found",
  signin: "Sign in required",
  profile: "Profile available",
  unknown: "Sign-in unverified",
};
type Session = {
  state: keyof typeof states;
  account?: string;
  scope?: string;
  profiles?: string[];
  subscriptions?: { id: string; name: string; tenant?: string }[];
};
type Providers = Record<Provider, Session>;
type Data = {
  history: Snapshot[];
  library: Library;
  demo: boolean;
  connectorCommand?: string;
  storage: string;
  cursor?: number | null;
  lab: string;
  providers: Providers;
};
const providers: Provider[] = ["azure", "gcp", "aws"];
const setup = {
  azure: {
    install: "https://learn.microsoft.com/en-us/cli/azure/install-azure-cli",
    help: "https://learn.microsoft.com/en-us/cli/azure/authenticate-azure-cli-interactively",
    version: "az version",
    login: "az login --use-device-code",
    verify: "az account show",
    scope:
      "Choose a subscription in the correct tenant. Select Resource Graph for a subscription, Resource list for basic inventory, or enter a single resource group.",
  },
  gcp: {
    install: "https://docs.cloud.google.com/sdk/docs/install",
    help: "https://docs.cloud.google.com/sdk/docs/initializing",
    version: "gcloud version",
    login: "gcloud init",
    verify: "gcloud config get-value project",
    scope:
      "Choose your account and project during setup. Select project inventory or enter a Compute Engine zone.",
  },
  aws: {
    install:
      "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html",
    help: "https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html",
    version: "aws --version",
    login:
      "aws configure sso --profile my-profile\naws sso login --profile my-profile",
    verify: "aws sts get-caller-identity --profile my-profile",
    scope:
      "Replace my-profile with your profile name. Choose the profile, region and CloudFormation stack.",
  },
};
function Setup({
  provider,
  missing,
}: {
  provider: Provider;
  missing: boolean;
}) {
  const guide = setup[provider];
  return (
    <details className="ct-setup" open={missing} key={provider}>
      <summary>
        {missing ? "CLI not found · " : ""}Set up {labels[provider]}
      </summary>
      <ol>
        <li>
          <a href={guide.install} target="_blank" rel="noopener noreferrer">
            Install the {labels[provider]} CLI
          </a>{" "}
          for your operating system. Open a new terminal and check the
          installation.<pre>{guide.version}</pre>
        </li>
        <li>
          <a href={guide.help} target="_blank" rel="noopener noreferrer">
            Sign in and verify your account
          </a>{" "}
          in the terminal.<pre>{guide.login + "\n" + guide.verify}</pre>
          {guide.scope}
        </li>
        <li>
          Choose <b>Check again</b>. If the CLI is still missing, stop CloudTwin
          with Ctrl+C and restart the same .pyz file from the new terminal.
        </li>
      </ol>
    </details>
  );
}
const fields = {
  azure: ["Subscription ID", "Resource group"],
  gcp: ["Project", "Zone"],
  aws: ["Region", "CloudFormation stack"],
};
const coverage = {
  azure: "Resources in this group",
  gcp: "Compute Engine, VPC networks, subnets, Cloud Run, Cloud SQL and Cloud Storage",
  aws: "Resources in this stack",
};
function ConnectorHeader({
  data,
  open,
  disabled,
  returnTo,
}: {
  data: Data;
  open: (id: string) => void;
  disabled?: boolean;
  returnTo?: string;
}) {
  return (
    <header>
      <CloudTwinBrand />
      <span className="ct-right">● Local · {location.host}</span>
      {data.history.length > 0 && (
        <button
          disabled={disabled}
          onClick={() =>
            open(
              data.history.find((s) => s.id === returnTo)?.id ??
                data.history[0].id,
            )
          }
        >
          View saved snapshots ({data.history.length}
          {data.cursor != null ? "+" : ""})
          <ArrowRight aria-hidden="true" />
        </button>
      )}
    </header>
  );
}

function Start({
  begin,
  liveSetup,
  data,
  open,
  prior,
  returnTo,
  update,
}: {
  begin: (read: ReadJob, plan?: Schedule) => void;
  liveSetup: boolean;
  data: Data;
  open: (id: string) => void;
  prior?: Snapshot;
  returnTo?: string;
  update: (providers: Providers) => void;
}) {
  const [selected, select] = useState<Provider>(
    () =>
      prior?.provider ??
      providers.find((k) => data.providers[k].state === "active") ??
      providers.find((k) => data.providers[k].state !== "missing") ??
      "azure",
  );
  const [org, setOrg] = useState(
    !!prior &&
      ([
        "azure-tenant",
        "azure-tenant-network",
        "gcp-organization",
        "aws-organization",
      ].includes(prior.scope) ||
        prior.scope.startsWith("aws-config-")),
  );
  const savedMode =
    prior?.scope === "azure-resource-list"
      ? "basic"
      : prior?.provider === "azure" &&
          ![
            "azure-subscription",
            "azure-tenant",
            "azure-subscription-network",
            "azure-tenant-network",
          ].includes(prior.scope)
        ? "group"
        : "subscription";
  const [interval, schedule] = useState(liveSetup ? 300 : 0);
  const [machine, setMachine] = useState(false);
  const [mode, setMode] = useState(savedMode);
  const wide = mode !== "group";
  const [readCoverage, setCoverage] = useState(
    prior?.provider === "azure" && prior.scope.endsWith("-network")
      ? "network"
      : "full",
  );
  const canFocus = selected === "azure" && (org || mode === "subscription");
  const [regional, setRegional] = useState(prior?.scope === "aws-region");
  const [sketch, startSketch] = useState(false);
  const savedZone =
    prior?.provider === "gcp" &&
    !["project-wide", "gcp-organization"].includes(prior.scope);
  const [vmOnly, limitVM] = useState(savedZone);
  const [working, setWorking] = useState(""),
    [error, setError] = useState("");
  const session = data.providers[selected];
  const selectedAccount =
    prior?.provider === "azure" &&
    session.subscriptions?.some((s) => s.id === prior.account)
      ? prior.account
      : session.account;
  const previousScope =
    prior?.provider === selected &&
    prior.account === selectedAccount &&
    ((selected === "azure" && savedMode === "group") ||
      (selected === "gcp" && savedZone))
      ? prior.scope
      : undefined;
  // Keep the active subscription as its tenant's context regardless of CLI order.
  const byTenant = new Map<string, { id: string; tenant: string }>();
  for (const { id, tenant } of session.subscriptions ?? []) {
    if (tenant && (id === session.account || !byTenant.has(tenant)))
      byTenant.set(tenant, { id, tenant });
  }
  const tenants = Array.from(byTenant.values());
  const tenantContext =
    tenants.find((c) => c.tenant === prior?.account)?.id ??
    tenants.find(
      (c) =>
        c.tenant ===
        session.subscriptions?.find((a) => a.id === session.account)?.tenant,
    )?.id;
  async function action(
    kind: "read" | "signin" | "session",
    form?: HTMLFormElement,
  ) {
    setWorking(kind);
    setError("");
    const params = {
      ...Object.fromEntries(form ? new FormData(form) : []),
      provider: selected,
      consent: kind !== "session",
    };
    try {
      if (kind === "read") {
        begin(
          await request<ReadJob>("/read", params),
          interval ? { params, interval } : undefined,
        );
      } else update(await request<Providers>("/" + kind, params));
    } catch (problem) {
      setError(
        problem instanceof Error &&
          problem.message !== "Request failed" &&
          problem.message !== "Failed to fetch"
          ? problem.message
          : kind === "read"
            ? "Could not read this scope. Check sign-in, scope and read permissions. Nothing was uploaded."
            : "Could not check the session. Check the terminal and try again.",
      );
    } finally {
      setWorking("");
    }
  }
  const canSignIn = session.state !== "missing";
  if (machine && !data.demo)
    return (
      <Machine
        close={() => setMachine(false)}
        capture={(agents, signal) =>
          request("/machine", { consent: true, agents }, signal)
        }
      />
    );
  if (sketch)
    return (
      <section className="ct-workspace">
        <NetworkSketch initial={selected} close={() => startSketch(false)} />
      </section>
    );
  return (
    <section
      className={
        "ct-console ct-start" +
        (matchMedia("(prefers-color-scheme: dark)").matches ? " ct-night" : "")
      }
    >
      <ConnectorHeader
        data={data}
        open={open}
        disabled={!!working}
        returnTo={returnTo}
      />
      <div className="ct-launcher">
        <aside>
          <small>CLOUD CONNECTIONS</small>
          <div className="ct-choices">
            {providers.map((p) => (
              <button
                key={p}
                disabled={!!working}
                aria-pressed={p === selected}
                onClick={() => {
                  select(p);
                  setError("");
                  limitVM(false);
                  setOrg(false);
                }}
              >
                <CloudMark provider={p} />
                <span>
                  {labels[p]}
                  <small>{states[data.providers[p].state]}</small>
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!!working}
            onClick={() => action("session")}
          >
            <RefreshCw />
            {working === "session" ? "Checking…" : "Check again"}
          </button>
          <button disabled={!!working} onClick={() => startSketch(true)}>
            Sketch a network
          </button>
          {!data.demo && (
            <button
              type="button"
              disabled={!!working}
              onClick={() => setMachine(true)}
            >
              <Monitor /> This computer
            </button>
          )}
        </aside>
        <div className="ct-panel">
          <small>{prior ? "NEW SNAPSHOT" : "LOCAL CONNECTOR"}</small>
          <h2>Choose a cloud</h2>
          <p>
            Check the account, scope and read frequency before approving.
            Nothing is published automatically.
          </p>
          <form
            key={selected + JSON.stringify(session)}
            onSubmit={(e) => e.preventDefault()}
          >
            <h3>
              <CloudMark provider={selected} />
              {labels[selected]}
            </h3>
            {selected === "aws" && canSignIn && (
              <label>
                AWS profile
                <input
                  name="profile"
                  required
                  defaultValue={session.profiles?.[0] ?? "default"}
                  list="profiles"
                />
                <datalist id="profiles">
                  {session.profiles?.map((p) => <option key={p}>{p}</option>)}
                </datalist>
              </label>
            )}
            <Setup provider={selected} missing={!canSignIn} />
            {canSignIn && (
              <>
                {session.state !== "signin" && (
                  <>
                    <label className="ct-org-choice">
                      <input
                        type="checkbox"
                        checked={org}
                        onChange={(e) => {
                          setOrg(e.target.checked);
                          setError("");
                        }}
                      />
                      {selected === "azure"
                        ? "Entire tenant · all readable subscriptions"
                        : selected === "aws"
                          ? "AWS Organizations · all accounts"
                          : "Entire organization · all visible projects"}
                    </label>
                    {org && (
                      <input
                        type="hidden"
                        name="inventory"
                        value="organization"
                      />
                    )}
                    {!org && selected === "aws" && (
                      <label>
                        Inventory
                        <select
                          aria-label="AWS inventory"
                          value={regional ? "region" : "stack"}
                          onChange={(e) =>
                            setRegional(e.target.value === "region")
                          }
                        >
                          <option value="stack">CloudFormation stack</option>
                          <option value="region">
                            Regional VPCs and compute
                          </option>
                        </select>
                      </label>
                    )}
                    <div className="ct-fields" key={String(org)}>
                      {org && selected === "gcp" ? (
                        <label>
                          Organization ID
                          <input
                            name="account"
                            required
                            pattern="[0-9]+"
                            placeholder="Numeric organization ID"
                            defaultValue={
                              prior?.scope === "gcp-organization"
                                ? prior.account
                                : ""
                            }
                          />
                        </label>
                      ) : org && selected === "azure" && tenants.length > 0 ? (
                        <label>
                          Azure tenant
                          <select name="account" defaultValue={tenantContext}>
                            {tenants.map((c) => (
                              <option key={c.tenant} value={c.id}>
                                {c.tenant} ·{" "}
                                {
                                  session.subscriptions?.filter(
                                    (s) => s.tenant === c.tenant,
                                  ).length
                                }{" "}
                                in CLI
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <label>
                          {org && selected === "azure"
                            ? "Subscription for tenant context"
                            : fields[selected][0]}
                          {selected === "azure" &&
                          session.subscriptions?.some(
                            (c) => c.id === selectedAccount,
                          ) ? (
                            <select
                              aria-label="Subscription ID"
                              name="account"
                              defaultValue={selectedAccount}
                            >
                              {session.subscriptions.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} · {c.id}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              required
                              name="account"
                              defaultValue={session.account}
                              maxLength={128}
                              placeholder={fields[selected][0]}
                            />
                          )}
                        </label>
                      )}
                      {org && selected === "aws" && (
                        <label>
                          AWS Config aggregator
                          <input
                            name="aggregator"
                            placeholder="Optional · directory only if blank"
                            maxLength={128}
                          />
                        </label>
                      )}
                      {!org && selected === "gcp" && (
                        <label>
                          Inventory
                          <select
                            aria-label="Inventory"
                            value={vmOnly ? "vm" : "project"}
                            onChange={(e) => limitVM(e.target.value === "vm")}
                          >
                            <option value="project">
                              Project · services and VPC networks
                            </option>
                            <option value="vm">Compute Engine only</option>
                          </select>
                        </label>
                      )}
                      {!org && selected === "azure" && (
                        <label>
                          Inventory
                          <select
                            aria-label="Inventory"
                            name="inventory"
                            value={mode}
                            onChange={(e) => setMode(e.target.value)}
                          >
                            <option value="group">One resource group</option>
                            <option value="subscription">
                              Subscription · Resource Graph
                            </option>
                            <option value="basic">
                              Subscription · Resource list
                            </option>
                          </select>
                        </label>
                      )}
                      {org ? null : selected === "aws" && regional ? (
                        <input
                          type="hidden"
                          name="inventory"
                          value="regional"
                        />
                      ) : selected === "azure" && wide ? (
                        <input
                          type="hidden"
                          name="scope"
                          value="azure-subscription"
                        />
                      ) : selected === "gcp" && !vmOnly ? (
                        <input
                          type="hidden"
                          name="scope"
                          value="project-wide"
                        />
                      ) : (
                        <label>
                          {fields[selected][1]}
                          <input
                            required
                            name="scope"
                            defaultValue={
                              previousScope ||
                              session.scope ||
                              (selected === "gcp" ? "all-zones" : "")
                            }
                            placeholder={fields[selected][1]}
                            maxLength={128}
                          />
                        </label>
                      )}
                    </div>
                    {canFocus && (
                      <label>
                        Coverage
                        <select
                          name="coverage"
                          aria-label="Coverage"
                          value={readCoverage}
                          onChange={(e) => setCoverage(e.target.value)}
                        >
                          <option value="full">
                            Full inventory and exposure
                          </option>
                          <option value="network">
                            Network and exposure only · faster
                          </option>
                        </select>
                      </label>
                    )}
                    <label>
                      Snapshot label
                      <input
                        name="label"
                        maxLength={60}
                        placeholder="Optional label"
                      />
                    </label>
                    {selected === "azure" && (org || mode !== "basic") && (
                      <label className="ct-deep">
                        <input
                          type="checkbox"
                          name="deep"
                          defaultChecked={prior?.collection?.detailed ?? false}
                        />{" "}
                        Include additional settings
                        <small>
                          Optional read-only requests per resource for SQL
                          firewall policy, App Service restrictions, messaging
                          rules and diagnostics. Large tenants can take longer.
                        </small>
                      </label>
                    )}
                    {selected === "azure" && (org || mode !== "basic") && (
                      <label>
                        Additional settings filter
                        <input
                          name="deepFilter"
                          placeholder="Subscription or group name"
                          maxLength={128}
                        />
                        <small>
                          Matches part of a subscription or management group
                          name. Inventory stays complete.
                        </small>
                      </label>
                    )}
                    {selected === "gcp" && org && (
                      <label className="ct-deep">
                        <input type="checkbox" name="deep" /> Include VPC
                        placement
                        <small>
                          Read network and subnet references for Compute Engine
                          instances from Cloud Asset Inventory.
                        </small>
                      </label>
                    )}
                    {selected === "aws" && (org || !regional) && (
                      <label className="ct-deep">
                        <input type="checkbox" name="deep" /> Include AWS Config
                        settings
                        <small>
                          Review recorded endpoint settings for stack resources
                          or a selected aggregator. Requires Config read access.
                        </small>
                      </label>
                    )}
                    <p className="ct-permission">
                      <ShieldCheck />{" "}
                      {canFocus && readCoverage === "network"
                        ? "Reads network topology and supported services directly. Skips unrelated resources and keeps separate history."
                        : org
                          ? selected === "azure"
                            ? "Reads tenant hierarchy, inventory and network configuration via Resource Graph for local exposure review"
                            : selected === "aws"
                              ? "Reads roots, organizational units and accounts. An aggregator also reads recorded resources, network configuration, traffic rules and public access settings"
                              : "Reads folders, projects, resources, VPC networks, firewall rules and public access settings via Cloud Asset Inventory"
                          : selected === "azure" && wide
                            ? mode === "basic"
                              ? "Basic subscription inventory without peerings or access policies"
                              : "Subscription inventory, peerings and network configuration via Resource Graph for local exposure review"
                            : selected === "azure"
                              ? "Resource group inventory and scoped network configuration for exposure review"
                              : selected === "gcp" && vmOnly
                                ? "Compute Engine VMs only"
                                : selected === "aws" && regional
                                  ? "Reads regional VPCs, subnets, EC2, gateways, peerings, routes, security groups, load balancers, listeners and RDS network settings"
                                  : coverage[selected]}{" "}
                      · names, IDs, locations, resource types, status and
                      reported network access settings.
                    </p>
                    <label>
                      Read frequency
                      <select
                        aria-label="Read frequency"
                        value={interval}
                        disabled={!!working}
                        onChange={(e) => schedule(Number(e.target.value))}
                      >
                        <option value={0}>One snapshot</option>
                        <option value={60}>Live sync · Every minute</option>
                        <option value={300}>Live sync · Every 5 minutes</option>
                        <option value={900}>
                          Live sync · Every 15 minutes
                        </option>
                      </select>
                    </label>
                    {!!interval && (
                      <p>
                        Repeats this read while this tab stays open. Changes are
                        saved locally. Provider API usage and charges may apply.
                        Stop at any time on the diagram.
                      </p>
                    )}
                    <button
                      type="button"
                      className="ct-primary"
                      disabled={!!working}
                      onClick={(event) => {
                        // Enter in a scope or label field must never authorize a read.
                        const form = event.currentTarget.form;
                        if (form?.reportValidity()) void action("read", form);
                      }}
                    >
                      {working === "read"
                        ? "Starting read…"
                        : interval
                          ? "Start live sync"
                          : "Allow read-only access"}{" "}
                      <ArrowRight />
                    </button>
                  </>
                )}
                {(session.state !== "active" ||
                  !!error ||
                  working === "signin") && (
                  <button
                    type="button"
                    disabled={!!working}
                    onClick={(e) => action("signin", e.currentTarget.form!)}
                  >
                    {working === "signin"
                      ? "Finish sign-in in the terminal or provider window…"
                      : "Sign in with " + labels[selected]}
                  </button>
                )}
              </>
            )}
            {error && (
              <p role="alert">
                {error} {working === "" && "No new snapshot was saved."}
              </p>
            )}
          </form>
          <p className="ct-storage">
            Successful reads are saved locally in <code>{data.storage}</code>.{" "}
            {data.history.length}
            {data.cursor != null ? "+" : ""} saved snapshots.
          </p>
          {data.history.length > 0 && (
            <div className="ct-recent">
              <h3>Recent snapshots</h3>
              {data.history.slice(0, 3).map((s) => (
                <button
                  key={s.id}
                  onClick={() => open(s.id)}
                  disabled={!!working}
                >
                  <CloudMark provider={s.provider} />
                  <span>
                    {s.account} · {s.scope}
                    <small>
                      {new Date(s.capturedAt).toLocaleString()}{" "}
                      {s.account === "demo" ? "· Fictional" : ""}
                    </small>
                  </span>
                  <b>{s.summary?.resources ?? s.resources.length} records</b>
                  <ArrowRight />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <footer>
        Keep this terminal running while you explore. Press Ctrl+C to stop
        localhost.
      </footer>
    </section>
  );
}
type ReadJob = { id: string; provider: Provider; available?: number } & (
  | { state: "running"; progress: string }
  | { state: "ready"; snapshot: string; count: number; note?: string }
  | { state: "failed"; error: string }
);
function LiveMap({ job }: { job: ReadJob }) {
  const [rows, update] = useState<Resource[]>([]);
  const [query, search] = useState("");
  const [selected, select] = useState<Item>();
  const [delayed, delay] = useState(false);
  useEffect(() => {
    let closed = false;
    let timer: number;
    let count = -1;
    const task = new AbortController();
    async function load() {
      try {
        const next = await request<{
          rows: Resource[] | null;
          count: number;
          limited: boolean;
        }>(
          "/preview",
          { job: job.id, search: query.slice(0, 1024), count },
          task.signal,
        );
        if (closed) return;
        if (next.rows) {
          count = next.count;
          update(next.rows);
          setTotal(count);
          limit(next.limited);
        }
        delay(false);
      } catch {
        if (!closed) delay(true);
      }
      if (!closed) timer = window.setTimeout(load, 1000);
    }
    timer = window.setTimeout(load, query ? 180 : 0);
    return () => {
      closed = true;
      task.abort();
      clearTimeout(timer);
    };
  }, [job.id, query]);
  const [total, setTotal] = useState(0);
  const [limited, limit] = useState(false);
  const visible = rows;
  const overlay = React.useMemo(
    () => ({ active: [], data: layerData(visible, [], job.provider) }),
    [visible, job.provider],
  );
  const empty = React.useMemo(() => new Set<string>(), []);
  const links = React.useMemo(() => [], []);
  return (
    <div className="ct-sketch">
      <aside id="side">
        <section>
          <h3>Live preview</h3>
          <p>{total.toLocaleString()} records received</p>
          {limited && (
            <p>
              Preview shows up to 1,000 matching resources plus the directory.
              Search covers all received records.
            </p>
          )}
          <p>
            Inventory is incomplete. Connections, exposure and drift will appear
            after analysis.
          </p>
          {delayed && <p role="status">Waiting for the local reader…</p>}
          <input
            type="search"
            aria-label="Search incoming resources"
            placeholder="Search incoming resources"
            value={query}
            onChange={(e) => {
              select(undefined);
              search(e.target.value);
            }}
          />
        </section>
        {selected && (
          <section>
            <b>{selected.label}</b>
            {selected.members.slice(0, 25).map((r) => (
              <p key={r.id}>
                {r.name} · {r.type}
              </p>
            ))}
          </section>
        )}
      </aside>
      <div id="graphPane">
        <Hierarchy
          key={visible.length > 350 ? "large" : "small"}
          streaming
          provider={job.provider}
          rows={visible}
          connections={links}
          resourcesMenu={null}
          group={rows.some((r) => r.management) ? "management" : "type"}
          overlay={overlay}
          changed={empty}
          compare={false}
          levels
          select={select}
          investigate={select}
          focus={undefined}
          file="cloudtwin-incomplete"
          changesOnly={false}
          setChanges={() => {}}
          reset={() => {
            search("");
            select(undefined);
          }}
        />
      </div>
    </div>
  );
}

const dismissedKey = "cloudtwin-dismissed-read";
function ReadBar({
  job,
  saved,
  view,
  setup,
  dismiss,
}: {
  job: ReadJob;
  saved: boolean;
  view: (id: string) => void;
  setup: () => void;
  dismiss: () => void;
}) {
  return (
    <div className={"ct-read " + job.state}>
      <CloudMark provider={job.provider} />
      <div role={job.state === "failed" ? "alert" : "status"}>
        <strong>
          {labels[job.provider]} ·{" "}
          {job.state === "running"
            ? "Reading metadata"
            : job.state === "ready"
              ? job.note || "Snapshot ready"
              : "Read failed"}
        </strong>
        <span>
          {job.state === "running"
            ? job.progress
            : job.state === "ready"
              ? job.count.toLocaleString() + " records saved locally"
              : job.error}
        </span>
      </div>
      {job.state === "running" ? (
        <>
          <progress aria-label="Reading metadata" />
          <small>
            {saved ? "Viewing saved data" : "Keep the terminal running"}
          </small>
        </>
      ) : (
        <>
          {job.state === "ready" ? (
            <button onClick={() => view(job.snapshot)}>Open snapshot</button>
          ) : (
            <button onClick={setup}>Review setup</button>
          )}
          {saved && <button onClick={dismiss}>Dismiss</button>}
        </>
      )}
    </div>
  );
}

async function loadHistory(
  offset = 0,
  pin = sessionStorage.getItem(resumeKey) ?? "",
) {
  const data = await request<Data & { read: ReadJob | null }>(
    `/history?offset=${offset}&selected=${encodeURIComponent(pin)}`,
  );
  if (!data.demo)
    data.history = data.history.filter(
      (s) => !(s.scope === "sample" && s.account === "demo"),
    );
  return data;
}

type Schedule = { params: Record<string, unknown>; interval: number };
type Sync = Schedule & {
  job: string;
  latest?: Snapshot;
  checked?: number;
  due?: number;
  error?: string;
  unchanged?: boolean;
};
function Local() {
  const [liveSetup, configure] = useState(false);
  const [sync, setSync] = useState<Sync>();
  const demoHelp = React.useRef<HTMLDialogElement>(null);
  const [job, setJob] = useState<ReadJob | null>(null);
  const [data, setData] = useState<Data>(),
    [id, setId] = useState(() => sessionStorage.getItem(resumeKey) ?? ""),
    [prior, keep] = useState<Snapshot>(),
    [prefill, setPrefill] = useState(false),
    [compareTo, baseline] = useState<string>(),
    [offline, stop] = useState(false);
  function select(next: string) {
    if (next) sessionStorage.setItem(resumeKey, next);
    else sessionStorage.removeItem(resumeKey);
    setId(next);
  }
  function dismiss(read: ReadJob | null) {
    if (read) sessionStorage.setItem(dismissedKey, read.id);
    setJob(null);
  }
  function show(read: ReadJob, history: Snapshot[]) {
    const existing = sessionStorage.getItem(resumeKey);
    const previous =
      history.find((s) => s.id === existing) ??
      history.find((s) => read.state !== "ready" || s.id !== read.snapshot);
    if (
      read.state === "ready" &&
      (!previous || previous.id === read.snapshot)
    ) {
      select(read.snapshot);
      dismiss(read);
    } else {
      if (!existing && previous) select(previous.id);
      setJob(read);
    }
  }
  async function more() {
    if (data?.cursor == null) return;
    try {
      const page = await loadHistory(data.cursor, "");
      setData((current) => {
        if (!current || current.cursor !== data.cursor) return current;
        const seen = new Set(current.history.map((s) => s.id));
        return {
          ...current,
          cursor: page.cursor,
          history: [
            ...current.history,
            ...page.history.filter((s) => !seen.has(s.id)),
          ],
        };
      });
    } catch {
      stop(true);
    }
  }
  async function refresh() {
    try {
      setData(await loadHistory());
    } catch {
      stop(true);
    }
  }
  useEffect(() => {
    void loadHistory()
      .then((result) => {
        setData(result);
        // Every launch resolves SQLite history before setup can probe a CLI.
        // On reload, preserve the selected snapshot even when it is on an older page.
        if (!result.demo && !result.history.some((s) => s.id === id)) {
          select(result.history[0]?.id ?? "");
        }
        if (opening && result.read && result.read.state !== "running") {
          dismiss(result.read);
          return;
        }
        if (
          result.read &&
          result.read.id !== sessionStorage.getItem(dismissedKey)
        )
          show(result.read, result.history);
      })
      .catch(() => stop(true));
  }, []);
  const setup = !!data && !data.demo && !id && !job;
  const needsProviders = setup && !data?.providers.azure;
  // A saved map can be opened and closed while the first CLI check is in flight.
  const checking = React.useRef(false);
  useEffect(() => {
    if (!needsProviders || checking.current) return;
    checking.current = true;
    request<Providers>("/session", {})
      .then((providers) =>
        setData((current) => current && { ...current, providers }),
      )
      .catch(() => stop(true))
      .finally(() => {
        checking.current = false;
      });
  }, [needsProviders]);
  // The schedule belongs to this tab. Never persist CLI parameters or opt in
  // on reload. Start the next interval only after a successful commit.
  useEffect(() => {
    if (offline || !sync?.due || !sync.latest) return;
    const previous = sync.latest.id;
    const timer = window.setTimeout(
      () => {
        const pending = { ...sync, job: "starting", due: undefined };
        setSync(pending);
        request<ReadJob>("/read", { ...sync.params, previous })
          .then((read) => {
            setSync((current) =>
              current === pending ? { ...pending, job: read.id } : current,
            );
          })
          .catch(() =>
            setSync((current) =>
              current === pending
                ? {
                    ...pending,
                    job: "",
                    error:
                      "Read unavailable. Check the connector and restart sync.",
                  }
                : current,
            ),
          );
      },
      Math.max(0, sync.due - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [sync, offline]);
  // One small authenticated status request at a time. Load inventory only after commit.
  useEffect(() => {
    if (!data || offline) return;
    let cancelled = false;
    let timer: number;
    let failures = 0;
    async function poll() {
      try {
        const { read } = await request<{ read: ReadJob | null }>("/alive");
        if (cancelled) return;
        if (
          read &&
          sync?.job !== "starting" &&
          read.id !== sessionStorage.getItem(dismissedKey)
        ) {
          const scheduled = sync?.job === read.id ? sync : undefined;
          // A different tab can start a manual job. Never adopt it as part of this schedule.
          if (sync && !scheduled) setSync(undefined);
          if (read.state === "ready") {
            let history = data!.history;
            let fresh = history.find((s) => s.id === read.snapshot);
            if (!fresh) {
              const next = await loadHistory(0, read.snapshot);
              if (cancelled) return;
              fresh = next.history.find((s) => s.id === read.snapshot);
              if (!fresh) throw Error("Saved snapshot unavailable");
              history = [fresh, ...history];
              setData({
                ...data!,
                history,
                library: next.library,
                cursor: data!.cursor == null ? null : data!.cursor + 1,
              });
            }
            if (scheduled) {
              if (!scheduled.latest) {
                select(fresh.id);
                baseline(undefined);
              }
              dismiss(read);
              const checked = Date.now();
              setSync({
                ...scheduled,
                job: "",
                latest: fresh,
                checked,
                due: checked + scheduled.interval * 1000,
                unchanged: fresh.id === scheduled.latest?.id,
              });
            } else if (job?.id !== read.id || job.state !== "ready")
              show(read, history);
          } else if (read.state === "failed" && scheduled?.latest) {
            dismiss(read);
            setSync({ ...scheduled, job: "", error: read.error });
          } else if (
            !scheduled?.latest &&
            (read.id !== job?.id ||
              read.state !== job.state ||
              read.available !== job.available ||
              (read.state === "running" &&
                job.state === "running" &&
                read.progress !== job.progress))
          ) {
            if (read.state === "failed") setSync(undefined);
            show(read, data!.history);
          }
        }
        failures = 0;
      } catch {
        if (cancelled) return;
        if (++failures >= 2) {
          stop(true);
          return;
        }
      }
      if (!cancelled)
        timer = window.setTimeout(
          poll,
          failures || sync?.job || job?.state === "running" ? 850 : 3000,
        );
    }
    timer = window.setTimeout(
      poll,
      sync?.job || job?.state === "running" ? 500 : 3000,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [data, job, offline, sync]);
  // Updating the progress text should not recalculate a large open map.
  const workspace = React.useMemo(
    () =>
      !data ? null : (
        <CloudTwin
          preview={
            job?.state === "running" && job.available ? (
              <LiveMap key={job.id} job={job} />
            ) : undefined
          }
          live={
            sync?.latest
              ? {
                  target: sync.latest,
                  checked: sync.checked,
                  interval: sync.interval,
                  checking: !!sync.job,
                  error: sync.error,
                  unchanged: sync.unchanged,
                  stop: () => setSync(undefined),
                  now: () => setSync({ ...sync, due: Date.now() }),
                }
              : undefined
          }
          readState={job?.state}
          readProvider={job?.provider}
          history={data.history}
          browse={(body, signal) => request("/view", body, signal)}
          exportSnapshot={async (id, ticket) => {
            const response = await fetch("/export", {
              method: "POST",
              headers: {
                "X-CloudTwin": token,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ id, ticket }),
            });
            if (!response.ok) throw Error("Export failed");
            return response.blob();
          }}
          loadMore={data.cursor != null ? more : undefined}
          initialId={id}
          resumeKey={resumeKey}
          compareTo={compareTo}
          connect={(s, intent) => {
            if (data.demo) return demoHelp.current?.showModal();
            if (job?.state === "running") return;
            dismiss(job);
            setSync(undefined);
            configure(intent === "live");
            keep(s);
            setPrefill(intent !== "connector");
            // Remember the selected map for View saved snapshots and a tab refresh.
            if (s) sessionStorage.setItem(resumeKey, s.id);
            setId("");
          }}
          demo={data.demo}
          library={data.library}
          edit={async (edit) => {
            await request("/edit", edit);
            await refresh();
          }}
          lab={data.lab}
          refresh={refresh}
          lookup={
            data.demo || job?.state === "running"
              ? undefined
              : async (params) =>
                  request("/activity", { ...params, consent: true })
          }
          publish={async (id, code, ticket) => {
            await request("/publish", { id, code, ticket });
          }}
        />
      ),
    [data, id, compareTo, job?.state, job?.id, !!job?.available, sync],
  );
  if (offline)
    return (
      <section className="ct-console ct-start">
        <div className="ct-panel">
          <h2>Local console disconnected</h2>
          <p>
            Restart CloudTwin from the same terminal and open the new private
            link.
          </p>
          <pre>python3 cloudtwin.py</pre>
          <p>
            If you downloaded the archive, run the same .pyz command you used to
            start it.
          </p>
          {data?.lab && (
            <a href={data.lab}>View published snapshots in ORBIQ</a>
          )}
        </div>
      </section>
    );
  if (!data) return <p>Opening ORBIQ CloudTwin…</p>;
  function openSaved(next: string) {
    baseline(undefined);
    select(next);
  }
  if (needsProviders)
    return (
      <section
        className={
          "ct-console ct-start" +
          (matchMedia("(prefers-color-scheme: dark)").matches
            ? " ct-night"
            : "")
        }
      >
        <ConnectorHeader data={data} open={openSaved} returnTo={prior?.id} />
        <div className="ct-panel">
          <h2>Local connector</h2>
          <p role="status">Checking local cloud CLIs…</p>
        </div>
      </section>
    );
  return (
    <>
      {data.providers.azure && (setup || (job && job.state !== "ready")) && (
        <div hidden={!setup}>
          <Start
            liveSetup={liveSetup}
            begin={(read, plan) => {
              setSync(plan ? { ...plan, job: read.id } : undefined);
              if (prior) select(prior.id);
              show(read, data.history);
            }}
            data={data}
            update={(providers) => setData({ ...data, providers })}
            prior={prefill ? prior : undefined}
            returnTo={prior?.id}
            open={openSaved}
          />
        </div>
      )}
      {!setup && (
        <div className="ct-local-view">
          {job && (
            <ReadBar
              job={job}
              saved={!!data.history.length}
              dismiss={() => dismiss(job)}
              setup={() => {
                dismiss(job);
                select("");
              }}
              view={(next) => {
                baseline(
                  prior?.id ?? sessionStorage.getItem(resumeKey) ?? undefined,
                );
                select(next);
                dismiss(job);
              }}
            />
          )}
          {workspace}
          {data.demo && (
            <dialog
              ref={demoHelp}
              className="ct-demo-help"
              aria-labelledby="ct-demo-title"
            >
              <h2 id="ct-demo-title">Open the local connector</h2>
              <p>
                Demo runs separately from your cloud accounts and saved maps.
              </p>
              <p>
                Press Ctrl+C in the terminal, then run the same command without{" "}
                <code>demo</code> from that folder.
              </p>
              {data.connectorCommand && <pre>{data.connectorCommand}</pre>}
              <form method="dialog">
                <button>Back to demo</button>
              </form>
            </dialog>
          )}
        </div>
      )}
    </>
  );
}
root.render(<Local />);
