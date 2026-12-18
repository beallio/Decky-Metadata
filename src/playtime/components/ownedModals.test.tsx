import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";

type FakeModal = ReactElement<Record<string, unknown>>;

const state = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as unknown[],
  deps: [] as Array<readonly unknown[] | undefined>,
  effects: [] as Array<() => void | (() => void)>,
  showModal: vi.fn(),
  nativeFocusedElement: vi.fn(() => null as Element | null),
  takeNativeFocus: vi.fn(() => true),
}));

// Frames and timers the fake elements' windows queue; flushed by hand so the restore timing is deterministic.
const frames: FrameRequestCallback[] = [];
const timers: Array<{ callback: () => void; delay: number }> = [];

// Dialogs currently rendered in the fake Big Picture document, newest last.
const dialogs: Element[] = [];

const element = (isConnected = true) => ({
  isConnected,
  ownerDocument: {
    querySelectorAll: () => [...dialogs],
    defaultView: {
      requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
      setTimeout: (callback: () => void, delay: number) => {
        timers.push({ callback, delay });
        return timers.length;
      },
    },
  },
}) as unknown as Element;

const flushFrames = () => {
  while (frames.length > 0) frames.shift()!(0);
};

const flushTimers = () => {
  while (timers.length > 0) timers.shift()!.callback();
};

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useRef: <T,>(initial: T) => {
      const index = state.cursor++;
      if (!(index in state.slots)) state.slots[index] = { current: initial };
      return state.slots[index] as { current: T };
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = state.cursor++;
      const previous = state.deps[index];
      const unchanged = previous !== undefined
        && previous.length === (deps?.length ?? -1)
        && previous.every((value, at) => Object.is(value, deps![at]));
      if (unchanged) return;
      state.deps[index] = deps;
      state.effects.push(effect);
    },
    cloneElement: (element: FakeModal, injected: Record<string, unknown>) => ({
      ...element,
      props: { ...element.props, ...injected },
    }),
  };
});

vi.mock("@decky/ui", () => ({ showModal: state.showModal }));
vi.mock("../../steam/nativeFocus", () => ({
  nativeFocusedElement: state.nativeFocusedElement,
  takeNativeFocus: state.takeNativeFocus,
}));

import { focusWhenRendered, restoreFocusAfterModal, useOwnedModals, type ShowOwnedModal } from "./ownedModals";

type Wrapper = ReactElement<{ modal: unknown; onGone: () => void }>;

const renderHook = () => {
  state.cursor = 0;
  const show = useOwnedModals();
  const effect = state.effects.shift();
  const cleanup = effect ? (effect() as (() => void) | undefined) : undefined;
  return { show, cleanup };
};

const openDialog = (show: ShowOwnedModal, handle: { Close: () => void }) => {
  state.showModal.mockReturnValueOnce(handle);
  show({ type: "Dialog", props: {} } as unknown as ReactElement);
  const call = state.showModal.mock.calls[state.showModal.mock.calls.length - 1]!;
  return { wrapper: call[0] as Wrapper, props: call[2] as Record<string, unknown> | undefined };
};

beforeEach(() => {
  state.cursor = 0;
  state.slots = [];
  state.deps = [];
  state.effects = [];
  frames.length = 0;
  timers.length = 0;
  dialogs.length = 0;
  state.showModal.mockReset();
  state.nativeFocusedElement.mockReset();
  state.nativeFocusedElement.mockReturnValue(null);
  state.takeNativeFocus.mockReset();
  state.takeNativeFocus.mockReturnValue(true);
});

