import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  scrollPanel: undefined as unknown,
  findModuleExport: vi.fn(),
  findSteamVar: vi.fn(),
}));

vi.mock("@decky/ui", () => ({
  get ScrollPanel() {
    return mocks.scrollPanel;
  },
  findModuleExport: mocks.findModuleExport,
}));

vi.mock("../../steam/steamUiModules", () => ({
  findSteamVar: mocks.findSteamVar,
}));

import {
  PLAYTIME_MODAL_SCROLL_STYLE,
  PlayTimeScrollPanel,
  resetPlayTimeScrollPanelCacheForTests,
  resolvePlayTimeScrollPanel,
} from "./PlayTimeScrollPanel";

const makeWebpackScrollPanel = () => {
  // Simulates webpack Steam's React.forwardRef ScrollPanel with double-quoted case "x":.
  const render = new Function(
    "props",
    "ref",
    'let cls; switch(props.scrollDirection){case"x":cls="ScrollX";break;default:cls="ScrollY";break} return { cls, ref };',
  ) as unknown as React.ForwardRefRenderFunction<HTMLDivElement, Record<string, unknown>>;
  return React.forwardRef(render);
};

const makeViteEsmScrollPanel = () => {
  // Simulates SteamOS 3.9.7 Vite ESM ScrollPanel with template-literal backticks case `x`:.
  const render = new Function(
    "e",
    "t",
    "let d; switch(e.scrollDirection){case`x`:d=_f;break;case`both`:d=vf;break;default:d=gf} return { d, t };",
  ) as unknown as React.ForwardRefRenderFunction<HTMLDivElement, Record<string, unknown>>;
  return React.forwardRef(render);
};

afterEach(() => {
  mocks.scrollPanel = undefined;
  mocks.findModuleExport.mockReset();
  mocks.findSteamVar.mockReset();
  resetPlayTimeScrollPanelCacheForTests();
});

describe("PlayTimeScrollPanel", () => {
  it("uses @decky/ui ScrollPanel directly when defined without scanning exports", () => {
    mocks.scrollPanel = "ScrollPanel";
    expect(resolvePlayTimeScrollPanel()).toBe("ScrollPanel");
    expect(mocks.findModuleExport).not.toHaveBeenCalled();

    const element = PlayTimeScrollPanel({
      className: "decky-metadata-playtime-scroll",
      "flow-children": "column",
      style: PLAYTIME_MODAL_SCROLL_STYLE,
      children: "body",
    });
    expect(element.type).toBe("ScrollPanel");
    expect(element.props).toMatchObject({
      className: "decky-metadata-playtime-scroll",
      "flow-children": "column",
      style: PLAYTIME_MODAL_SCROLL_STYLE,
      children: "body",
    });
    // The wrapper must not add its own focus stop over the page's rows; pages own focus restoration.
    expect(element.props).not.toHaveProperty("autoFocus");
    expect(element.props).not.toHaveProperty("tabIndex");
  });

  it("keeps the page scroll host stable when the native export flickers, so scroll and focus survive returns", () => {
    const nativeScrollPanel = makeWebpackScrollPanel();
    const pageProps = {
      className: "decky-metadata-playtime-scroll",
      "flow-children": "column",
      children: "rows",
    };
    mocks.scrollPanel = nativeScrollPanel;
    expect(PlayTimeScrollPanel(pageProps).type).toBe(nativeScrollPanel);

    // A transient export read (hot reload or module accessor) must not swap the host for a div:
    // changing the element type remounts the scroll container and drops scrollTop and gamepad focus.
    mocks.scrollPanel = undefined;
    mocks.findModuleExport.mockReturnValue(undefined);
    mocks.findSteamVar.mockReturnValue(undefined);
    expect(PlayTimeScrollPanel(pageProps).type).toBe(nativeScrollPanel);
    expect(mocks.findModuleExport).not.toHaveBeenCalled();
    expect(mocks.findSteamVar).not.toHaveBeenCalled();
  });

  it("resolves Steam's ScrollPanel from webpack double-quoted bundle exports", () => {
    const webpackScrollPanel = makeWebpackScrollPanel();
    const unrelated = React.forwardRef(function Other(props: Record<string, unknown>, _ref) {
      return React.createElement("div", props);
    });
    const throwingExport = {
      get render() {
        throw new Error("restricted export");
      },
    };
    const candidates = [throwingExport, unrelated, webpackScrollPanel];
    mocks.findModuleExport.mockImplementation((predicate: (candidate: unknown) => boolean) =>
      candidates.find((candidate) => predicate(candidate)),
    );

    expect(resolvePlayTimeScrollPanel()).toBe(webpackScrollPanel);
    expect(resolvePlayTimeScrollPanel()).toBe(webpackScrollPanel);
    expect(mocks.findModuleExport).toHaveBeenCalledOnce();
  });

  it("resolves Steam's ScrollPanel from SteamOS 3.9.7 Vite ESM backtick bundle exports", () => {
    const viteScrollPanel = makeViteEsmScrollPanel();
    const unrelated = function NotScrollPanel() {
      switch ("x") {
        case "x":
          return null;
        default:
          return null;
      }
    };
    const candidates = [unrelated, viteScrollPanel];
    mocks.findModuleExport.mockImplementation((predicate: (candidate: unknown) => boolean) =>
      candidates.find((candidate) => predicate(candidate)),
    );

    const element = PlayTimeScrollPanel({ style: { flex: 1 }, children: "content" });
    expect(element.type).toBe(viteScrollPanel);
    expect(element.props).toMatchObject({ style: { flex: 1 }, children: "content" });
    expect(mocks.findModuleExport).toHaveBeenCalledOnce();
  });

  it("uses the Steam variable fallback when module exports miss and caches the result", () => {
    const steamScrollPanel = makeViteEsmScrollPanel();
    mocks.findModuleExport.mockReturnValue(undefined);
    mocks.findSteamVar.mockReturnValue(steamScrollPanel);

    expect(resolvePlayTimeScrollPanel()).toBe(steamScrollPanel);
    expect(resolvePlayTimeScrollPanel()).toBe(steamScrollPanel);
    expect(mocks.findSteamVar).toHaveBeenCalledOnce();
  });

  it("falls back safely to div when both resolvers miss or module scanning throws", () => {
    mocks.findModuleExport.mockImplementation(() => {
      throw new Error("module scan unavailable");
    });
    mocks.findSteamVar.mockReturnValue(undefined);

    expect(resolvePlayTimeScrollPanel()).toBe("div");
    const fallback = PlayTimeScrollPanel({
      className: "decky-metadata-playtime-scroll",
      "flow-children": "column",
      children: "safe",
    });
    expect(fallback.type).toBe("div");
    // Page scroll resets still find and scroll the fallback, and it never becomes a focus stop.
    expect(fallback.props).toMatchObject({
      className: "decky-metadata-playtime-scroll",
      "flow-children": "column",
      children: "safe",
    });
    expect(fallback.props).not.toHaveProperty("autoFocus");
    expect(fallback.props).not.toHaveProperty("tabIndex");

    resetPlayTimeScrollPanelCacheForTests();
    mocks.findModuleExport.mockReturnValue(undefined);
    expect(resolvePlayTimeScrollPanel()).toBe("div");
    expect(resolvePlayTimeScrollPanel()).toBe("div");
    expect(mocks.findSteamVar).toHaveBeenCalledTimes(2);
  });
});
