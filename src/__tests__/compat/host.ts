/**
 * Loads a built package the way one OpenCode version does, then replays events captured from
 * that version. Runs as its own process, so HOME and PATH point at the test's stubs.
 *
 * Usage: bun host.ts <package directory> <loader> <JSON events>
 * Prints { error?, replies } as JSON.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Loader = "v1-main" | "v1-server" | "v2";
type Event = { type: string; properties?: any; data?: any };

const [directory, loader, input] = process.argv.slice(2) as [string, Loader, string];
const events = JSON.parse(input) as Event[];
const manifest = await Bun.file(join(directory, "package.json")).json();
const replies: unknown[] = [];

function entrypoint(): string {
  // 1.1.x imports the package directory, which resolves to `main`. Later versions try `./server` first.
  const server = manifest.exports?.["./server"]?.default;
  return pathToFileURL(join(directory, loader === "v1-main" ? manifest.main : (server ?? manifest.main))).href;
}

const client = {
  postSessionIdPermissionsPermissionId: async ({ path, body }: any) => {
    replies.push({ sessionID: path.id, requestID: path.permissionID, reply: body.response });
  },
};

async function loadV1(mod: Record<string, any>) {
  if (loader === "v1-server" && typeof mod.default === "object") {
    if (typeof mod.default.server !== "function") throw new Error("must default export an object with server()");
    return [await mod.default.server({ client })];
  }
  const hooks = [];
  for (const plugin of new Set(Object.values(mod))) {
    if (typeof plugin !== "function") throw new TypeError("Plugin export is not a function");
    hooks.push(await plugin({ client }));
  }
  return hooks;
}

async function runV1(mod: Record<string, any>) {
  const handled: unknown[] = [];
  for (const hooks of await loadV1(mod)) {
    for (const event of events) {
      const part = event.properties?.part;
      if (part?.state?.status === "running") {
        const call = { tool: part.tool, sessionID: part.sessionID, callID: part.callID };
        handled.push(hooks["tool.execute.before"]?.(call, { args: part.state.input }));
      }
      handled.push(hooks.event?.({ event }));
    }
  }
  await Promise.all(handled);
}

async function runV2(mod: Record<string, any>) {
  const plugin = mod.default;
  if (typeof plugin !== "object" || typeof plugin?.id !== "string" || typeof (plugin.effect ?? plugin.setup) !== "function") {
    throw new Error("Plugin must export a default definition with an id and an effect or setup function.");
  }
  await plugin.setup({
    event: {
      subscribe: async function* () {
        yield* events;
      },
    },
    permission: {
      reply: async (body: any) => {
        replies.push({ sessionID: body.sessionID, requestID: body.requestID, reply: body.decision });
      },
    },
  });
}

let error: string | undefined;
// Printed on exit rather than after the run: V2 never waits for a plugin's event handlers, but a
// notification in progress keeps this process alive.
process.on("exit", () => console.log(JSON.stringify({ error, replies })));
try {
  const mod = await import(entrypoint());
  await (loader === "v2" ? runV2(mod) : runV1(mod));
} catch (cause) {
  error = cause instanceof Error ? cause.message : String(cause);
}
