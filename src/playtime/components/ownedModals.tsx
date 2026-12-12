import { showModal } from "@decky/ui";
import { cloneElement, useEffect, useRef, type ReactElement } from "react";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";

export type ModalHandle = { Close: () => void };
export type ShowOwnedModal = (modal: ReactElement, props?: ShowModalProps) => ModalHandle | undefined;
type ShowModalProps = Parameters<typeof showModal>[2];
type OpenedModal = { handle: ModalHandle; initiator: Element | null };

/**
 * Hands gamepad focus back to the control that opened a dialog. Steam tears the dialog's focus
 * context down after React unmounts it, so the move waits one frame; by then a newer dialog, a
 * navigation off the page, or Steam's own restore may own focus instead. Steam can also drop the
 * context it just restored ~100ms later, so one bounded retry follows.
 */
export function restoreFocusAfterModal(initiator: Element | null): void {
  if (!initiator?.isConnected) return;
  const target = initiator;
  const view = target.ownerDocument.defaultView;
  if (!view) return;
  const restore = () => {
    if (!target.isConnected || nativeFocusedElement()?.isConnected) return;
    takeNativeFocus(target);
  };
  view.requestAnimationFrame(restore);
  view.setTimeout(restore, 250);
}

/**
 * Saving gives a session a new id and deleting removes it, so the row that opened the dialog is gone
 * after the refresh. Once the stale row has left the refreshed list, focus the first target present
 * (the replacement row, then broader fallbacks) unless something else already holds focus.
 */
export function focusWhenRendered(doc: Document | null | undefined, staleSelector: string, targets: readonly string[]): void {
  const view = doc?.defaultView;
  if (!doc || !view) return;
  let attempts = 30;
  const attempt = () => {
    const target = doc.querySelector(staleSelector) ? null : targets.map((selector) => doc.querySelector(selector)).find((found) => found?.isConnected);
    if (target) {
      if (!nativeFocusedElement()?.isConnected) takeNativeFocus(target);
      return;
    }
    if (--attempts > 0) view.setTimeout(attempt, 100);
  };
  view.setTimeout(attempt, 100);
}

/**
 * Stable opens a ConfirmModal with `focusButton: "secondary"` without selecting anything, so no button
 * looks focused. Once the new dialog renders, select its Cancel button unless focus is already inside it.
 */
function selectDialogCancel(doc: Document | undefined, dialogsBefore: number): void {
  const view = doc?.defaultView;
  if (!doc || !view) return;
  let attempts = 20;
  const attempt = () => {
    const dialogs = doc.querySelectorAll("[role=dialog]");
    // Earlier dialogs (the Manage window under a delete confirmation) also have a Cancel button.
    const dialog = dialogs.length > dialogsBefore ? dialogs[dialogs.length - 1] : undefined;
    const cancel = dialog?.querySelector("button.DialogButton.Secondary");
    if (dialog && cancel) {
      const focused = nativeFocusedElement();
      if (focused && dialog.contains(focused)) return;
      // The button can render before Steam registers its navigation node; retry until focus lands.
      if (takeNativeFocus(cancel)) return;
    }
    if (--attempts > 0) view.setTimeout(attempt, 50);
  };
  view.setTimeout(attempt, 50);
}

const prefersCancel = (modal: ReactElement): boolean => {
  const props: unknown = modal.props;
  return typeof props === "object" && props !== null && "focusButton" in props && props.focusButton === "secondary";
};

// Forwards the props Steam injects (closeModal, ...) to the real dialog and reports when it is gone.
function OwnedModal({ modal, onGone, ...injected }: { modal: ReactElement; onGone: () => void } & Record<string, unknown>) {
  useEffect(() => onGone, []);
  return cloneElement(modal, injected);
}

/** `showModal` for dialogs a component owns: any still open close when that component unmounts. */
export function useOwnedModals(): ShowOwnedModal {
  const open = useRef<OpenedModal[]>([]);
  const alive = useRef(true);
  const leaving = useRef(false);
  useEffect(() => {
    alive.current = true;
    leaving.current = false;
    return () => {
      alive.current = false;
      // The page is going away: close its dialogs without dragging focus back into it.
      leaving.current = true;
      const handles = open.current.map((entry) => entry.handle);
      open.current.length = 0;
      for (const handle of handles) handle.Close();
    };
  }, []);
  return (modal, props) => {
    // An async handler can land after the owner left; its dialog must not appear over another page.
    if (!alive.current) return undefined;
    // Captured before Steam moves focus into the dialog. The control lives in Big Picture's
    // document, not this plugin context's, so Steam's own focus state is the only way to find it.
    const initiator = nativeFocusedElement();
    const doc = initiator?.ownerDocument;
    const dialogsBefore = doc ? doc.querySelectorAll("[role=dialog]").length : 0;
    let handle: ModalHandle | undefined;
    handle = showModal(
      <OwnedModal
        modal={modal}
        onGone={() => {
          if (!handle) return;
          const index = open.current.findIndex((entry) => entry.handle === handle);
          if (index < 0) return;
          const newest = index === open.current.length - 1;
          open.current.splice(index, 1);
          // Steam restores focus itself. Only the dialog that closed last may hand it back, and only
          // when the opener is still on screen and nothing else (a newer dialog, another page) holds it.
          if (leaving.current || !newest) return;
          restoreFocusAfterModal(initiator);
        }}
      />,
      undefined,
      props,
    );
    open.current.push({ handle, initiator });
    if (prefersCancel(modal)) selectDialogCancel(doc, dialogsBefore);
    return handle;
  };
}
