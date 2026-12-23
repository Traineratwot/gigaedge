import { extname, resolve, sep } from "node:path";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

export async function serveStatic(publicDir: string, pathname: string): Promise<Response> {
  const root = resolve(publicDir);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const requested = resolve(root, `.${decoded === "/" ? "/index.html" : decoded}`);
  if (requested !== root && !requested.startsWith(`${root}${sep}`)) {
    return new Response("Forbidden", { status: 403 });
  }
  let file = Bun.file(requested);
  let selected = requested;
  if (!(await file.exists()) && !extname(requested)) {
    selected = resolve(root, "index.html");
    file = Bun.file(selected);
  }
  if (!(await file.exists())) return new Response("Not found", { status: 404 });
  const extension = extname(selected);
  const immutable = pathname.startsWith("/assets/");
  return new Response(file, {
    headers: {
      "Content-Type": contentTypes[extension] ?? "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });
}
