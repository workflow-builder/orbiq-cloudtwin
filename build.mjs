import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
mkdirSync("dist", { recursive: true });
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ["webui/src/local.tsx"],
  bundle: true,
  minify: true,
  outfile: "web/app.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
const notices = [
  "react",
  "react-dom",
  "scheduler",
  "lucide-react",
  "zod",
  "fflate",
  "@xyflow/react",
  "@xyflow/system",
  "html-to-image",
  "classcat",
  "zustand",
  "use-sync-external-store",
  "d3-color",
  "d3-dispatch",
  "d3-drag",
  "d3-ease",
  "d3-interpolate",
  "d3-selection",
  "d3-timer",
  "d3-transition",
  "d3-zoom",
].map(
  (pkg) =>
    pkg +
    "\n" +
    readFileSync(
      "node_modules/" + pkg + (pkg === "classcat" ? "/LICENSE.md" : "/LICENSE"),
      "utf8",
    ),
);
writeFileSync("dist/NOTICE.txt", notices.join("\n\n"));
execFileSync(process.platform === "win32" ? "python" : "python3", [
  "bundle.py",
]);
const target = "dist/";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
for (const file of [
  "orbiq-cloudtwin.pyz",
  `orbiq_cloudtwin-${version}-py3-none-any.whl`,
]) {
  const bytes = readFileSync("dist/" + file);
  writeFileSync(
    target + file + ".sha256",
    createHash("sha256").update(bytes).digest("hex") + "  " + file + "\n",
  );
}
