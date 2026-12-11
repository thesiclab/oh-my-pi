import { expect, test } from "bun:test";
import { runGuard } from "../../../../extensions/item17/guard";
import { guardTargets, parkedNote } from "../../../../extensions/item17/index";
import {
  approvalsText,
  monitor,
  OperatorQueue,
  reading,
  type Queue,
} from "../../../../extensions/item17/indicator";

const origin = "https://approval.example.org";
const windowReview = {
  id: "q20261210150000-00000001",
  who: "job:publisher",
  operation: "POST /items/42",
  tier: "window",
} as const;
const touch = {
  ...windowReview,
  id: "q20261210150100-00000002",
  who: "job:backup",
  operation: "rotate_archive",
  tier: "touch",
} as const;
const snapshot = (...reviews: Queue["reviews"]): Queue => ({
  at: Math.floor(Date.now() / 1000),
  window_until: null,
  reviews,
});

test("only fresh, complete snapshots can offer an action", () => {
  const q = { ...snapshot(windowReview), v: 1, ok: true };
  expect(reading(q)?.reviews).toEqual([windowReview]);
  for (const data of [
    { ...q, at: q.at - 61 },
    { ...q, reviews: [touch, touch] },
    { ...q, reviews: [{ ...touch, tier: "free" }] },
    {
      ...q,
      reviews: [
        { ...touch, operation: "bad\\u001b".replace("\\u001b", "\x1b") },
      ],
    },
    { ...q, reviews: [{ ...touch, id: "//elsewhere" }] },
  ])
    expect(reading(data)).toBeUndefined();
  expect(approvalsText(snapshot(), origin)).toContain("nothing waits");
  expect(approvalsText(snapshot(touch), origin)).toContain(
    `${origin}/r/${touch.id}`,
  );
});

test("a denied hook or a broken guard blocks instead of running the tool or leaking its output", async () => {
  const guard =
    "const {tool_name} = JSON.parse(await Bun.stdin.text()); if (tool_name === 'Bash') process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Window closed'}}));";
  const cmd = [process.execPath, "-e", guard];
  const signal = AbortSignal.timeout(4000);
  expect(
    await runGuard(cmd, import.meta.dir, { tool_name: "Bash" }, signal),
  ).toBe("Window closed");
  expect(
    await runGuard(cmd, import.meta.dir, { tool_name: "Read" }, signal),
  ).toBeUndefined();
  for (const script of [
    'process.stdout.write("private output")',
    'process.stderr.write("private output");process.exit(2)',
  ]) {
    expect(
      await runGuard(
        [process.execPath, "-e", script],
        import.meta.dir,
        {},
        signal,
      ),
    ).toMatch(/^Item 17 guard unavailable/);
  }
});

test("a background Touch resolves elsewhere without opening a page; a queued Window can be approved or denied", async () => {
  for (const decision of ["action", "deny"] as const) {
    const frames: {
      message: string;
      label: string;
      signal: AbortSignal;
      answer: (value: "deny" | "action") => void;
    }[] = [];
    const opened = Promise.withResolvers<string>();
    const q = new OperatorQueue(
      origin,
      {
        setStatus() {},
        notify() {},
        reviewRequest(message, label, signal) {
          const answered = Promise.withResolvers<
            "action" | "deny" | undefined
          >();
          frames.push({ message, label, signal, answer: answered.resolve });
          return answered.promise;
        },
      },
      async (url) => opened.resolve(url),
    );
    q.update(snapshot(touch, windowReview));
    expect(frames.length).toBe(1);
    expect(frames[0].message).toContain("job:backup");
    expect(frames[0].message).toContain("rotate_archive");
    expect(frames[0].message).toContain(
      "Touch your key / approve on your phone",
    );
    expect(frames[0].label).not.toBe("Approve");
    q.update(snapshot(windowReview));
    expect(frames[0].signal.aborted).toBe(true);
    frames[0].answer("action");
    expect(frames[1].label).toBe("Approve");
    expect(frames[1].message).toContain("POST /items/42");
    frames[1].answer(decision);
    expect(await opened.promise).toBe(
      `${origin}/r/${windowReview.id}${decision === "deny" ? "#deny" : ""}`,
    );
    q.stop();
  }
});

