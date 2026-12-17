// Hosts delegate the tools permission to their active iframe. A different
// embedder cannot opt itself into a product's tools.
const shellOrigins = new Set([
  'https://app.alpha.redsift.tech',
  'https://app.redsift.io',
  'https://app.redsift.cloud',
  'https://app.eu.redsift.cloud',
  'https://app.us.redsift.cloud',
]);

// The local Red Sift SDK serves a view from a loopback origin and nests it
// inside its own host frame, so the native path above never applies there.
// For such a client the view announces its tools over the client channel
// instead, and the SDK registers them on its own document. Both the view and
// its client must be loopback origins, so a production view never announces
// its tools to whatever local page frames it, and a production client never
// sees these messages.
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

export const HOSTED_TOOL_MESSAGE = /^hostedTools\./;
const REGISTER = 'hostedTools.register';
const REVOKE = 'hostedTools.revoke';
const RESULT = 'hostedTools.result';
const EXECUTE = 'hostedTools.execute';
const ABORT = 'hostedTools.abort';

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function nativeShell(frame, messagePolicy) {
  const shell = frame.location?.ancestorOrigins?.[0];
  if (
    !frame.isSecureContext ||
    frame === frame.parent ||
    frame.parent !== frame.top ||
    frame.location.origin === shell ||
    !shellOrigins.has(shell) ||
    (messagePolicy.trustedOrigins &&
      !messagePolicy.trustedOrigins.includes(shell))
  )
    return null;
  return shell;
}

// The origin, normalised, when it is an http(s) loopback origin.
function loopbackOrigin(origin) {
  try {
    const url = new URL(origin);
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      loopbackHosts.has(url.hostname)
    )
      return url.origin;
  } catch {
    // An unparseable origin is not a loopback origin.
  }
  return null;
}

// The client origin, when it is exactly one pinned loopback origin and the
// view itself is served from a loopback origin.
function loopbackClient(frame, messagePolicy) {
  const origins = messagePolicy.trustedOrigins;
  if (
    !origins ||
    origins.length !== 1 ||
    messagePolicy.targetOrigin !== origins[0] ||
    frame === frame.parent ||
    !loopbackOrigin(frame.location?.origin)
  )
    return null;
  return loopbackOrigin(origins[0]);
}

// The fields of a hosted tool definition the client registers; anything else
// stays in the view, so it cannot stop the definition from being sent.
const DEFINITION_FIELDS = [
  'name',
  'title',
  'description',
  'inputSchema',
  'outputSchema',
  'annotations',
];
function clientDefinition(definition) {
  const sent = {};
  for (const field of DEFINITION_FIELDS)
    if (definition[field] !== undefined) sent[field] = definition[field];
  return sent;
}

// The browser's native tool registry, taking flat definitions, or null.
//
// Two shapes exist while WebMCP is a draft. The specification registers
// through `window.toolManager.registerTool`, with the description and schemas
// nested under `naturalLanguageProperties` and an output schema required.
// Chrome's implementation registers through `document.modelContext` with a
// flat definition. Prefer the specification's entry point when the browser
// has it.
function nativeRegistry(frame) {
  try {
    const manager = frame.toolManager;
    if (typeof manager?.registerTool === 'function')
      return {
        registerTool: (tool, options) =>
          manager.registerTool(toolManagerTool(tool), options),
      };
  } catch {
    // Fall through to Chrome's entry point.
  }
  try {
    const context = frame.document.modelContext;
    if (typeof context?.registerTool === 'function') return context;
  } catch {
    // A policy-restricted document can deny access to the API.
  }
  return null;
}

// The specification's tool shape. An absent output schema becomes `{}`,
// which accepts any result.
function toolManagerTool({
  name,
  title,
  description,
  inputSchema,
  outputSchema,
  annotations,
  execute,
}) {
  const naturalLanguageProperties = {
    description,
    inputSchema,
    outputSchema: outputSchema ?? {},
  };
  if (title !== undefined) naturalLanguageProperties.title = title;
  if (annotations !== undefined)
    naturalLanguageProperties.annotations = annotations;
  return { name, naturalLanguageProperties, execute };
}

function randomId() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function createHostedTools(frame, messagePolicy) {
  const registrations = new Set();
  // Loopback channel: one instance id per view, the tools announced under it
  // and the calls in flight.
  const instance = randomId();
  const announced = new Map();
  const calls = new Map();
  let ids = 0;

  function registerNative(shell, execute, definition) {
    let controller;
    const revoke = () => {
      registrations.delete(revoke);
      controller?.abort();
    };
    try {
      const context = nativeRegistry(frame);
      if (!context) return;
      controller = new AbortController();
      registrations.add(revoke);
      const tool = {
        ...definition,
        async execute(input, { signal: invocation }) {
          const signal = AbortSignal.any([controller.signal, invocation]);
          signal.throwIfAborted();
          const result = await execute(input, { signal });
          signal.throwIfAborted();
          return result;
        },
      };
      Promise.resolve(
        context.registerTool(tool, {
          exposedTo: [shell],
          signal: controller.signal,
        })
      ).catch(revoke);
    } catch {
      revoke();
      return;
    }
    return revoke;
  }

  function registerWithClient(client, execute, definition) {
    const post = (method, params) =>
      frame.parent.postMessage({ method, params }, client);
    const id = String(++ids);
    const controller = new AbortController();
    const revoke = () => {
      if (!registrations.delete(revoke)) return;
      announced.delete(id);
      controller.abort();
      try {
        post(REVOKE, { instance, id });
      } catch {
        // The client is gone; there is nothing left to withdraw from.
      }
    };
    try {
      post(REGISTER, { instance, id, tool: clientDefinition(definition) });
    } catch {
      // The definition could not be cloned for the client.
      return;
    }
    announced.set(id, { execute, controller, post });
    registrations.add(revoke);
    return revoke;
  }

  function registerHostedTool({ execute, ...definition }) {
    const shell = nativeShell(frame, messagePolicy);
    if (shell) return registerNative(shell, execute, definition);
    const client = loopbackClient(frame, messagePolicy);
    if (client) return registerWithClient(client, execute, definition);
  }

  async function run({ id, call, input }) {
    const entry = announced.get(id);
    if (!entry || calls.has(call)) return;
    const invocation = new AbortController();
    calls.set(call, invocation);
    const signal = AbortSignal.any([
      entry.controller.signal,
      invocation.signal,
    ]);
    const reply = (result) => {
      // The client has already failed an aborted call.
      if (signal.aborted) return;
      try {
        entry.post(RESULT, { instance, call, ...result });
      } catch {
        try {
          entry.post(RESULT, {
            instance,
            call,
            ok: false,
            error: 'The tool returned a value that cannot be sent.',
          });
        } catch {
          // The client is gone.
        }
      }
    };
    try {
      signal.throwIfAborted();
      const value = await entry.execute(input ?? {}, { signal });
      reply({ ok: true, value });
    } catch (error) {
      reply({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      calls.delete(call);
    }
  }

  // An inbound `hostedTools.*` message. The dispatcher has already checked
  // that it came from the client window at a trusted origin.
  function receive(method, params) {
    if (
      !params ||
      typeof params !== 'object' ||
      params.instance !== instance ||
      typeof params.call !== 'string' ||
      !ID.test(params.call) ||
      !loopbackClient(frame, messagePolicy)
    )
      return;
    if (method === EXECUTE) run(params);
    else if (method === ABORT) calls.get(params.call)?.abort();
  }

  function revokeAll() {
    for (const revoke of registrations) revoke();
  }
  return { registerHostedTool, revokeAll, receive };
}
