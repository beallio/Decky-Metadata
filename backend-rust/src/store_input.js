/*
 * Decky Metadata: Steam Store BrowserView message multiplexer.
 *
 * The Store registers its gamepad/checkout/pinned-view bridge through
 * SteamClient.BrowserView.RegisterForMessageFromParent(). That native API keeps
 * only the latest registration, so other Store UI (the saved-hardware dialog and
 * friends) silently evicts the controller-input listener and the Store stops
 * responding to the Deck's controls. This payload owns the single native
 * registration and fans every message out to all listeners instead.
 *
 * The backend injects this script into new Store page targets before they are
 * resumed; it may run more than once per document. It only acts on the
 * top-level HTTPS store.steampowered.com document with that native API present,
 * and installs at most once per document. Ownership is page-lifetime: the
 * backend never dismantles a running dispatcher, so a plugin reload cannot
 * disturb the Store document. It lasts until the page navigates or reloads.
 */
(() => {
  "use strict";

  const NAMESPACE = "__deckyMetadataStoreInput";
  const VERSION = 1;
  const STORE_HOST = "store.steampowered.com";

  const scope = typeof window === "object" && window !== null ? window : null;
  if (!scope) return;

  let location = null;
  try {
    location = scope.location;
  } catch (error) {
    return;
  }
  if (
    !location ||
    location.protocol !== "https:" ||
    location.hostname !== STORE_HOST ||
    location.port !== ""
  ) {
    return;
  }
  if (scope.top !== scope) return;

  const browserView = scope.SteamClient && scope.SteamClient.BrowserView;
  if (!browserView || typeof browserView.RegisterForMessageFromParent !== "function") return;

  const existing = scope[NAMESPACE];
  if (existing && typeof existing === "object") return;

  const originalRegister = browserView.RegisterForMessageFromParent;
  let subscribers = [];
  let nativeMaster = false;
  let dispatchDepth = 0;
  let needsCompaction = false;

  const compact = () => {
    if (!needsCompaction) return;
    needsCompaction = false;
    const active = [];
    for (let index = 0; index < subscribers.length; index += 1) {
      if (subscribers[index].active) active.push(subscribers[index]);
    }
    subscribers = active;
  };

  const removeSubscriber = (entry) => {
    // Splices would shift indexes under an in-flight dispatch; compact later instead.
    if (dispatchDepth > 0) {
      needsCompaction = true;
      return;
    }
    const index = subscribers.indexOf(entry);
    if (index >= 0) subscribers.splice(index, 1);
  };

  const release = (entry) => {
    if (entry.released) return;
    entry.released = true;
    entry.active = false;
    removeSubscriber(entry);
  };

  const subscribe = (callback) => {
    const entry = { callback: callback, active: true, released: false };
    entry.unsubscribe = function () {
      release(entry);
    };
    subscribers.push(entry);
    return { unregister: entry.unsubscribe };
  };

  const deliver = (thisArg, args) => {
    if (dispatchDepth === 0) compact();
    // Listeners added while this event is delivered only see the next event.
    const pending = subscribers.length;
    let failed = false;
    let failure;
    dispatchDepth += 1;
    try {
      for (let index = 0; index < pending; index += 1) {
        const entry = subscribers[index];
        if (!entry || !entry.active) continue;
        try {
          entry.callback.apply(thisArg, args);
        } catch (error) {
          // Keep delivering; the native caller still observes the first failure.
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    } finally {
      dispatchDepth -= 1;
    }
    if (failed) throw failure;
  };

  const masterCallback = function () {
    deliver(this, arguments);
  };

  const wrapper = function (callback) {
    if (typeof callback !== "function") {
      // Never forward an invalid registration: it would evict the single master slot.
      return { unregister: function () {} };
    }
    return subscribe(callback);
  };

  const snapshot = () => {
    let active = 0;
    for (let index = 0; index < subscribers.length; index += 1) {
      if (subscribers[index].active) active += 1;
    }
    return {
      version: VERSION,
      nativeMaster: nativeMaster,
      subscribers: active,
    };
  };

  const namespace = { version: VERSION, snapshot: snapshot };

  let masterHandle = null;
  try {
    masterHandle = originalRegister.call(browserView, masterCallback);
    nativeMaster = true;
    browserView.RegisterForMessageFromParent = wrapper;
    scope[NAMESPACE] = namespace;
  } catch (error) {
    if (browserView.RegisterForMessageFromParent === wrapper) {
      browserView.RegisterForMessageFromParent = originalRegister;
    }
    if (masterHandle && typeof masterHandle.unregister === "function") {
      try {
        masterHandle.unregister();
      } catch (ignored) {
        // Best-effort rollback; the document is otherwise left as found.
      }
    }
    nativeMaster = false;
  }
})();
