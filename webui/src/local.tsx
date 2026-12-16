import { CloudMark, CloudTwinBrand } from "./CloudMark";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Cloud, RefreshCw, ArrowRight, ShieldCheck } from "lucide-react";
import { CloudTwin } from "./Console";
import { NetworkSketch } from "./NetworkSketch";
import { labels, type Snapshot, type Library } from "./model";
const resumeKey = "cloudtwin-local-snapshot";
if (location.hash) sessionStorage.removeItem(resumeKey);
const token = location.hash.slice(1) || sessionStorage.getItem("ct") || "";
sessionStorage.setItem("ct", token);
history.replaceState(null, "", "/");
const root = createRoot(document.getElementById("root")!);
async function request<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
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
  storage: string;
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
function Start({
  progress,
  data,
  open,
  prior,
  update,
}: {
  progress: string;
  data: Data;
  open: (id: string, fresh?: boolean) => void;
  prior?: Snapshot;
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
      (["azure-tenant", "gcp-organization", "aws-organization"].includes(
        prior.scope,
      ) ||
        prior.scope.startsWith("aws-config-")),
  );
  const [mode, setMode] = useState(
    prior?.scope === "azure-resource-list"
      ? "basic"
      : prior?.provider === "azure" &&
          !["azure-subscription", "azure-tenant"].includes(prior.scope)
        ? "group"
        : "subscription",
  );
  const wide = mode !== "group";
  const [regional, setRegional] = useState(prior?.scope === "aws-region");
  const [sketch, startSketch] = useState(false);
  const [vmOnly, limitVM] = useState(false);
  const [working, setWorking] = useState(""),
    [error, setError] = useState("");
  const session = data.providers[selected];
  const tenants = Array.from(
    new Map(
      session.subscriptions?.filter((c) => c.tenant).map((c) => [c.tenant, c]),
    ).values(),
  );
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
        const result = await request<{ id: string }>("/read", params);
        open(result.id, true);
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
      <header>
        <CloudTwinBrand />
        <span className="ct-right">● Local · {location.host}</span>
      </header>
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
        </aside>
        <div className="ct-panel">
          <small>LOCAL WORKSPACE</small>
          <h2>Choose a cloud</h2>
          <p>
            Select a connected account to read inventory. Nothing is published
            automatically.
          </p>
          <form
            key={selected + JSON.stringify(session)}
            onSubmit={(e) => {
              e.preventDefault();
              void action("read", e.currentTarget);
            }}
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
                            (c) => c.id === session.account,
                          ) ? (
                            <select
                              aria-label="Subscription ID"
                              name="account"
                              defaultValue={session.account}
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
                              session.scope ||
                              (selected === "gcp" ? "all-zones" : "")
                            }
                            placeholder={fields[selected][1]}
                            maxLength={128}
                          />
                        </label>
                      )}
                    </div>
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
                      {org
                        ? selected === "azure"
                          ? "Reads tenant hierarchy, inventory and network configuration via Resource Graph for local exposure review"
                          : selected === "aws"
                            ? "Reads roots, organizational units and accounts. Include an aggregator to read its recorded resources in the selected region"
                            : "Reads folders, projects and supported resources via Cloud Asset Inventory"
                        : selected === "azure" && wide
                          ? mode === "basic"
                            ? "Basic subscription inventory without peerings or access policies"
                            : "Subscription inventory, peerings and network configuration via Resource Graph for local exposure review"
                          : selected === "azure"
                            ? "Resource group inventory and scoped network configuration for exposure review"
                            : selected === "gcp" && vmOnly
                              ? "Compute Engine VMs only"
                              : selected === "aws" && regional
                                ? "Regional VPCs, subnets, EC2 instances, VPC endpoints, NAT and internet gateways and peering"
                                : coverage[selected]}{" "}
                      · names, IDs, locations, resource types, status and
                      reported network access settings.
                    </p>
                    {working === "read" && progress && (
                      <p role="status">{progress}</p>
                    )}
                    <button className="ct-primary" disabled={!!working}>
                      {working === "read"
                        ? "Reading metadata…"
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
            {data.history.length} saved snapshots.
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
                  <b>{s.resources.length} records</b>
                  <ArrowRight />
                </button>
              ))}
              <button
                disabled={!!working}
                onClick={() => open(data.history[0].id)}
              >
                View saved snapshots ({data.history.length})
              </button>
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
function Local() {
  const [progress, setProgress] = useState("");
  const [data, setData] = useState<Data>(),
    [id, setId] = useState(() => sessionStorage.getItem(resumeKey) ?? ""),
    [prior, keep] = useState<Snapshot>(),
    [compareTo, baseline] = useState<string>(),
    [offline, stop] = useState(false);
  async function refresh() {
    try {
      const data = await request<Data>("/history");
      if (!data.demo)
        data.history = data.history.filter(
          (s) => !(s.scope === "sample" && s.account === "demo"),
        );
      if (!data.history.length) {
        sessionStorage.removeItem(resumeKey);
        setId("");
      }
      setData(data);
    } catch {
      stop(true);
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      request<{ progress?: string }>("/alive")
        .then((s) => setProgress(s.progress ?? ""))
        .catch(() => stop(true));
    }, 4000);
    return () => clearInterval(timer);
  }, []);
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
  if (!data.demo && !id)
    return (
      <Start
        progress={progress}
        data={data}
        update={(providers) => setData({ ...data, providers })}
        prior={prior}
        open={async (next, fresh) => {
          baseline(fresh ? prior?.id : undefined);
          await refresh();
          sessionStorage.setItem(resumeKey, next);
          setId(next);
        }}
      />
    );
  return (
    <CloudTwin
      history={data.history}
      initialId={id}
      resumeKey={resumeKey}
      compareTo={compareTo}
      connect={
        data.demo
          ? undefined
          : (s) => {
              keep(s);
              sessionStorage.removeItem(resumeKey);
              setId("");
            }
      }
      demo={data.demo}
      library={data.library}
      edit={async (edit) => {
        await request("/edit", edit);
        await refresh();
      }}
      lab={data.lab}
      refresh={refresh}
      lookup={
        data.demo
          ? undefined
          : async (params) => request("/activity", { ...params, consent: true })
      }
      publish={async (id, code, ticket) => {
        await request("/publish", { id, code, ticket });
      }}
    />
  );
}
root.render(<Local />);
