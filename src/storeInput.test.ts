import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deckyApi = vi.hoisted(() => {
  const rpc = vi.fn();
  return {
    rpc,
    callable: vi.fn((name: string) => (...args: unknown[]) => rpc(name, ...args)),
  };
});
vi.mock("@decky/api", () => ({ callable: deckyApi.callable }));
const logMock = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("./log", () => logMock);

import { installStoreInputWorkaround } from "./storeInput";

const PAYLOAD = readFileSync(
  new URL("../backend-rust/src/store_input.js", import.meta.url),
  "utf8",
);
const GUARD = readFileSync(
  new URL("../backend-rust/src/store_input_guard.js", import.meta.url),
  "utf8",
);
const NAMESPACE = "__deckyMetadataStoreInput";
const STORE_URL = "https://store.steampowered.com/app/570/";
const STORE_INPUT_RPC = "set_store_input_workaround";

type NativeCallback = (...args: unknown[]) => unknown;

type NativeRegistration = {
  callback: NativeCallback;
  active: boolean;
  unregisterCalls: number;
};

type NativeBrowserView = {
  registrations: NativeRegistration[];
  RegisterForMessageFromParent(callback: NativeCallback): { unregister: () => void };
  deliver(thisArg: unknown, ...args: unknown[]): unknown;
};

/** Native last-wins mock: only the most recent registration receives messages. */
const createNativeBrowserView = (): NativeBrowserView => {
  const registrations: NativeRegistration[] = [];
  let current: NativeRegistration | undefined;
  const view: NativeBrowserView = {
    registrations,
    RegisterForMessageFromParent(callback: NativeCallback) {
      const registration: NativeRegistration = {
        callback,
        active: true,
        unregisterCalls: 0,
      };
      registrations.push(registration);
      current = registration;
      return {
        unregister() {
          registration.unregisterCalls += 1;
          if (registration.active) registration.active = false;
          if (current === registration) current = undefined;
        },
      };
    },
    deliver(thisArg: unknown, ...args: unknown[]) {
      return current ? current.callback.apply(thisArg, args) : undefined;
    },
  };
  return view;
};

type PayloadNamespace = {
  version: number;
  snapshot(): {
    version: number;
    nativeMaster: boolean;
    subscribers: number;
  };
};

type PayloadWindow = {
  location: URL;
  top: unknown;
  SteamClient?: unknown;
  [key: string]: unknown;
};

type InstallOptions = {
  url?: string;
  top?: "self" | "parent";
  browserView?: NativeBrowserView;
  steamClient?: unknown;
};

const installPayload = (options: InstallOptions = {}) => {
  const browserView = options.browserView ?? createNativeBrowserView();
  const window: PayloadWindow = {
    location: new URL(options.url ?? STORE_URL),
    top: undefined,
    SteamClient:
      options.steamClient !== undefined ? options.steamClient : { BrowserView: browserView },
  };
  window.top = options.top === "parent" ? {} : window;
  const context = createContext({ window });
  runInContext(PAYLOAD, context);
  return { window, context, browserView };
};

const namespaceOf = (window: PayloadWindow): PayloadNamespace => {
  const namespace = window[NAMESPACE];
  if (!namespace || typeof namespace !== "object") {
    throw new Error("store input namespace missing");
  }
  // The payload owns this namespace; the test only touches its public methods.
  return namespace as PayloadNamespace;
};

