import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  companionEntry,
  decodeDescription,
  decodeReply,
  decodeStore,
  EssenceClient,
  ESSENCE_PACKAGE,
} from "../../src/trailcam/essence/client";
import { EssenceProfile } from "../../src/trailcam/essence/consent";
import { chooseEssence } from "../../src/trailcam/essence/native";

// E3 owns this public data. Test-only path also supports testing an unreleased local pair offline.
const fixturePath =
  process.env.ESSENCE_TEST_WIRE ??
  path.resolve(
    import.meta.dir,
    "../../../../node_modules",
    ESSENCE_PACKAGE,
    "contracts/v1/onboarding.json",
  );
test.skipIf(!process.env.ESSENCE_TEST_WIRE && !fs.existsSync(fixturePath))(
  "public companion wire examples pass the host decoders",
  () => {
    const { fixtures } = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    for (const { request, response } of fixtures) {
      if (!response.ok) {
        expect(() => decodeReply(response, request.id)).toThrow(
          expect.objectContaining({ code: response.error.code }),
        );
      } else {
        const result = decodeReply(response, request.id);
        if (request.op === "describe")
          expect(decodeDescription(result).protocol.major).toBe(request.v);
        else expect(decodeStore(result).format).toBe(response.result.format);
      }
    }
  },
);
const engine = {
  packageVersion: "0.0.0-test",
  protocol: { major: 1, minor: 9 },
  storeFormats: { read: [0, 1], write: [1] },
  capabilities: { store: 1 },
};
const fail = (code: string) => expect.objectContaining({ code });
test("accept additional minor fields but reject incompatible engines and mismatched replies", async () => {
  const handshake = (result: unknown) =>
    new EssenceClient(async (r) => {
      expect(r).toMatchObject({ op: "describe", args: {}, v: 1 });
      return { v: 1, id: r.id, ok: true, result };
    }).describe();
  expect(await handshake({ ...engine, extra: true })).toMatchObject(engine);
  await expect(
    handshake({ ...engine, protocol: { major: 2, minor: 0 } }),
  ).rejects.toThrow(fail("unsupported_protocol"));
  await expect(
    handshake({ ...engine, capabilities: { store: 2 } }),
  ).rejects.toThrow(fail("capability"));
  expect(() =>
    decodeReply({ v: 1, id: "other", ok: true, result: engine }, "expected"),
  ).toThrow(fail("transport"));
});
let temp: string;
let profile: EssenceProfile;
let cwd: string;
beforeEach(() => {
  temp = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "trailcam-native-")),
  );
  const home = path.join(temp, "home");
  cwd = path.join(temp, "workspace");
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  profile = new EssenceProfile(home, "work", cwd);
});
afterEach(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});
test("a missing package never resolves from project dependencies or external symlinks", () => {
  const installed = path.join(temp, "prefix/node_modules/trailcam/dist/cli.js");
  const file = (p: string) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, "");
  };
  file(installed);
  const relative = `${ESSENCE_PACKAGE}/scripts/essence-protocol.py`;
  const hostile = path.join(cwd, "node_modules", relative);
  file(hostile);
  expect(() => companionEntry(installed, cwd)).toThrow(fail("missing"));
  const local = path.join(temp, "prefix/node_modules", relative);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.symlinkSync(hostile, local);
  expect(() => companionEntry(installed, cwd)).toThrow(fail("missing"));
  fs.unlinkSync(local);
  file(local);
  expect(companionEntry(installed, cwd)).toBe(local);
  expect(() =>
    companionEntry(path.join(cwd, "src/trailcam-entry.ts"), cwd),
  ).toThrow(fail("missing"));
});
const noCall = new EssenceClient(async () => {
  throw new Error("Unexpected engine call");
});
test("canceling fresh setup even at final confirmation writes neither consent nor store", async () => {
  for (const answers of [
    [undefined],
    ["Start fresh", "Cancel"],
    ["Start fresh", "work"],
  ]) {
    await chooseEssence(
      {
        select: async () => answers.shift(),
        input: async () => undefined,
        confirm: async () => false,
      },
      noCall,
      engine,
      profile,
      undefined,
      "chat/model",
    );
    expect(fs.existsSync(path.dirname(profile.file))).toBe(false);
  }
});
test("existing-store consent is read-only, scope-specific, and revocable without deleting files", async () => {
  const other = new EssenceProfile(path.join(temp, "home"), "personal", cwd);
  const store = path.join(temp, "shared");
  fs.mkdirSync(store);
  const text = path.join(store, "portable-note");
  fs.writeFileSync(text, "keep");
  const client = new EssenceClient(async (r) => {
    expect(r.op).toBe("store.inspect");
    expect(r.args.path).toBe(store);
    return {
      v: 1,
      id: r.id,
      ok: true,
      result: {
        kind: "legacy",
        format: 0,
        writable: false,
        migrationRequired: true,
        documents: { portrait: 1, landscapes: 3, months: 7 },
      },
    };
  });
  const choices = ["Use an existing store", "work"];
  await chooseEssence(
    {
      select: async () => choices.shift(),
      input: async () => store,
      confirm: async (_, msg) => {
        expect(msg).toContain("3 landscapes");
        expect(msg).toContain("No migration will run");
        expect(msg).toContain("Shared contents");
        return true;
      },
    },
    client,
    engine,
    profile,
    undefined,
    "chat/model",
  );
  expect(profile.read()).toEqual({
    mode: "read-only",
    path: store,
    scope: "work",
    learning: false,
  });
  expect(other.read()).toBeUndefined();
  await expect(profile.save(undefined, { mode: "off" })).rejects.toThrow(
    "changed",
  );
  await profile.save(profile.read(), { mode: "off" });
  expect(profile.read()).toEqual({ mode: "off" });
  expect(fs.readFileSync(text, "utf8")).toBe("keep");
});
