// The shell controls rollout by delegating the browser's tools permission to
// its active Sift iframe. A different embedder cannot opt itself into a read.
const shellOrigins = new Set([
  'https://app.alpha.redsift.tech',
  'https://app.redsift.io',
  'https://app.redsift.cloud',
  'https://app.eu.redsift.cloud',
  'https://app.us.redsift.cloud',
]);

export function createHostedReads(frame, messagePolicy) {
  const registrations = new Set();

  function registerHostedRead({ name, description, read }) {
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
      return;

    let controller;
    const revoke = () => {
      registrations.delete(revoke);
      controller?.abort();
    };
    try {
      const context = frame.document.modelContext;
      if (typeof context?.registerTool !== 'function') return;
      controller = new AbortController();
      registrations.add(revoke);
      const tool = {
        name,
        description,
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute(input, { signal }) {
          if (controller.signal.aborted || signal.aborted)
            throw new Error('Read unavailable');
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            Object.keys(input).length
          ) {
            throw new Error('This read takes no arguments');
          }
          return read();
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

  function revokeAll() {
    for (const revoke of registrations) revoke();
  }
  return { registerHostedRead, revokeAll };
}
