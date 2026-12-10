import { showModal } from "@decky/ui";
import { cloneElement, useEffect, useRef, type ReactElement } from "react";

export type ModalHandle = { Close: () => void };

// Forwards the props Steam injects (closeModal, ...) to the real dialog and reports when it is gone.
function OwnedModal({ modal, onGone, ...injected }: { modal: ReactElement; onGone: () => void } & Record<string, unknown>) {
  useEffect(() => onGone, []);
  return cloneElement(modal, injected);
}

/** `showModal` for dialogs a component owns: any still open close when that component unmounts. */
export function useOwnedModals(): (modal: ReactElement) => ModalHandle {
  const open = useRef(new Set<ModalHandle>());
  useEffect(() => () => {
    const handles = [...open.current];
    open.current.clear();
    for (const handle of handles) handle.Close();
  }, []);
  return (modal) => {
    let handle: ModalHandle | undefined;
    handle = showModal(<OwnedModal modal={modal} onGone={() => { if (handle) open.current.delete(handle); }} />);
    open.current.add(handle);
    return handle;
  };
}
