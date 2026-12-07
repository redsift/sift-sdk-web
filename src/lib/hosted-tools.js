// Hosts delegate the tools permission to their active iframe. A different
// embedder cannot opt itself into a product's tools.
const shellOrigins = new Set([
  'https://app.alpha.redsift.tech',
  'https://app.redsift.io',
  'https://app.redsift.cloud',
  'https://app.eu.redsift.cloud',
  'https://app.us.redsift.cloud',
]);

export function createHostedTools(frame, messagePolicy) {
  const registrations = new Set();

  function registerHostedTool({ execute, ...definition }) {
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

  function revokeAll() {
    for (const revoke of registrations) revoke();
  }
  return { registerHostedTool, revokeAll };
}
