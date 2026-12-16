// Hosted tools under the local Red Sift SDK. The SDK serves the view from a
// loopback origin, nested in its own host frame, so the native WebMCP path
// never applies; the view announces its tools to the client instead and runs
// the calls the client relays. See README, "Hosted WebMCP tools".
import assert from 'assert';

const SDK = 'http://localhost:7438';

const sent = [];
const fakeParent = {
  postMessage: (msg, targetOrigin) => {
    // Like postMessage, refuse what cannot be cloned.
    sent.push({ msg: structuredClone(msg), targetOrigin });
  },
};
const windowListeners = [];
const fakeWindow = {
  JS_SHA256_NO_NODE_JS: true,
  addEventListener: (type, fn) => windowListeners.push({ type, fn }),
  removeEventListener: (type, fn) => {
    const at = windowListeners.findIndex((l) => l.type === type && l.fn === fn);
    if (at !== -1) windowListeners.splice(at, 1);
  },
  isSecureContext: true,
  // The SDK nests the view: its parent is the host frame, not the top.
  location: { origin: SDK, ancestorOrigins: [SDK, SDK] },
  document: {
    referrer: `${SDK}/ui/iframe_view.html`,
    modelContext: {
      registerTool() {
        throw new Error('the native path must not be used under the SDK');
      },
    },
  },
  parent: fakeParent,
  top: {},
};
globalThis.window = fakeWindow;
globalThis.document = fakeWindow.document;
globalThis.parent = fakeParent;

const { createSiftView } = await import('../dist/sift-sdk-web.mjs');

const flush = () => new Promise((resolve) => setImmediate(resolve));
const deliver = (data, { source = fakeParent, origin = SDK } = {}) => {
  for (const { type, fn } of [...windowListeners])
    if (type === 'message') fn({ data, source, origin });
};
const ofMethod = (method) => sent.filter(({ msg }) => msg.method === method);
const lastOf = (method) => ofMethod(method).at(-1);

const read = {
  name: 'get_current_report_summary',
  description: 'Read the visible report totals.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  execute: (input) => ({ domain: 'example.com', input }),
};

// --- announcement -----------------------------------------------------------
const view = createSiftView({});
const revoke = view.registerHostedTool(read);
assert.equal(typeof revoke, 'function', 'a handle is returned');
const announcement = lastOf('hostedTools.register');
assert.equal(announcement.targetOrigin, SDK, 'pinned to the SDK origin');
const { instance, id, tool } = announcement.msg.params;
assert.match(instance, /^[A-Za-z0-9_.:-]{1,128}$/);
assert.match(id, /^[A-Za-z0-9_.:-]{1,128}$/);
const definition = { ...read };
delete definition.execute;
assert.deepStrictEqual(tool, definition, 'everything but execute is sent');
const extraView = createSiftView({});
extraView.registerHostedTool({
  ...read,
  name: 'extra',
  outputSchema: { type: 'object' },
  render: () => {},
});
assert.deepStrictEqual(
  lastOf('hostedTools.register').msg.params.tool,
  { ...definition, name: 'extra', outputSchema: { type: 'object' } },
  'fields WebMCP does not define stay in the view, even uncloneable ones'
);
extraView.destroy();

// --- calls ------------------------------------------------------------------
deliver({
  method: 'hostedTools.execute',
  params: { instance, id, call: '1', input: { a: 1 } },
});
await flush();
assert.deepStrictEqual(lastOf('hostedTools.result').msg.params, {
  instance,
  call: '1',
  ok: true,
  value: { domain: 'example.com', input: { a: 1 } },
});
deliver({ method: 'hostedTools.execute', params: { instance, id, call: '2' } });
await flush();
assert.deepStrictEqual(
  lastOf('hostedTools.result').msg.params.value.input,
  {},
  'an absent input arrives as {}'
);

const failing = createSiftView({});
failing.registerHostedTool({
  ...read,
  name: 'fails',
  execute: () => {
    throw new Error('Report unavailable.');
  },
});
const failingTool = lastOf('hostedTools.register').msg.params;
deliver({
  method: 'hostedTools.execute',
  params: { instance: failingTool.instance, id: failingTool.id, call: '1' },
});
await flush();
assert.deepStrictEqual(lastOf('hostedTools.result').msg.params, {
  instance: failingTool.instance,
  call: '1',
  ok: false,
  error: 'Report unavailable.',
});

failing.registerHostedTool({
  ...read,
  name: 'uncloneable',
  execute: () => ({ fn() {} }),
});
const uncloneable = lastOf('hostedTools.register').msg.params;
deliver({
  method: 'hostedTools.execute',
  params: { instance: uncloneable.instance, id: uncloneable.id, call: '2' },
});
await flush();
assert.deepStrictEqual(lastOf('hostedTools.result').msg.params, {
  instance: uncloneable.instance,
  call: '2',
  ok: false,
  error: 'The tool returned a value that cannot be sent.',
});
assert.equal(
  failing.registerHostedTool({ ...read, name: 'bad', title: () => {} }),
  undefined,
  'a definition that cannot be cloned is not registered'
);
failing.destroy();

