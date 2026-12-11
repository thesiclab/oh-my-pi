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

test("a parked gate answer becomes plain words only for a request that is really waiting", () => {
  const id = "q20261210150000-0000abcd";
  const waiting = new Set([id]);
  const answer = `HTTP 423: github-pr-merge: window required; ${origin}/r/${id}`;
  expect(parkedNote(answer, origin, waiting)).toBe(
    `Item 17: this call is waiting for approval (github-pr-merge, window). The operator needs to review this request at ${origin}/r/${id}, then the call can be run again. Do not retry another way.`,
  );
  expect(
    parkedNote(
      answer.replace("window required", "touch required"),
      origin,
      waiting,
    ),
  ).toContain("one touch");
  expect(parkedNote(answer, origin, new Set())).toBeUndefined();
  expect(
    parkedNote(answer.replace(origin, "https://evil.example"), origin, waiting),
  ).toBeUndefined();
  expect(
    parkedNote(answer.replace(origin, `${origin}/r/x`), origin, waiting),
  ).toBeUndefined();
  expect(
    parkedNote(`${answer}/../../elsewhere`, origin, waiting),
  ).toBeUndefined();
  expect(parkedNote("ordinary output", origin, waiting)).toBeUndefined();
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
