(() => {
  if (location.protocol !== "https:" || location.hostname !== "store.steampowered.com" || window.top !== window) {
    return { applied: false, dirty: false, store: false, reload: false };
  }
  try {
    const api = window.__deckyMetadataStoreInput;
    if (api && typeof api.snapshot === "function" && api.snapshot().nativeMaster === true) {
      return { applied: true, dirty: false, store: true, reload: false };
    }
  } catch (_) { return { applied: false, dirty: true, store: false, reload: false }; }
  try {
    const active = document.activeElement;
    const nonEditable = { hidden: true, submit: true, button: true, reset: true, image: true };
    // A React-controlled draft can keep value === defaultValue after blur; any non-empty
    // text entry is unsaved input, so a priming reload must not discard it.
    const textual = {
      "": true, text: true, textarea: true, search: true, email: true,
      password: true, url: true, tel: true,
    };
    const dirty = () => ({ applied: false, dirty: true, store: true, reload: false });
    for (const element of document.querySelectorAll("input,textarea,select")) {
      const type = (element.type || "").toLowerCase();
      if (nonEditable[type] || element.disabled || element.readOnly) continue;
      if (element === active) return dirty();
      if (type === "checkbox" || type === "radio") {
        if (element.checked !== element.defaultChecked) return dirty();
        continue;
      }
      if (element.options) {
        for (const option of element.options) {
          if (option.selected !== option.defaultSelected) return dirty();
        }
        continue;
      }
      const value = element.value || "";
      if (value !== (element.defaultValue || "")) return dirty();
      if (textual[type] && value !== "") return dirty();
    }
    for (const element of document.querySelectorAll('[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]')) {
      if (element === active || (element.textContent || "").length > 0) return dirty();
    }
    // Reload in this same task: a later backend command could race input typed after the
    // clean decision and reload it away, or reload a document that navigated elsewhere.
    location.reload();
    return { applied: false, dirty: false, store: true, reload: true };
  } catch (_) { return { applied: false, dirty: true, store: false, reload: false }; }
})()
