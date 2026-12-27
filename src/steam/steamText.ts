/** Steam's own text for a token in Steam's language, or undefined when Steam does not have it. */
export const steamText = (token: string): string | undefined => {
  try {
    const text = (globalThis as any)?.LocalizationManager?.LocalizeString?.(token);
    return typeof text === "string" && text && text !== token ? text : undefined;
  } catch {
    return undefined;
  }
};
