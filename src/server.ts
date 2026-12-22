import { opencodeNotifyPlugin } from "./index";

/**
 * `./server` entry point, used by every OpenCode version that looks for one.
 *
 * - V2 reads `id` and `setup` and rejects a default export that is a function.
 * - V1 releases that resolve `./server` read `server`.
 * - Older V1 releases import `main` (index.ts), whose exports must all be functions,
 *   so the two shapes cannot share a module.
 */

type HookInput = Parameters<typeof opencodeNotifyPlugin>[0];
type HookEvent = Parameters<
  NonNullable<Awaited<ReturnType<typeof opencodeNotifyPlugin>>["event"]>
>[0]["event"];

/** The parts of a V2 event this plugin reads. */
export interface V2Event {
  type: string;
  data: Record<string, any>;
}

/** The parts of the V2 plugin context this plugin uses. */
export interface V2Context {
  event: { subscribe(): AsyncIterable<V2Event> };
  permission: { reply(input: Record<string, unknown>): Promise<unknown> };
}

/** Translate a V2 event into the V1 event the hooks already handle. */
function toV1Event({ type, data }: V2Event): { type: string; properties: unknown } | undefined {
  switch (type) {
    case "permission.asked":
      return {
        type,
        properties: {
          id: data.id,
          sessionID: data.sessionID,
          permission: data.action,
          patterns: data.resources,
        },
      };
    // V2 asks questions, including the question tool's, through forms.
    case "form.created": {
      const { id, sessionID, title, fields } = data.form;
      return {
        type: "question.asked",
        properties: { id, sessionID, questions: [{ question: fields?.[0]?.description ?? title }] },
      };
    }
    case "session.execution.started":
      return { type, properties: data };
    case "session.execution.succeeded":
      return { type: "session.idle", properties: { sessionID: data.sessionID } };
    case "session.execution.failed":
      return {
        type: "session.error",
        properties: { sessionID: data.sessionID, error: { data: { message: data.error?.message } } },
      };
  }
}

async function setup(context: V2Context): Promise<void> {
  const client = {
    postSessionIdPermissionsPermissionId: ({ path, body }: any) =>
      context.permission.reply({
        sessionID: path.id,
        requestID: path.permissionID,
        // Early V2 releases call this field `reply`, later ones `decision`. Both ignore the other.
        reply: body.response,
        decision: body.response,
      }),
  };
  const hooks = await opencodeNotifyPlugin({ client } as unknown as HookInput);

  // The host ends this stream when it unloads the plugin. Handlers wait for the user to
  // answer a popup, so they must not hold up the events behind them.
  void (async () => {
    for await (const event of context.event.subscribe()) {
      const translated = toV1Event(event);
      if (translated) void hooks.event?.({ event: translated as HookEvent }).catch(() => {});
    }
  })().catch(() => {});
}

export default { id: "opencode-notify", server: opencodeNotifyPlugin, setup };
