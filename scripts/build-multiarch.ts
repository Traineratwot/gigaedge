const image = process.env.IMAGE ?? "gigaedge:latest";
const architecture = process.arch === "arm64" ? "arm64" : "amd64";
const platforms = process.env.PLATFORMS ?? `linux/${architecture}`;
const push = process.env.PUSH === "1";
const oci = process.env.OCI ?? "";
const jobs = process.env.BUILD_JOBS ?? "4";

if (push && oci) throw new Error("Выберите только один вывод: PUSH=1 или OCI");
if (platforms.includes(",") && !push && !oci) {
  throw new Error("Multi-arch требует PUSH=1 для registry или OCI=dist/gigaedge.oci для локального OCI-архива");
}

const args = [
  "buildx",
  "build",
  "--platform",
  platforms,
  "--build-arg",
  `BUILD_JOBS=${jobs}`,
  "--tag",
  image,
];
if (push) args.push("--push");
else if (oci) args.push("--output", `type=oci,dest=${oci}`);
else args.push("--load");
args.push(".");

console.log(`docker ${args.join(" ")}`);
const child = Bun.spawn(["docker", ...args], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
const exitCode = await child.exited;
if (exitCode !== 0) throw new Error(`docker buildx завершился с кодом ${exitCode}`);

export {};
