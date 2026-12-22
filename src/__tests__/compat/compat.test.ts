import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import recorded from "./events.json";

/**
 * Replays events recorded from real OpenCode releases into the built package, loaded the way each
 * release loads it. The notification command is a stub that logs one line per notification.
 *
 * Set NOTIFY_PACKAGE_DIR to test an unpacked release instead of this checkout.
 */

type Host = { loader: string; permission: object[]; question: object[] };
const hosts = Object.entries(recorded as Record<string, Host>);
const root = resolve(import.meta.dir, "../../..");
const temp = mkdtempSync(join(tmpdir(), "opencode-notify-compat-"));
const packageDir = join(temp, "package");
const bin = join(temp, "bin");

function script(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

beforeAll(async () => {
  if (process.env.NOTIFY_PACKAGE_DIR) {
    cpSync(process.env.NOTIFY_PACKAGE_DIR, packageDir, { recursive: true });
  } else {
    await Bun.$`bun run build:js --outdir ${join(packageDir, "dist")}`.cwd(root).quiet();
    cpSync(join(root, "package.json"), join(packageDir, "package.json"));
  }

  const notifier = `echo "$*" | tr '\\n' ' ' >> "$NOTIFY_LOG"; echo >> "$NOTIFY_LOG"; echo "$NOTIFY_RESPONSE"`;
  script(join(packageDir, "dist/OpenCodeNotifier.app/Contents/MacOS/opencode-notifier"), notifier); // macOS
  script(join(bin, "notify-send"), notifier); // Linux
  // Report another app as focused, and never touch the real desktop.
  script(join(bin, "osascript"), "echo SomeOtherApp");
  for (const command of ["open", "wmctrl", "xdotool"]) script(join(bin, command), "exit 1");
});

afterAll(() => rmSync(temp, { recursive: true, force: true }));

async function replay(loader: string, events: object[], response = { action: "dismissed", activated: false }) {
  const home = mkdtempSync(join(temp, "home-"));
  const log = join(home, "notifications.log");
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "host.ts"), packageDir, loader, JSON.stringify(events)], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, NOTIFY_LOG: log, NOTIFY_RESPONSE: JSON.stringify(response) },
    stderr: "inherit",
  });
  const output = await new Response(child.stdout).text();
  const result = JSON.parse(output.trim().split("\n").at(-1)!) as { error?: string; replies: any[] };
  const notifications = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { ...result, notifications };
}

/** The same request again under new IDs, as when the agent runs two tools at once. */
const another = (events: object[]) => JSON.parse(JSON.stringify(events).replaceAll('"per_', '"per_2')) as object[];

describe.skipIf(process.platform === "win32")("packaged plugin", () => {
  for (const [version, host] of hosts) {
    describe(`OpenCode ${version}`, () => {
      test("shows one notification for a permission request", async () => {
        const { error, notifications } = await replay(host.loader, host.permission);
        expect(error).toBeUndefined();
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toContain("echo compat");
      });

      test("shows one notification for a question", async () => {
        const { error, notifications } = await replay(host.loader, host.question);
        expect(error).toBeUndefined();
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toContain("Which colour?");
      });

      test("ignores a repeated event", async () => {
        for (const events of [host.permission, host.question]) {
          const { error, notifications } = await replay(host.loader, [...events, ...events]);
          expect(error).toBeUndefined();
          expect(notifications).toHaveLength(1);
        }
      });

      // notify-send cannot report a click, so only the macOS stub can answer.
      test.skipIf(process.platform !== "darwin")("sends the clicked answer back", async () => {
        const { replies } = await replay(host.loader, host.permission, { action: "accept", activated: true });
        const asked: any = host.permission.find((event: any) => event.type === "permission.asked");
        const { id, sessionID } = asked.properties ?? asked.data;
        expect(replies).toEqual([{ sessionID, requestID: id, reply: "once" }]);
      });

      // Known gap: a request that arrives while a popup is open gets none, by design so far.
      // Fixing it means choosing between a queue and several popups at once.
      test.failing("shows a notification for each of two simultaneous requests", async () => {
        const { notifications } = await replay(host.loader, [...host.permission, ...another(host.permission)]);
        expect(notifications).toHaveLength(2);
      });
    });
  }
});