test("an announced priority takes focus only when visible; a dismissed record resurfaces when its operation changes", async () => {
  const frames: { message: string; signal: AbortSignal; dismiss(): void }[] =
    [];
  const q = new OperatorQueue(
    origin,
    {
      setStatus() {},
      notify() {},
      reviewRequest(message, _action, signal) {
        return new Promise((resolve) =>
          frames.push({ message, signal, dismiss: () => resolve(undefined) }),
        );
      },
    },
    async () => {
      throw new Error("unexpected browser");
    },
  );
  try {
    q.update(snapshot(touch));
    q.prefer(windowReview.id);
    q.update(snapshot(touch));
    expect(frames[0].signal.aborted).toBe(false);
    q.update(snapshot(touch, windowReview));
    expect(frames[0].signal.aborted).toBe(true);
    expect(frames[1].message).toContain(windowReview.operation);
    frames[1].dismiss();
    await Bun.sleep(0);
    expect(frames[2].message).toContain(touch.operation);
    frames[2].dismiss();
    await Bun.sleep(0);
    q.update(
      snapshot({ ...touch, operation: "rotated operation" }, windowReview),
    );
    expect(frames[3].message).toContain("rotated operation");
  } finally {
    q.stop();
  }
});

test("Touch Deny starts its request-bound ceremony without holding up the next prompt", async () => {
  const launcher = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const urls: string[] = [];
  const q = new OperatorQueue(
    origin,
    {
      notify() {},
      setStatus() {},
      async reviewRequest(message) {
        if (message.includes(touch.who)) return "deny";
        next.resolve();
        return undefined;
      },
    },
    (url) => {
      urls.push(url);
      return launcher.promise;
    },
  );
  try {
    q.update(snapshot(touch, windowReview));
    await next.promise;
    expect(urls).toEqual([`${origin}/r/${touch.id}#deny`]);
  } finally {
    q.stop();
    launcher.resolve();
  }
});

test("MCP output cannot override a trusted tier, invent ownership, or select a ceremony URL", () => {
  const answer = `HTTP 423: github-pr-merge: window required; ${origin}/r/${touch.id}`;
  expect(parkedNote(answer, origin, [touch])).toBeUndefined();
  const actual = `Cloudflare approval required: ${origin}/r/${touch.id}; after approval, retry the same arguments`;
  const note = parkedNote(actual, origin, [touch]);
  expect(note).toContain(`pending touch request`);
  expect(note).toContain(`/approvals ${touch.id}`);
  expect(note).not.toContain("https:");
  expect(note).not.toContain("this call is waiting");
  expect(parkedNote(actual, origin, [])).toBeUndefined();
  expect(
    parkedNote(actual.replace(origin, "https://evil.example"), origin, [touch]),
  ).toBeUndefined();
  expect(
    parkedNote(actual.replace(touch.id, `${touch.id}/../`), origin, [touch]),
  ).toBeUndefined();
});

test("the window shortcut requests a ceremony once, not a grant; the open window needs no second request", async () => {
  const calls: string[] = [];
  const started = Promise.withResolvers<unknown>();
  const m = monitor(
    origin,
    { setStatus() {}, notify() {} },
    async () => {
      throw new Error("unexpected browser");
    },
    async (_origin, route) => {
      calls.push(route);
      return route === "reviews"
        ? { ...snapshot(), ok: true, v: 1 }
        : started.promise;
    },
  );
  try {
    const first = m.requestWindow();
    await m.requestWindow();
    started.resolve({ v: 1, ok: true, request: touch.id });
    await first;
    expect(m.queue.current?.window_until).toBeNull();
    m.queue.update({
      ...snapshot(),
      window_until: Math.floor(Date.now() / 1000) + 3600,
    });
    await m.requestWindow();
    expect(calls).toEqual(["reviews", "window/begin"]);
  } finally {
    m.stop();
  }
});

test("the guard sees every member of a Read list and refuses URL-addressed writes", () => {
  expect(
    guardTargets("Read", { path: "a.ts;/etc/shadow:1-2" }, () => ["/w/a.ts"]),
  ).toEqual({
    paths: ["/w/a.ts", "a.ts", "/etc/shadow:1-2"],
  });
  expect(
    guardTargets("Write", { path: "conflict://*" }, () => ["/w/x"]),
  ).toEqual({
    block:
      "Item 17 cannot check which files a URL-addressed write changes; write the file by path.",
  });
  expect(guardTargets("Edit", { path: "b.ts" }, () => [])).toEqual({
    block: "Item 17 could not identify the write targets.",
  });
  expect(guardTargets("Write", { path: "b.ts" }, () => ["/w/b.ts"])).toEqual({
    paths: ["/w/b.ts"],
  });
  expect(guardTargets("Bash", { command: "ls" }, undefined)).toEqual({
    paths: [],
  });
});
