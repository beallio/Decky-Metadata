export type CoverSurface = "home" | "library";

export const coverSurfaceForPath = (path: string | undefined): CoverSurface | null => {
  if (/^\/(?:routes\/)?library\/home(?:\/|$)/.test(path ?? "")) return "home";
  if (
    /^\/(?:routes\/)?library(?:\/(?:collections|tab)(?:\/|$)|\/collection\/[^/]+\/?$|\/?$)/.test(
      path ?? "",
    )
  ) {
    return "library";
  }
  return null;
};
