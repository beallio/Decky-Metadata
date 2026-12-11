import { showModal } from "@decky/ui";
import { cloneElement, useEffect, useRef, type ReactElement } from "react";

export type ModalHandle = { Close: () => void };
type ShowModalProps = Parameters<typeof showModal>[2];

// Forwards the props Steam injects (closeModal, ...) to the real dialog and reports when it is gone.
function OwnedModal({ modal, onGone, ...injected }: { modal: ReactElement; onGone: () => void } & Record<string, unknown>) {
  useEffect(() => onGone, []);
  return cloneElement(modal, injected);
}

/** `showModal` for dialogs a component owns: any still open close when that component unmounts. */
export function useOwnedModals(): (modal: ReactElement, props?: ShowModalProps) => ModalHandle | undefined {
  const open = useRef(new Set<ModalHandle>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const handles = [...open.current];
      open.current.clear();
      for (const handle of handles) handle.Close();
    };
  }, []);
  return (modal, props) => {
    // An async handler can land after the owner left; its dialog must not appear over another page.
    if (!alive.current) return undefined;
    let handle: ModalHandle | undefined;
    handle = showModal(
      <OwnedModal modal={modal} onGone={() => { if (handle) open.current.delete(handle); }} />,
      undefined,
      props,
    );
    open.current.add(handle);
    return handle;
  };
}
