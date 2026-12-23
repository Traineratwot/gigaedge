const port = Number(process.env.GIGAEDGE_PORT ?? 8080);

Bun.serve({
  port,
  hostname: "0.0.0.0",
  fetch(request) {
    if (new URL(request.url).pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }
    return new Response("GigaEdge Web", { status: 200 });
  },
});

console.log(`GigaEdge Web listening on ${port}`);
