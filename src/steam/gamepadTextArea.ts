/*
 * Resolve Steam's gamepad-aware <textarea> so the metadata editor's Description
 * field can receive on-screen-keyboard input in Gamepad UI.
 *
 * A plain <textarea> takes DOM focus but never receives OSK text: Steam only
 * routes the virtual keyboard into inputs built by its own element factory.
 * That factory (internally `v0(tag)`) returns a forwardRef component plumbed
 * into the virtual keyboard; `v0("input")` is what @decky/ui's TextField wraps,
 * and `v0("textarea")` is the multiline sibling Steam uses in its own UI but
 * does not export.
 *
 * We locate the factory by the virtual-keyboard prop plumbing that only it
 * contains, then build the textarea component once. If Steam's internals shift
 * and resolution fails, we return null and the caller falls back to a plain
 * textarea (degraded, but never a crash).
 */
import { fakeRenderComponent, findModuleExport } from "@decky/ui";
import type { ComponentType, TextareaHTMLAttributes } from "react";
import { findSteamVar } from "./steamUiModules";

export type GamepadTextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

const isRenderableReactComponent = (candidate: unknown): candidate is ComponentType<GamepadTextAreaProps> =>
  typeof candidate === "function" ||
  Boolean(candidate && typeof candidate === "object" && "$$typeof" in candidate);

type DispatcherHolder = {
  get: () => unknown;
  set: (value: unknown) => void;
};

const getActiveReactDispatcherHolder = (): DispatcherHolder | null => {
  const react = (globalThis as { SP_REACT?: Record<string, unknown> }).SP_REACT;
  if (!react || typeof react !== "object") return null;
  const modern = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as
    | Record<string, unknown>
    | undefined;
  if (modern && typeof modern === "object" && "H" in modern) {
    return {
      get: () => modern.H,
      set: (value) => { modern.H = value; },
    };
  }
  const legacy = react.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED as
    | { ReactCurrentDispatcher?: { current?: unknown } }
    | undefined;
  const currentDispatcher = legacy?.ReactCurrentDispatcher;
  if (currentDispatcher && typeof currentDispatcher === "object" && "current" in currentDispatcher) {
    return {
      get: () => currentDispatcher.current,
      set: (value) => { currentDispatcher.current = value; },
    };
  }
  return null;
};

const isPrebuiltVirtualKeyboardTextarea = (candidate: unknown): boolean => {
  if (!candidate || typeof candidate !== "object") return false;
  const render: unknown = Reflect.get(candidate, "render");
  if (typeof render !== "function") return false;
  let source = "";
  try {
    source = Function.prototype.toString.call(render);
  } catch {
    return false;
  }
  if (!source.includes("virtualKeyboardProps") || !source.includes("refKeyboardHandle")) return false;
  if (typeof fakeRenderComponent !== "function") return false;
  try {
    // Distinguish Steam's prebuilt En("textarea") export from sibling En("input").
    // @decky/ui's fakeRenderComponent stubs React's idle dispatcher only, and has no
    // try/finally around its callback. Isolate the active dispatcher (React 19 H or
    // React 18 ReactCurrentDispatcher.current) and catch errors inside the callback so
    // removeHookStubs() always runs and an in-flight render's hook list is never touched.
    const rendered = fakeRenderComponent((stubHooks: unknown) => {
      const dispatcher = getActiveReactDispatcherHolder();
      const previous = dispatcher ? dispatcher.get() : undefined;
      const shouldSwap = Boolean(
        dispatcher && stubHooks && typeof stubHooks === "object" && previous !== stubHooks,
      );
      if (shouldSwap) dispatcher!.set(stubHooks);
      try {
        return (render as (p: unknown, r: unknown) => unknown)({}, null);
      } catch {
        return null;
      } finally {
        if (shouldSwap) dispatcher!.set(previous);
      }
    }) as { type?: unknown } | null | undefined;
    return rendered?.type === "textarea";
  } catch {
    return false;
  }
};

const resolveGamepadTextArea = (): ComponentType<GamepadTextAreaProps> | null => {
  try {
    const factory = findModuleExport((moduleExport: unknown) => {
      if (typeof moduleExport !== "function") return false;
      const source = String(moduleExport);
      // Newer clients moved BIsElementValidForInput into a helper; the factory still builds a forwardRef.
      // That helper also names both, but only returns the split props object.
      return source.includes("virtualKeyboardProps") &&
        (source.includes("BIsElementValidForInput") || source.includes("forwardRef")) &&
        !/return\s*\{\s*virtualKeyboardProps\s*:/.test(source);
    });
    if (typeof factory === "function") {
      const component = factory("textarea");
      // React renders only functions and exotic objects (forwardRef/memo); anything else crashes the page.
      return isRenderableReactComponent(component) ? component : null;
    }
    // On Rolldown/Vite SteamUI builds, the factory En(tag) is module-local, while its
    // prebuilt En("textarea") forwardRef component is exported directly.
    const prebuiltExport = findModuleExport(isPrebuiltVirtualKeyboardTextarea);
    if (isPrebuiltVirtualKeyboardTextarea(prebuiltExport) && isRenderableReactComponent(prebuiltExport)) {
      return prebuiltExport;
    }
    const prebuiltVar = findSteamVar(isPrebuiltVirtualKeyboardTextarea);
    return isPrebuiltVirtualKeyboardTextarea(prebuiltVar) && isRenderableReactComponent(prebuiltVar)
      ? prebuiltVar
      : null;
  } catch (_error) {
    return null;
  }
};

let cached: ComponentType<GamepadTextAreaProps> | null | undefined;

/**
 * The resolved gamepad textarea component, or null when unavailable. Resolved
 * lazily on first use and cached (including a null result, so a miss is not
 * retried on every render).
 */
export const getGamepadTextArea = (): ComponentType<GamepadTextAreaProps> | null => {
  if (cached === undefined) cached = resolveGamepadTextArea();
  return cached;
};