// --- cancellation and revocation -------------------------------------------
let running;
let finish;
const slowView = createSiftView({});
const revokeSlow = slowView.registerHostedTool({
  ...read,
  name: 'slow',
  execute: (input, { signal }) => {
    running = signal;
    return new Promise((resolve) => (finish = resolve));
  },
});
const slow = lastOf('hostedTools.register').msg.params;
const results = () => ofMethod('hostedTools.result').length;
let before = results();
deliver({
  method: 'hostedTools.execute',
  params: { instance: slow.instance, id: slow.id, call: '1' },
});
await flush();
deliver({
  method: 'hostedTools.abort',
  params: { instance: slow.instance, call: '1' },
});
assert.ok(running.aborted, 'abort reaches the handler');
finish('late');
await flush();
assert.equal(results(), before, 'an aborted call posts no result');

deliver({
  method: 'hostedTools.execute',
  params: { instance: slow.instance, id: slow.id, call: '2' },
});
await flush();
revokeSlow();
assert.ok(running.aborted, 'revoking aborts calls in flight');
assert.deepStrictEqual(lastOf('hostedTools.revoke').msg.params, {
  instance: slow.instance,
  id: slow.id,
});
const revokes = ofMethod('hostedTools.revoke').length;
revokeSlow();
assert.equal(
  ofMethod('hostedTools.revoke').length,
  revokes,
  'revoke is idempotent'
);
finish('late');
before = results();
deliver({
  method: 'hostedTools.execute',
  params: { instance: slow.instance, id: slow.id, call: '3' },
});
await flush();
assert.equal(results(), before, 'a revoked tool runs nothing');
slowView.destroy();

// --- what the view refuses --------------------------------------------------
before = results();
const forged = {
  method: 'hostedTools.execute',
  params: { instance, id, call: '9' },
};
deliver(forged, { source: {} });
deliver(forged, { origin: 'http://localhost:9999' });
deliver({ ...forged, params: { ...forged.params, instance: 'other' } });
deliver({ ...forged, params: { ...forged.params, call: 'bad call' } });
await flush();
assert.equal(results(), before, 'only the client, for this view, can call');

// --- teardown ---------------------------------------------------------------
view.destroy();
assert.deepStrictEqual(lastOf('hostedTools.revoke').msg.params, {
  instance,
  id,
});
assert.equal(view.registerHostedTool(read), undefined);

// --- clients that never get the channel --------------------------------------
const quiet = (label, options, setup = () => {}) => {
  const restore = { ...fakeWindow.location };
  setup();
  const count = sent.length;
  const other = createSiftView({}, options);
  assert.equal(other.registerHostedTool(read), undefined, label);
  assert.equal(sent.length, count, `${label}: nothing is posted`);
  other.destroy();
  Object.assign(fakeWindow.location, restore);
};
quiet('a production shell that cannot use the native path', {
  clientOrigin: 'https://app.redsift.io',
});
quiet('a non-loopback development host', {
  clientOrigin: 'http://dev.example:7438',
});
quiet('the unpinned wildcard', { clientOrigin: '*' });
quiet('several allowed clients', {
  clientOrigin: [SDK, 'http://127.0.0.1:7438'],
});
quiet(
  'a production view framed by a loopback page',
  { clientOrigin: SDK },
  () => {
    fakeWindow.location.origin = 'https://sift.redsift.cloud';
  }
);
quiet('a view that is not embedded', undefined, () => {
  fakeWindow.parent = fakeWindow;
  globalThis.parent = fakeWindow;
});
fakeWindow.parent = fakeParent;
globalThis.parent = fakeParent;

for (const origin of ['http://127.0.0.1:3000', 'http://[::1]:3000']) {
  const other = createSiftView({}, { clientOrigin: origin });
  assert.ok(other.registerHostedTool(read), `${origin} is a loopback client`);
  assert.equal(lastOf('hostedTools.register').targetOrigin, origin);
  other.destroy();
}

// --- the hook routes the same messages --------------------------------------
const React = (await import('react')).default;
const TestRenderer = (await import('react-test-renderer')).default;
const { useSiftView } = await import('../dist/react.mjs');
let hookView;
function Probe() {
  [, hookView] = useSiftView({});
  return null;
}
let tree;
TestRenderer.act(() => {
  tree = TestRenderer.create(React.createElement(Probe));
});
hookView.registerHostedTool(read);
const hooked = lastOf('hostedTools.register').msg.params;
deliver({
  method: 'hostedTools.execute',
  params: { instance: hooked.instance, id: hooked.id, call: '1' },
});
await flush();
assert.equal(lastOf('hostedTools.result').msg.params.ok, true);
TestRenderer.act(() => tree.unmount());
assert.deepStrictEqual(lastOf('hostedTools.revoke').msg.params, {
  instance: hooked.instance,
  id: hooked.id,
});

console.log('sdk-hosted-tools: ok');
