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

import { useOwnedModals, type ShowOwnedModal } from "./ownedModals";

const element = (isConnected = true) => ({ isConnected }) as unknown as Element;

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
  state.showModal.mockReset();
  state.nativeFocusedElement.mockReset();
  state.nativeFocusedElement.mockReturnValue(null);
  state.takeNativeFocus.mockReset();
  state.takeNativeFocus.mockReturnValue(true);
});

describe("useOwnedModals", () => {
  it("restores the control that opened the dialog when Steam leaves nothing focused", () => {
    const initiator = element();
    state.nativeFocusedElement.mockReturnValueOnce(initiator).mockReturnValueOnce(null);
    const { show } = renderHook();
    const handle = { Close: vi.fn() };
    const { wrapper } = openDialog(show, handle);

    wrapper.props.onGone();

    expect(state.takeNativeFocus).toHaveBeenCalledWith(initiator);
  });

  it("leaves focus alone when Steam already put it back on the opener", () => {
    const initiator = element();
    state.nativeFocusedElement.mockReturnValue(initiator);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });

    wrapper.props.onGone();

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

    expect(state.takeNativeFocus).not.toHaveBeenCalled();

    state.nativeFocusedElement.mockReturnValueOnce(null);
    second.wrapper.props.onGone();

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

    state.nativeFocusedElement.mockReturnValueOnce(null);
    wrapper.props.onGone();

    expect(state.takeNativeFocus).not.toHaveBeenCalled();
  });

  it("does not restore a control whose page is gone", () => {
    const initiator = element(false);
    state.nativeFocusedElement.mockReturnValueOnce(initiator).mockReturnValueOnce(null);
    const { show } = renderHook();
    const { wrapper } = openDialog(show, { Close: vi.fn() });

    wrapper.props.onGone();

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
