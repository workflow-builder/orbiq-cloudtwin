import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
mkdirSync("dist/assets", { recursive: true });
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ["ui/local.tsx"],
  bundle: true,
  minify: true,
  outfile: "dist/assets/app.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
const notices = [
  "react",
  "react-dom",
  "scheduler",
  "lucide-react",
  "zod",
  "fflate",
].map(
  (pkg) =>
    pkg + "\n" + readFileSync("node_modules/" + pkg + "/LICENSE", "utf8"),
);
writeFileSync("dist/NOTICE.txt", notices.join("\n\n"));
execFileSync(process.platform === "win32" ? "python" : "python3", [
  "bundle.py",
]);
const target = "dist/";
for (const file of [
  "orbiq-cloudtwin.pyz",
  "orbiq_cloudtwin-0.4.0-py3-none-any.whl",
]) {
  const bytes = readFileSync("dist/" + file);
  writeFileSync(
    target + file + ".sha256",
    createHash("sha256").update(bytes).digest("hex") + "  " + file + "\n",
  );
}
