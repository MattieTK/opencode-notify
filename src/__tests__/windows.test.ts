import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { WindowsNotifier } from "../notify/windows";

describe("WindowsNotifier", () => {
  test("isAvailable returns false on non-Windows platforms", async () => {
    const notifier = new WindowsNotifier();
    const result = await notifier.isAvailable();

    if (process.platform !== "win32") {
      expect(result).toBe(false);
    } else {
      expect(typeof result).toBe("boolean");
    }
  });
});

describe("WindowsNotifier (unit tests)", () => {
  test("normalises accept action correctly", () => {
    const notifier = new WindowsNotifier();
    const normalise = (notifier as unknown as { normaliseAction: (v: string) => string }).normaliseAction.bind(notifier);

    expect(normalise("accept")).toBe("accept");
    expect(normalise("Accept")).toBe("accept");
  });

  test("normalises always action correctly", () => {
    const notifier = new WindowsNotifier();
    const normalise = (notifier as unknown as { normaliseAction: (v: string) => string }).normaliseAction.bind(notifier);

    expect(normalise("always")).toBe("always");
    expect(normalise("Always")).toBe("always");
  });

  test("normalises reject action correctly", () => {
    const notifier = new WindowsNotifier();
    const normalise = (notifier as unknown as { normaliseAction: (v: string) => string }).normaliseAction.bind(notifier);

    expect(normalise("reject")).toBe("reject");
    expect(normalise("Reject")).toBe("reject");
  });

  test("passes through unknown actions", () => {
    const notifier = new WindowsNotifier();
    const normalise = (notifier as unknown as { normaliseAction: (v: string) => string }).normaliseAction.bind(notifier);

    expect(normalise("custom")).toBe("custom");
  });

  test("mapSoundToWindows maps macOS sounds", () => {
    const notifier = new WindowsNotifier();
    const map = (notifier as unknown as { mapSoundToWindows: (s?: string) => string }).mapSoundToWindows.bind(notifier);

    expect(map("Submarine")).toBe("ms-winsoundevent:Notification.Default");
    expect(map("Glass")).toBe("ms-winsoundevent:Notification.IM");
    expect(map("Basso")).toBe("ms-winsoundevent:Notification.Reminder");
    expect(map("Ping")).toBe("ms-winsoundevent:Notification.Mail");
    expect(map("Pop")).toBe("ms-winsoundevent:Notification.SMS");
  });

  test("mapSoundToWindows returns default for unknown sounds", () => {
    const notifier = new WindowsNotifier();
    const map = (notifier as unknown as { mapSoundToWindows: (s?: string) => string }).mapSoundToWindows.bind(notifier);

    expect(map("UnknownSound")).toBe("ms-winsoundevent:Notification.Default");
    expect(map(undefined)).toBe("ms-winsoundevent:Notification.Default");
  });
});

/**
 * Runs the installed powertoast's option parser, XML builder and PowerShell event parser. Only its
 * Windows version check and the `pwsh` command are replaced, so this does not prove that Windows
 * displays the toast or delivers a click.
 */
describe.skipIf(process.platform === "win32")("WindowsNotifier with the installed powertoast", () => {
  const bin = mkdtempSync(join(tmpdir(), "opencode-notify-pwsh-"));
  const path = process.env.PATH;
  let powertoast: { Toast: unknown; isWinRTAvailable: boolean };
  let xml = "";

  beforeAll(async () => {
    const lib = join(import.meta.dir, "../../node_modules/powertoast/lib");
    const { parse } = await import(join(lib, "option.js"));
    const { xmlStringBuilder } = await import(join(lib, "xml.js"));
    const { notify } = await import(join(lib, "toaster/powershell.js"));

    class Toast extends EventEmitter {
      options: unknown;
      constructor(options: object) {
        super();
        this.options = parse(options);
      }
      async show() {
        xml = xmlStringBuilder(this.options);
        await notify.call(this, xml, { keepalive: 1 });
      }
    }
    powertoast = { Toast, isWinRTAvailable: false };
    process.env.PATH = `${bin}${delimiter}${path}`;
  });

  afterAll(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  });

  /** Show a permission toast while the stub `pwsh` prints what a real one prints for an event. */
  function notify(stdout: string) {
    writeFileSync(join(bin, "pwsh"), `#!/bin/sh\necho '${stdout}'\n`);
    chmodSync(join(bin, "pwsh"), 0o755);
    const notifier = new WindowsNotifier();
    (notifier as unknown as { powertoast: unknown }).powertoast = powertoast;
    return notifier.notify({
      title: "Opencode Permission Request",
      message: "echo compat",
      sound: "Submarine",
      actions: ["Accept", "Always", "Reject", "Dismiss"],
    });
  }
  const activated = (launch: string) =>
    `<@onActivated><@args>${launch}</@args><@input></@input></@onActivated>`;

  test("sends buttons and sound in the shape powertoast reads", async () => {
    await notify("");
    const buttons = [...xml.matchAll(/<action content="(\w+)" arguments="(\w+)" activationType="(\w+)"/g)];
    expect(buttons.map((match) => match.slice(1))).toEqual([
      ["Accept", "accept", "background"],
      ["Always", "always", "background"],
      ["Reject", "reject", "background"],
      ["Dismiss", "dismiss", "background"],
    ]);
    expect(xml).toContain('src="ms-winsoundevent:Notification.Default"');
  });

  for (const action of ["accept", "always", "reject", "dismiss"]) {
    test(`reports a click on ${action}`, async () => {
      expect(await notify(activated(action))).toEqual({ action, activated: true });
    });
  }

  test("does not approve when the toast body is clicked", async () => {
    expect(await notify(activated(""))).toEqual({ action: "view", activated: true });
  });

  test("settles when the toast times out", async () => {
    expect(await notify("<@onDismissed>TimedOut</@onDismissed>")).toEqual({ action: "dismissed", activated: false });
  });

  test("settles when PowerShell reports no event", async () => {
    expect(await notify("")).toEqual({ action: "dismissed", activated: false });
  }, 2000);
});