describe("restoreFocusAfterModal", () => {
  it("moves gamepad focus one frame after the dialog closes, once Steam has torn it down", () => {
    const initiator = element();
    restoreFocusAfterModal(initiator);

    expect(frames).toHaveLength(1);
    expect(state.takeNativeFocus).not.toHaveBeenCalled();

    flushFrames();

    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
    expect(state.takeNativeFocus).toHaveBeenCalledWith(initiator);
  });

  it("does not override focus Steam or a newer dialog already placed", () => {
    state.nativeFocusedElement.mockReturnValue(element());
    restoreFocusAfterModal(element());

    flushFrames();

    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("drops the restore when the opener left the page before the frame", () => {
    const initiator = element();
    restoreFocusAfterModal(initiator);
    Object.defineProperty(initiator, "isConnected", { value: false });

    flushFrames();

    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("does nothing when the dialog had no known opener", () => {
    restoreFocusAfterModal(null);

    expect(frames).toHaveLength(0);
    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("repairs focus lost after the frame passes, on the delayed recheck", () => {
    const initiator = element();
    restoreFocusAfterModal(initiator);

    flushFrames();
    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
    expect(timers.map((timer) => timer.delay)).toEqual([250]);

    // Steam's active context is gone by the recheck: the page is still there, nothing is focused.
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledTimes(2);
    expect(state.takeNativeFocus).toHaveBeenLastCalledWith(initiator);
  });

  it("does not take focus from a control that owns it by the recheck", () => {
    const initiator = element();
    restoreFocusAfterModal(initiator);
    flushFrames();
    expect(timers).toHaveLength(1);

    state.nativeFocusedElement.mockReturnValue(element());
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
  });

  it("drops the delayed recheck when the opener left the page", () => {
    const initiator = element();
    restoreFocusAfterModal(initiator);
    flushFrames();

    Object.defineProperty(initiator, "isConnected", { value: false });
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
  });
});

describe("focusWhenRendered", () => {
  const documentWith = (found: (selector: string) => Element | null) => {
    // The fake element's document only carries the window timers; add the lookup under test.
    return Object.assign(element().ownerDocument, { querySelector: vi.fn(found) });
  };

  it("waits for the stale row to leave, then focuses the replacement row", () => {
    const rows = new Map<string, Element>([["old", element()]]);
    const doc = documentWith((selector: string) => rows.get(selector) ?? null);
    focusWhenRendered(doc, "old", ["new", "fallback"]);

    // The refresh has not landed: the stale row is still there and the replacement already exists.
    rows.set("new", element());
    timers.shift()!.callback();
    expect(state.takeNativeFocus).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);

    rows.delete("old");
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
    expect(state.takeNativeFocus).toHaveBeenCalledWith(rows.get("new"));
  });

  it("falls back when the session left the list, as after a delete", () => {
    const fallback = element();
    focusWhenRendered(documentWith((selector: string) => (selector === "fallback" ? fallback : null)), "old", ["new", "fallback"]);
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledWith(fallback);
  });

  it("leaves focus that Steam already placed and gives up when nothing renders", () => {
    state.nativeFocusedElement.mockReturnValue(element());
    focusWhenRendered(documentWith(() => element()), "old", ["new"]);
    flushTimers();
    expect(state.takeNativeFocus).not.toHaveBeenCalled();

    state.nativeFocusedElement.mockReturnValue(null);
    focusWhenRendered(documentWith(() => null), "old", ["new"]);
    flushTimers();
    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });
});

describe("useOwnedModals", () => {
  const dialogWithCancel = () => {
    const cancel = element();
    const dialog = {
      querySelector: (selector: string) => (selector === "button.DialogButton.Secondary" ? cancel : null),
      contains: (node: unknown) => node === cancel,
    } as unknown as Element;
    return { dialog, cancel };
  };
  const openCancelFirst = (show: ShowOwnedModal) => {
    state.showModal.mockReturnValueOnce({ Close: vi.fn() });
    show({ type: "ConfirmModal", props: { focusButton: "secondary" } } as unknown as ReactElement);
  };

  it("selects Cancel in a new Cancel-first confirmation once it renders, not in the dialog under it", () => {
    const under = dialogWithCancel();
    dialogs.push(under.dialog);
    state.nativeFocusedElement.mockReturnValue(element());
    const { show } = renderHook();
    openCancelFirst(show);

    // The confirmation has not rendered yet: only the older dialog is on screen.
    timers.shift()!.callback();
    expect(state.takeNativeFocus).not.toHaveBeenCalled();

    const confirm = dialogWithCancel();
    dialogs.push(confirm.dialog);
    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledOnce();
    expect(state.takeNativeFocus).toHaveBeenCalledWith(confirm.cancel);
  });

  it("retries Cancel until Steam has registered the dialog's navigation", () => {
    state.nativeFocusedElement.mockReturnValue(element());
    const { show } = renderHook();
    openCancelFirst(show);
    const confirm = dialogWithCancel();
    dialogs.push(confirm.dialog);
    state.takeNativeFocus.mockReturnValueOnce(false).mockReturnValue(true);

    flushTimers();

    expect(state.takeNativeFocus).toHaveBeenCalledTimes(2);
    expect(state.takeNativeFocus).toHaveBeenLastCalledWith(confirm.cancel);
  });

  it("leaves focus Steam already placed inside the confirmation", () => {
    const confirm = dialogWithCancel();
    state.nativeFocusedElement.mockReturnValueOnce(element()).mockReturnValue(confirm.cancel);
    const { show } = renderHook();
    openCancelFirst(show);
    dialogs.push(confirm.dialog);
    flushTimers();

    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("restores the control that opened the dialog when Steam leaves nothing focused", () => {
    const initiator = element();
    state.nativeFocusedElement.mockReturnValueOnce(initiator).mockReturnValueOnce(null);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });

    wrapper.props.onGone();
    expect(state.takeNativeFocus).not.toHaveBeenCalled();

    flushFrames();

    expect(state.takeNativeFocus).toHaveBeenCalledWith(initiator);
  });

  it("leaves focus alone when Steam already put it back on the opener", () => {
    const initiator = element();
    state.nativeFocusedElement.mockReturnValue(initiator);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });

    wrapper.props.onGone();
    flushFrames();

    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("does not take focus from a newer dialog and hands it back in order", () => {
    const firstOpener = element();
    const secondOpener = element();
    state.nativeFocusedElement.mockReturnValueOnce(firstOpener).mockReturnValueOnce(secondOpener);
    const { show } = renderHook();
    const first = openDialog(show, { Close: vi.fn() });
    const second = openDialog(show, { Close: vi.fn() });

    first.wrapper.props.onGone();
    expect(frames).toHaveLength(0);

    state.nativeFocusedElement.mockReturnValueOnce(null);
    second.wrapper.props.onGone();
    flushFrames();

    expect(state.takeNativeFocus).toHaveBeenCalledWith(secondOpener);
  });

  it("closes owned dialogs on unmount without pulling focus back into the page", () => {
    const initiator = element();
    state.nativeFocusedElement.mockReturnValue(initiator);
    const { show, cleanup } = renderHook();
    const handle = { Close: vi.fn() };
    const { wrapper } = openDialog(show, handle);

    cleanup!();

    expect(handle.Close).toHaveBeenCalledOnce();
    expect(show({ type: "Dialog", props: {} } as unknown as ReactElement)).toBeUndefined();

    wrapper.props.onGone();
    flushFrames();

    expect(frames).toHaveLength(0);
    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("does not restore a control whose page is gone", () => {
    const initiator = element(false);
    state.nativeFocusedElement.mockReturnValueOnce(initiator).mockReturnValueOnce(null);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });

    wrapper.props.onGone();
    flushFrames();

    expect(frames).toHaveLength(0);
    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("forwards Steam's injected dialog props to the real dialog", () => {
    state.nativeFocusedElement.mockReturnValue(null);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });
    const closeModal = vi.fn();

    const rendered = (wrapper.type as unknown as (props: Record<string, unknown>) => ReactElement)(
      { ...wrapper.props, closeModal },
    );

    expect(rendered.props.closeModal).toBe(closeModal);
  });
});
