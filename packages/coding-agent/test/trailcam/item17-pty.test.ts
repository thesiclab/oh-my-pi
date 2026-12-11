import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils";
import { KittyTerminal, loadModuleSync } from "kitty-vt-wasm";

const root = path.resolve(import.meta.dir, "../../../..");
const launcher = path.join(root, "trailcam");
const wasm = loadModuleSync(
  Bun.resolveSync("kitty-vt-wasm/kitty-vt.wasm", import.meta.dir),
);
const rid = "q20261210150000-01234567";

// Stand-in for the site's stdio client. This fixture never starts the installed client.
const stdio = `import { createInterface } from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
 const res = await fetch('http://localhost/mcp/cloudflare',{unix:process.argv[2],method:'POST',body:line});
 if(res.status!==202) process.stdout.write((await res.text())+'\\n');
}`;

for (const shortcut of ["ctrl+alt+w", "ctrl+o"] as const) test.skipIf(process.platform !== "linux")(
  `the active TUI hands off Touch and requests a window with ${shortcut} configured`,
  async () => {
    using temp = TempDir.createSync("item17-");
    const home = temp.path();
    const app = path.join(home, "operator");
    const project = path.join(home, "project");
    const agentDir = path.join(home, ".trailcam", "agent");
    await fs.mkdir(project);
    await fs.mkdir(path.dirname(agentDir), { mode: 0o700 });
    await fs.cp(path.join(root, "extensions/item17"), app, { recursive: true });
    let pending = false;
    const windowId = "q20261210150100-01234568";
    let windowRequested = false,
      windowOpen = false;
    const socket = path.join(home, "gate.sock");
    const opened = Promise.withResolvers<string>();
    const client = path.join(home, "pipe.ts");
    const opener = path.join(home, "open.ts");
    const cert = path.join(home, "server.pem"),
      key = path.join(home, "server.key");
    const made = Bun.spawnSync([
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=approval.fixture.invalid",
      "-addext",
      "subjectAltName=DNS:approval.fixture.invalid",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
    ]);
    if (made.exitCode !== 0)
      throw new Error("Could not create offline fixture certificate");
    let transportProbe = false;
    const probePaths: string[] = [];
    using service = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls: { cert: Bun.file(cert), key: Bun.file(key) },
      fetch(req) {
        const route = new URL(req.url).pathname;
        if (transportProbe) {
          probePaths.push(route);
          return route === "/api/reviews" ? Response.redirect(`${origin}/redirected`, 307) : Response.json({ ok: true });
        }
        if (
          !["/api/reviews", "/api/window/begin"].includes(route) ||
          req.method !== "POST" ||
          req.headers.get("origin") !== origin ||
          req.headers.get("host") !== new URL(origin).host
        )
          return new Response(null, { status: 403 });
        if (route === "/api/window/begin") {
          windowRequested = true;
          return Response.json({ v: 1, ok: true, request: windowId });
        }
        return Response.json({
          v: 1,
          ok: true,
          at: Math.floor(Date.now() / 1000),
          window_until: windowOpen
            ? Math.floor(Date.now() / 1000) + 3600
            : null,
          reviews: [
            ...(pending ? [{ id: rid, who: "job:sample", operation: "Review sample change", tier: "touch" }] : []),
            ...(windowRequested && !windowOpen ? [{ id: windowId, tier: "touch", who: "approval service", operation: "Open fixture window" }] : []),
          ],
        });
      },
    });
    const origin = `https://approval.fixture.invalid:${service.port}`;
    await Bun.write(
      opener,
      `await fetch("http://localhost/test-opener", {unix:process.argv[2],method:"POST",body:process.argv[3]});`,
    );
    await Bun.write(client, stdio);
    await Bun.write(
      path.join(app, "site.json"),
      JSON.stringify({
        approvalOrigin: origin,
        approvalAddress: "127.0.0.1",
        windowShortcut: shortcut,
        openPage: [process.execPath, opener, socket],
        guard: [process.execPath, "-e", "await Bun.stdin.text()"],
      }),
    );
    await Bun.write(
      path.join(app, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "item17-test": {
            type: "stdio",
            command: process.execPath,
            args: [client, socket],
          },
        },
      }),
    );
    await Bun.write(
      path.join(agentDir, "config.yml"),
      JSON.stringify({
        mcp: { shared: false },
        startup: { checkUpdate: false, setupWizard: false },
      }),
    );
    const listed = Promise.withResolvers<void>();
    using _gate = Bun.serve({
      unix: socket,
      async fetch(req) {
        const route = new URL(req.url).pathname;
        if (route === "/test-opener") {
          opened.resolve(await req.text());
          return new Response(null, { status: 204 });
        }
        if (route !== "/mcp/cloudflare")
          return new Response(null, { status: 404 });
        const { method, id } = (await req.json()) as {
          method: string;
          id: string | number;
        };
        if (method === "tools/call") {
          pending = true;
          return Response.json(
            { hop: "gate", error: `Approval required: ${origin}/r/${rid}` },
            { status: 423 },
          );
        }
        if (method.startsWith("notifications/"))
          return new Response(null, { status: 202 });
        const result =
          method === "initialize"
            ? {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "fixture", version: "1" },
              }
            : {
                tools: [
                  {
                    name: "read_sample",
                    inputSchema: { type: "object", properties: {} },
                  },
                ],
              };
        if (method === "tools/list") listed.resolve();
        return Response.json({ jsonrpc: "2.0", id, result });
      },
    });
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      NODE_EXTRA_CA_CERTS: cert,
      NO_PROXY: "127.0.0.1,localhost",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      OMP_TUI_NATIVE: "0",
      PI_TUI_NATIVE: "0",
      BUN_CONFIG_NO_INSTALL: "1",
      TRAILCAM_NO_ESSENCE: "1",
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      AWS_EC2_METADATA_DISABLED: "true",
    };
    if (shortcut !== "ctrl+o") {
      transportProbe = true;
      const probe = Bun.spawn([process.execPath, "-e", `
        import { operatorApi } from ${JSON.stringify(path.join(root, "extensions/item17/indicator.ts"))};
        for (const name of ["wrong.fixture.invalid", "approval.fixture.invalid"]) {
          try { await operatorApi("https://" + name + ":${service.port}", "reviews", new AbortController().signal, "127.0.0.1"); process.exit(1); }
          catch { /* both must fail closed */ }
        }`], { env, cwd: project, stderr: "pipe" });
      expect(await probe.exited).toBe(0);
      expect(probePaths).toEqual(["/api/reviews"]); // no HTTP on a name mismatch, no redirect hop
      transportProbe = false;
    }
    // Trust through the public command, not by manufacturing trust-store entries.
    const trust = Bun.spawn([launcher, "trust", app], {
      cwd: project,
      env,
      stdin: new Blob(["y\n"]),
      stdout: "pipe",
      stderr: "pipe",
    });
    if ((await trust.exited) !== 0)
      throw new Error(await new Response(trust.stderr).text());
    using vt = KittyTerminal.createSync({ columns: 120, rows: 35, wasm });
    let changed = Promise.withResolvers<void>();
    await using tty = new Bun.Terminal({
      cols: 120,
      rows: 35,
      data(_term, bytes) {
        vt.write(bytes);
        changed.resolve();
        changed = Promise.withResolvers<void>();
      },
    });
    const proc = Bun.spawn(
      [
        launcher,
        "--extension",
        app,
        "--offline",
        "--no-session",
        "--no-title",
        "--no-lsp",
      ],
      {
        cwd: project,
        env,
        terminal: tty,
        timeout: 20000,
      },
    );
    async function until(predicate: () => boolean) {
      while (!predicate()) {
        if (proc.exitCode !== null || proc.signalCode)
          throw new Error(`Exited before expected frame:\n${vt.text()}`);
        await Promise.race([changed.promise, proc.exited]);
      }
    }
    try {
      await Promise.race([
        listed.promise,
        proc.exited.then(() => {
          throw new Error(`Pipe not discovered:\n${vt.text()}`);
        }),
      ]);
      if (shortcut === "ctrl+o") await until(() => vt.text().includes("conflicts with a Trailcam binding"));
      // A call from the site's operator identity parks at the gate after this TUI is running.
      const parked = await fetch("http://localhost/mcp/cloudflare", {
        unix: socket,
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "sample", arguments: {} },
        }),
      });
      expect(parked.status).toBe(423);
      await until(
        () =>
          vt.text().includes("Review sample change") &&
          vt.text().includes("Open approval page"),
      );
      if (shortcut === "ctrl+o") {
        // Reserved key: preserve Trailcam's binding. The slash command still works over SSH.
        tty.write("\t");
        tty.write("/approvals window");
        tty.write("\r");
      } else tty.write("\x1b[119;7u"); // Kitty protocol: Ctrl+Alt+W
      await until(
        () =>
          vt.text().includes("Open fixture window") &&
          vt.text().includes("phone fingerprint"),
      );
      expect(windowRequested).toBe(true);
      windowOpen = true; // the fixture phone completed its own ceremony
      await until(
        () =>
          vt.text().includes("Review sample change") &&
          vt.text().includes("Window open until"),
      );
      await Bun.sleep(550); // native approval arming interval
      tty.write("\r");
      await until(() => !vt.text().includes("Open approval page"));
      // The configured opener receives only the pinned origin and the gate's request id.
      expect(await Promise.race([opened.promise, proc.exited])).toBe(
        `${origin}/r/${rid}#touch`,
      );
      expect(pending).toBe(true);
      pending = false;
    } finally {
      proc.kill();
      await proc.exited;
    }
  },
  30000,
);