describe("store input payload", () => {
  it("takes over one native registration and fans messages out in registration order", () => {
    const { window, browserView } = installPayload();
    const namespace = namespaceOf(window);
    expect(namespace.version).toBe(1);
    expect(namespace.snapshot()).toEqual({
      version: 1,
      nativeMaster: true,
      subscribers: 0,
    });

    const seen: Array<{ name: string; self: unknown; args: unknown[] }> = [];
    const listener = (name: string) =>
      function (this: unknown, ...args: unknown[]) {
        seen.push({ name, self: this, args });
      };
    const first = listener("first");
    const second = listener("second");
    const firstHandle = browserView.RegisterForMessageFromParent(first);
    const secondHandle = browserView.RegisterForMessageFromParent(second);

    expect(firstHandle).not.toBe(secondHandle);
    expect(typeof firstHandle.unregister).toBe("function");
    // The only native registration is our dispatcher; the listeners stay in-page.
    expect(browserView.registrations).toHaveLength(1);
    expect(browserView.registrations[0].callback).not.toBe(first);

    const receiver = { source: "native" };
    browserView.deliver(receiver, "GamepadInput", '{"button":1}', 3);

    expect(seen).toEqual([
      { name: "first", self: receiver, args: ["GamepadInput", '{"button":1}', 3] },
      { name: "second", self: receiver, args: ["GamepadInput", '{"button":1}', 3] },
    ]);
    expect(namespace.snapshot().subscribers).toBe(2);
  });

  it("keeps duplicate registrations of one callback independent", () => {
    const { browserView } = installPayload();
    const listener = vi.fn();
    const first = browserView.RegisterForMessageFromParent(listener);
    browserView.RegisterForMessageFromParent(listener);

    browserView.deliver({}, "event");
    expect(listener).toHaveBeenCalledTimes(2);

    first.unregister();
    browserView.deliver({}, "event");
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("detaches exactly once even when the unregister is called detached and repeatedly", () => {
    const { window, browserView } = installPayload();
    const listener = vi.fn();
    const { unregister } = browserView.RegisterForMessageFromParent(listener);
    const detached = unregister;

    detached();
    detached();
    browserView.deliver({}, "event");

    expect(listener).not.toHaveBeenCalled();
    expect(namespaceOf(window).snapshot().subscribers).toBe(0);
    // Still only the dispatcher registration on the native side.
    expect(browserView.registrations).toHaveLength(1);
  });

  it("applies unsubscribes and registrations made during delivery to the next event", () => {
    const { window, browserView } = installPayload();
    const order: string[] = [];
    let releaseC: () => void = () => undefined;
    let added = false;
    const addedLater = function () {
      order.push("added");
    };
    const a = function () {
      order.push("a");
      releaseC();
      if (!added) {
        added = true;
        browserView.RegisterForMessageFromParent(addedLater);
      }
    };
    const b = function () {
      order.push("b");
    };
    const c = function () {
      order.push("c");
    };
    browserView.RegisterForMessageFromParent(a);
    browserView.RegisterForMessageFromParent(b);
    releaseC = browserView.RegisterForMessageFromParent(c).unregister;

    browserView.deliver({}, "event");
    expect(order).toEqual(["a", "b"]);

    browserView.deliver({}, "event");
    expect(order).toEqual(["a", "b", "a", "b", "added"]);
    expect(namespaceOf(window).snapshot().subscribers).toBe(3);
  });

  it.each<[string, unknown]>([
    ["undefined", undefined],
    ["null", null],
    ["false", false],
    ["zero", 0],
    ["empty string", ""],
    ["NaN", NaN],
  ])("runs every listener and rethrows the first failure value: %s", (_label, thrown) => {
    const { browserView } = installPayload();
    const order: string[] = [];
    browserView.RegisterForMessageFromParent(() => {
      order.push("first");
      throw thrown;
    });
    browserView.RegisterForMessageFromParent(() => {
      order.push("second");
      throw new Error("later failure");
    });
    browserView.RegisterForMessageFromParent(() => {
      order.push("third");
    });

    let caught: unknown = Symbol("no throw");
    try {
      browserView.deliver({}, "event");
    } catch (error) {
      caught = error;
    }

    expect(order).toEqual(["first", "second", "third"]);
    expect(Object.is(caught, thrown)).toBe(true);
  });

  it.each<[string, InstallOptions]>([
    ["plain HTTP", { url: "http://store.steampowered.com/app/570/" }],
    ["a lookalike host", { url: "https://store.steampowered.com.example.test/app/570/" }],
    ["the community host", { url: "https://steamcommunity.com/app/570/" }],
    ["a non-default port", { url: "https://store.steampowered.com:8443/app/570/" }],
    ["a subframe", { top: "parent" }],
  ])("leaves the page untouched on %s", (_label, options) => {
    const { window, browserView } = installPayload(options);
    expect(window[NAMESPACE]).toBeUndefined();

    const listener = vi.fn();
    browserView.RegisterForMessageFromParent(listener);
    expect(browserView.registrations).toEqual([
      expect.objectContaining({ callback: listener, active: true }),
    ]);
  });

  it.each<[string, unknown]>([
    ["SteamClient missing", {}],
    ["BrowserView missing", { BrowserView: null }],
    ["registration missing", { BrowserView: { PostMessageToParent: () => undefined } }],
  ])("does not install where the native API is absent (%s)", (_label, steamClient) => {
    const { window } = installPayload({ steamClient });
    expect(window[NAMESPACE]).toBeUndefined();
  });

  it("does not stack a second dispatcher when injected twice", () => {
    const { window, context, browserView } = installPayload();
    const namespace = namespaceOf(window);
    const wrapper = browserView.RegisterForMessageFromParent;
    const listener = vi.fn();
    browserView.RegisterForMessageFromParent(listener);

    runInContext(PAYLOAD, context);

    expect(window[NAMESPACE]).toBe(namespace);
    expect(browserView.RegisterForMessageFromParent).toBe(wrapper);
    expect(browserView.registrations).toHaveLength(1);
    browserView.deliver({}, "event");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ignores a non-callable registration without evicting the master", () => {
    const { browserView } = installPayload();
    const listener = vi.fn();
    browserView.RegisterForMessageFromParent(listener);
    const handle = browserView.RegisterForMessageFromParent(
      undefined as unknown as NativeCallback,
    );

    expect(browserView.registrations).toHaveLength(1);
    expect(() => handle.unregister()).not.toThrow();
    browserView.deliver({}, "event");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

type GuardField = {
  type?: string;
  value?: string;
  defaultValue?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  options?: Array<{ selected: boolean; defaultSelected: boolean }>;
};

type GuardEditable = { textContent?: string };

type GuardResult = { applied: boolean; dirty: boolean; store: boolean; reload: boolean };

type GuardRun = { result: GuardResult; reloads: number };

type GuardOptions = {
  url?: string;
  top?: "self" | "parent";
  namespace?: unknown;
  active?: GuardField | GuardEditable | null;
  fields?: GuardField[];
  editable?: GuardEditable[];
};

const expectNoReload = (run: GuardRun) => {
  expect(run.result.reload).toBe(false);
  expect(run.reloads).toBe(0);
};

const runGuard = (options: GuardOptions = {}): GuardRun => {
  const url = options.url ?? STORE_URL;
  const parsed = new URL(url);
  let reloads = 0;
  const location = {
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
    reload: () => {
      reloads += 1;
    },
  };
  const window: PayloadWindow = { location: parsed, top: undefined };
  window.top = options.top === "parent" ? {} : window;
  if (options.namespace !== undefined) window[NAMESPACE] = options.namespace;
  const document = {
    activeElement: options.active ?? null,
    querySelectorAll: (selector: string) =>
      selector.includes("contenteditable") ? (options.editable ?? []) : (options.fields ?? []),
  };
  const context = createContext({ window, document, location });
  const result = runInContext(GUARD, context) as GuardResult;
  return { result, reloads };
};

describe("store input guard", () => {
  it("lets the real guard trust the real Store dispatcher without reloading", () => {
    const browserView = createNativeBrowserView();
    const reload = vi.fn();
    const location = {
      protocol: "https:",
      hostname: "store.steampowered.com",
      port: "",
      reload,
    };
    const window: PayloadWindow = {
      location: location as unknown as URL,
      top: undefined,
      SteamClient: { BrowserView: browserView },
    };
    window.top = window;
    const document = { activeElement: null, querySelectorAll: () => [] };
    const context = createContext({ window, document, location });

    runInContext(PAYLOAD, context);
    const result = runInContext(GUARD, context) as GuardResult;

    expect(result).toEqual({ applied: true, dirty: false, store: true, reload: false });
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once from inside the guard on a clean Store page", () => {
    const focusedButton = { type: "button", value: "Continue" };
    const run = runGuard({
      active: focusedButton,
      fields: [
        { type: "hidden", value: "csrf" },
        { type: "text", value: "", defaultValue: "" },
        { type: "checkbox", checked: false, defaultChecked: false },
        { type: "radio", checked: false, defaultChecked: false },
        { type: "select-one", options: [{ selected: true, defaultSelected: true }] },
        { type: "text", value: "prefilled", defaultValue: "prefilled", readOnly: true },
        { type: "text", value: "prefilled", defaultValue: "prefilled", disabled: true },
        { type: "submit", value: "Search" },
        focusedButton,
      ],
      editable: [{}],
    });

    expect(run.result).toEqual({ applied: false, dirty: false, store: true, reload: true });
    expect(run.reloads).toBe(1);
  });

  it("never reloads off the Store top frame or on an applied dispatcher", () => {
    const community = runGuard({ url: "https://steamcommunity.com/app/570/" });
    expect(community.result).toEqual({
      applied: false,
      dirty: false,
      store: false,
      reload: false,
    });
    expectNoReload(community);

    const subframe = runGuard({ top: "parent" });
    expect(subframe.result).toEqual({
      applied: false,
      dirty: false,
      store: false,
      reload: false,
    });
    expectNoReload(subframe);

    const applied = runGuard({ namespace: { snapshot: () => ({ nativeMaster: true }) } });
    expect(applied.result).toEqual({
      applied: true,
      dirty: false,
      store: true,
      reload: false,
    });
    expectNoReload(applied);

    const broken = runGuard({
      namespace: {
        snapshot: () => {
          throw new Error("missing native state");
        },
      },
    });
    expect(broken.result).toEqual({
      applied: false,
      dirty: true,
      store: false,
      reload: false,
    });
    expectNoReload(broken);
  });

  it("leaves a live dispatcher and its drafts alone across plugin reloads", () => {
    const run = runGuard({
      namespace: { snapshot: () => ({ nativeMaster: true }) },
      fields: [{ type: "text", value: "draft", defaultValue: "draft" }],
      editable: [{ textContent: "unsaved note" }],
    });

    expect(run.result).toEqual({ applied: true, dirty: false, store: true, reload: false });
    expectNoReload(run);
  });

  it("never reloads for a focused editable or a blurred controlled draft", () => {
    const focused = { type: "search", value: "" };
    const focusedRun = runGuard({ active: focused, fields: [focused] });
    expect(focusedRun.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(focusedRun);

    const editor = { textContent: "" };
    const editorRun = runGuard({ active: editor, editable: [editor] });
    expect(editorRun.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(editorRun);

    // A React-controlled draft can keep value === defaultValue after blur.
    const controlledText = runGuard({
      fields: [{ type: "text", value: "draft", defaultValue: "draft" }],
    });
    expect(controlledText.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(controlledText);

    const controlledTextarea = runGuard({
      fields: [{ type: "textarea", value: "draft", defaultValue: "draft" }],
    });
    expect(controlledTextarea.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(controlledTextarea);

    // A user who cleared a prefilled field also counts as changed.
    const cleared = runGuard({
      fields: [{ type: "text", value: "", defaultValue: "previous" }],
    });
    expect(cleared.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(cleared);
  });

  it("ignores hidden, disabled, readonly, and noneditable values and still reloads", () => {
    const run = runGuard({
      fields: [
        { type: "hidden", value: "secret" },
        { type: "text", value: "readonly", defaultValue: "", readOnly: true },
        { type: "checkbox", checked: true, defaultChecked: false, disabled: true },
        {
          type: "select-one",
          disabled: true,
          options: [{ selected: true, defaultSelected: false }],
        },
        { type: "button", value: "Continue" },
      ],
    });

    expect(run.result).toEqual({ applied: false, dirty: false, store: true, reload: true });
    expect(run.reloads).toBe(1);
  });

  it("never reloads when a control or contenteditable changed", () => {
    const checkbox = runGuard({
      fields: [{ type: "checkbox", checked: true, defaultChecked: false }],
    });
    expect(checkbox.result).toEqual({
      applied: false,
      dirty: true,
      store: true,
      reload: false,
    });
    expectNoReload(checkbox);

    const radio = runGuard({ fields: [{ type: "radio", checked: true, defaultChecked: false }] });
    expect(radio.result).toEqual({ applied: false, dirty: true, store: true, reload: false });
    expectNoReload(radio);

    const select = runGuard({
      fields: [{ type: "select-one", options: [{ selected: true, defaultSelected: false }] }],
    });
    expect(select.result).toEqual({ applied: false, dirty: true, store: true, reload: false });
    expectNoReload(select);

    const note = runGuard({ editable: [{ textContent: "unsaved note" }] });
    expect(note.result).toEqual({ applied: false, dirty: true, store: true, reload: false });
    expectNoReload(note);
  });
});

const flushMicrotasks = async () => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

type LifecycleCall = { method: unknown; owner: unknown; enabled: unknown };

const lifecycleCalls = (): LifecycleCall[] =>
  deckyApi.rpc.mock.calls.map(([method, owner, enabled]) => ({ method, owner, enabled }));

describe("installStoreInputWorkaround", () => {
  beforeEach(() => {
    deckyApi.rpc.mockReset();
    deckyApi.rpc.mockResolvedValue(true);
    logMock.warn.mockReset();
  });

  it("arms a fresh owner and disarms only that owner, once", async () => {
    const stopFirst = installStoreInputWorkaround();
    const stopSecond = installStoreInputWorkaround();
    await flushMicrotasks();

    const starts = lifecycleCalls().filter((call) => call.enabled === true);
    expect(starts).toHaveLength(2);
    expect(starts.every((call) => call.method === STORE_INPUT_RPC)).toBe(true);
    const owners = starts.map((call) => call.owner);
    expect(new Set(owners).size).toBe(2);

    stopFirst();
    stopFirst();
    stopSecond();
    await flushMicrotasks();

    expect(lifecycleCalls().filter((call) => call.enabled === false)).toEqual([
      { method: STORE_INPUT_RPC, owner: owners[0], enabled: false },
      { method: STORE_INPUT_RPC, owner: owners[1], enabled: false },
    ]);
    expect(logMock.warn).not.toHaveBeenCalled();
  });

  it("holds the stop while a slow start is still pending", async () => {
    deckyApi.rpc.mockImplementationOnce(async () => {
      await Promise.resolve();
      await Promise.resolve();
      return true;
    });
    const stop = installStoreInputWorkaround();
    stop();
    await Promise.resolve();

    expect(lifecycleCalls()).toHaveLength(1);
    expect(lifecycleCalls()[0].enabled).toBe(true);

    await flushMicrotasks();
    const owner = lifecycleCalls()[0].owner;
    expect(lifecycleCalls()).toEqual([
      { method: STORE_INPUT_RPC, owner, enabled: true },
      { method: STORE_INPUT_RPC, owner, enabled: false },
    ]);
  });

  it("lets a stale instance stop without touching the newer instance", async () => {
    const stopOld = installStoreInputWorkaround();
    await flushMicrotasks();
    const stopNew = installStoreInputWorkaround();
    await flushMicrotasks();
    const [oldStart, newStart] = lifecycleCalls();
    expect(oldStart.owner).not.toBe(newStart.owner);

    // The backend answers a non-owner stop with false; that is not an error and is not retried.
    deckyApi.rpc.mockImplementation(async (_method, _owner, enabled) => enabled === true);
    stopOld();
    await flushMicrotasks();

    expect(lifecycleCalls().filter((call) => call.enabled === false)).toEqual([
      { method: STORE_INPUT_RPC, owner: oldStart.owner, enabled: false },
    ]);
    expect(logMock.warn).not.toHaveBeenCalled();

    stopNew();
    await flushMicrotasks();
    expect(
      lifecycleCalls()
        .filter((call) => call.enabled === false)
        .map((call) => call.owner),
    ).toEqual([oldStart.owner, newStart.owner]);
  });

  it("logs a failed start and still stops that owner", async () => {
    deckyApi.rpc.mockRejectedValueOnce(new Error("backend unavailable"));
    const stop = installStoreInputWorkaround();
    stop();
    await flushMicrotasks();

    expect(logMock.warn).toHaveBeenCalledTimes(1);
    const [start, end] = lifecycleCalls();
    expect(start.enabled).toBe(true);
    expect(end).toEqual({ method: STORE_INPUT_RPC, owner: start.owner, enabled: false });
  });

  it("ignores a false start result instead of treating it as a failure", async () => {
    deckyApi.rpc.mockResolvedValueOnce(false);
    const stop = installStoreInputWorkaround();
    await flushMicrotasks();

    expect(logMock.warn).not.toHaveBeenCalled();
    stop();
    await flushMicrotasks();
    expect(lifecycleCalls().filter((call) => call.enabled === false)).toEqual([
      { method: STORE_INPUT_RPC, owner: lifecycleCalls()[0].owner, enabled: false },
    ]);
  });

  it("logs a failed stop without throwing", async () => {
    const stop = installStoreInputWorkaround();
    await flushMicrotasks();
    deckyApi.rpc.mockRejectedValueOnce(new Error("backend still gone"));
    expect(() => stop()).not.toThrow();
    await flushMicrotasks();

    expect(logMock.warn).toHaveBeenCalledTimes(1);
  });
});
