import { callable } from "@decky/api";
import * as log from "./log";

/** True when the backend accepted this owner's start/stop; false only for a stale non-owner stop. */
const setStoreInputWorkaround = callable<[owner: string, enabled: boolean], boolean>(
  "set_store_input_workaround",
);

const newOwnerToken = (): string =>
  `store-input-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Arms the Store page input multiplexer for this plugin instance's lifetime.
 *
 * The backend installs the in-page hook on every new Store document; the owner
 * token lets a dismount from a previous instance stop only its own hook, never
 * the hook of an instance that started later.
 */
export const installStoreInputWorkaround = (): (() => void) => {
  const owner = newOwnerToken();
  let stopped = false;
  // Deferring also turns a synchronous callable failure into a logged rejection.
  const start = Promise.resolve()
    .then(() => setStoreInputWorkaround(owner, true))
    .catch((error) => log.warn("bridge", "store input workaround start failed", error));

  return () => {
    if (stopped) return;
    stopped = true;
    // The stop follows the start so it can never overtake it and leave the hook armed.
    void start
      .then(() => setStoreInputWorkaround(owner, false))
      .catch((error) => log.warn("bridge", "store input workaround stop failed", error));
  };
};
