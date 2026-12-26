// @ts-nocheck
// This self-contained function is serialized into Steam's default world.
// Adapted from Decky-TrailerHero by LoZazaMastro; see NOTICE for inherited terms.
export function deckyMetadataTrailerRuntimeFactory(nextSettings, ownerId, settingsRevision, injectedTranslations, identity, nextIgnFallback) {
    const runtimeKey = "__deckyMetadataTrailerRuntime";
    const runtimeVersion = "0.2.0";
    const styleId = "decky-metadata-trailer-style";
    const videoClass = "decky-metadata-trailer-video";
    const targetClass = "decky-metadata-trailer-target";
    const homeTargetClass = "decky-metadata-home-trailer-target";
    const readyClass = "decky-metadata-trailer-ready";
    const visibleClass = "decky-metadata-trailer-visible";
    const logoHiddenClass = "decky-metadata-trailer-logo-hidden";
    const cleanViewClass = "decky-metadata-trailer-clean-view";
    const audioHintId = "decky-metadata-trailer-audio-hint";
    const viewHintId = "decky-metadata-trailer-view-hint";
    const audioChangeEvent = "decky-metadata-trailer:audio-change";
    const homeSelectionEvent = "decky-metadata-trailer:home-selection";
    const homeNavigationKeys = { ArrowLeft: true, ArrowRight: true, ArrowUp: true, ArrowDown: true, Tab: true };
    const routeScanIntervalMs = 2400;
    const queuedScanDelayMs = 360;
    // Steam's page-entry animation ends within about 0.5 s on a Deck.
    const earlyBackdropMs = 1000;
    const directPlaybackTimeoutMs = 12000;
    const audioFadeDurationMs = 1200;
    const MAX_METADATA_BYTES = 1024 * 1024;
    const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
    const MAX_INIT_BYTES = 4 * 1024 * 1024;
    const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
    // Shared on window so a reused runtime picks up the strings of the latest install.
    const translationsKey = `${runtimeKey}Translations`;
    if (injectedTranslations) window[translationsKey] = injectedTranslations;
    const rt = (key, vars = {}) => {
        const template = window[translationsKey]?.[key] ?? key;
        return template.replace(/\{(\w+)\}/g, (_match, name) => String(vars[name] ?? ""));
    };
    let nativeStatusRowClass;
    let nativeBackgroundClass;
    const isStatusBand = (element) => {
        if (!nativeStatusRowClass || !nativeBackgroundClass) {
            const candidates = [window];
            try { candidates.push(window.opener); } catch { }
            try { if (window.parent !== window) candidates.push(window.parent); } catch { }
            for (const candidate of candidates) {
                try {
                    const value = candidate?.DFL?.playSectionClasses?.CloudStatusRow ||
                        candidate?.__DECKY_METADATA_NATIVE_CLASSES__?.cloudStatusRow;
                    if (typeof value === "string" && value) {
                        nativeStatusRowClass = value;
                        const background = candidate?.DFL?.appDetailsHeaderClasses?.HeaderBackgroundImage ||
                            candidate?.__DECKY_METADATA_NATIVE_CLASSES__?.headerBackgroundImage;
                        if (typeof background === "string" && background) nativeBackgroundClass = background;
                        break;
                    }
                } catch { }
            }
        }
        if (element.getAttribute?.("data-sdh-ludusavi-status-row") === "true" ||
            element.getAttribute?.("data-sdh-ludusavi-artwork-band") === "true") return true;
        return Boolean(nativeStatusRowClass && element.classList?.contains(nativeStatusRowClass));
    };
    const statusBandSelector = () => {
        isStatusBand(document.body); // resolves Steam's class names
        return '[data-sdh-ludusavi-status-row="true"],[data-sdh-ludusavi-artwork-band="true"]' +
            (nativeStatusRowClass ? ",." + nativeStatusRowClass : "");
    };
    const clipsOverflow = (value) => value === "hidden" || value === "clip" || value === "auto" || value === "scroll";
    const isPaintedStatusBand = (element, target) => {
        if (element.getAttribute?.("aria-hidden") === "true") return false;
        const band = element.getBoundingClientRect();
        for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
            if (ancestor.hidden) return false;
            const style = getComputedStyle(ancestor);
            // Steam fades the whole entering page in from 0; an ancestor that also holds the art hides both alike.
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
                (style.opacity !== undefined && Number(style.opacity) <= 0 && !ancestor.contains?.(target))) return false;
            if (ancestor === element && (style.position === "absolute" || style.position === "fixed" || style.position === "sticky")) return false;
            if (ancestor !== element && typeof ancestor.getBoundingClientRect === "function") {
                const bounds = ancestor.getBoundingClientRect();
                if ((clipsOverflow(style.overflowX || style.overflow) && (band.left < bounds.left || band.right > bounds.right)) ||
                    (clipsOverflow(style.overflowY || style.overflow) && (band.top < bounds.top || band.bottom > bounds.bottom))) return false;
            }
        }
        return true;
    };
    const safeMediaUrl = (value, base) => {
        if (typeof value !== "string" || !value.trim()) return null;
        let parsed;
        try { parsed = base ? new URL(value, base) : new URL(value); }
        catch { return null; }
        const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || !host ||
            host === "steamloopback.host" || host.endsWith(".steamloopback.host") ||
            host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
            host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home") ||
            host.endsWith(".onion") || /^\[.*\]$/.test(host) || /^\d+(?:\.\d+){0,3}$/.test(host)) return null;
        return parsed.href;
    };
    const readBoundedBody = async (response, maximumBytes, asText) => {
        const contentLength = response.headers?.get?.("content-length");
        const lengthText = contentLength == null ? null : String(contentLength).trim();
        if (lengthText !== null && !/^\d+$/.test(lengthText)) {
            throw new Error("Steam media response has an invalid content length");
        }
        const declaredLength = lengthText === null ? null : Number(lengthText);
        if (declaredLength !== null && !Number.isSafeInteger(declaredLength)) {
            throw new Error("Steam media response has an invalid content length");
        }
        if (declaredLength !== null && declaredLength > maximumBytes) {
            throw new Error("Steam media response is too large");
        }
        const reader = response.body?.getReader?.();
        if (!reader) throw new Error("Steam media response has no bounded streaming body");
        const chunks = [];
        let size = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > maximumBytes) {
                    await reader.cancel();
                    throw new Error("Steam media response is too large");
                }
                chunks.push(value);
            }
        }
        catch (error) {
            try { await reader.cancel(); } catch { }
            throw error;
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return asText ? new TextDecoder().decode(bytes) : bytes.buffer;
    };
    const validateResponseUrl = (response, requestedUrl) => {
        if (response.redirected === true) throw new Error("Steam media redirects are not allowed");
        if (!response.url) return;
        const finalUrl = safeMediaUrl(response.url);
        if (!finalUrl || finalUrl !== requestedUrl) throw new Error("Steam media response URL changed");
    };
    const normalizeSettings = (value) => {
        const parsed = value && typeof value === "object" && !Array.isArray(value) ? value : {};
        const qualityOptions = ["auto", 720, 1080, 1440, 2160];
        const detailEnabled = typeof parsed.detailEnabled === "boolean" ? parsed.detailEnabled : true;
        const homeEnabled = typeof parsed.homeEnabled === "boolean" ? parsed.homeEnabled : false;
        return {
            enabled: parsed.enabled === true && (detailEnabled || homeEnabled),
            detailEnabled,
            homeEnabled,
            audioEnabled: typeof parsed.audioEnabled === "boolean" ? parsed.audioEnabled : false,
            hideLogoDuringTrailer: typeof parsed.hideLogoDuringTrailer === "boolean" ? parsed.hideLogoDuringTrailer : false,
            quality: qualityOptions.includes(parsed.quality) ? parsed.quality : "auto",
            detailFadeInDelaySeconds: Number.isInteger(parsed.detailFadeInDelaySeconds) &&
                parsed.detailFadeInDelaySeconds >= 0 && parsed.detailFadeInDelaySeconds <= 10 ? parsed.detailFadeInDelaySeconds : 3,
            homeFadeInDelaySeconds: Number.isInteger(parsed.homeFadeInDelaySeconds) &&
                parsed.homeFadeInDelaySeconds >= 0 && parsed.homeFadeInDelaySeconds <= 10 ? parsed.homeFadeInDelaySeconds : 3
        };
    };
    const findOwnerWindow = () => {
        try {
            if (window.opener?.__deckyMetadataTrailerOwner &&
                typeof window.opener.__deckyMetadataTrailerOwner === "object") return window.opener;
        } catch { }
        if (window.__deckyMetadataTrailerOwner &&
            typeof window.__deckyMetadataTrailerOwner === "object") return window;
        try {
            if (window.parent !== window && window.parent?.__deckyMetadataTrailerOwner &&
                typeof window.parent.__deckyMetadataTrailerOwner === "object") return window.parent;
        } catch { }
        return undefined;
    };
    const findOwnerRecord = () => findOwnerWindow()?.__deckyMetadataTrailerOwner;
    let activeOwnerId = ownerId || "";
    let activeRevision = Number.isSafeInteger(settingsRevision) && settingsRevision >= 0 ? settingsRevision : 0;
    let settings = normalizeSettings(nextSettings);
    const normalizeIdentity = (value) => {
        const pageAppId = Number(value?.pageAppId);
        const sourceAppId = value?.sourceAppId === null ? null : Number(value?.sourceAppId);
        if (!Number.isInteger(pageAppId) || pageAppId <= 0 || pageAppId > 0xffffffff ||
            (value?.view !== "detail" && value?.view !== "home") ||
            (sourceAppId === null
                ? pageAppId < 0x80000000
                : !Number.isInteger(sourceAppId) || sourceAppId <= 0 || sourceAppId >= 0x80000000)) return null;
        if (value.view === "home") {
            if (!Number.isSafeInteger(value.selectionRevision) || value.selectionRevision < 0 ||
                !Number.isSafeInteger(value.enteredAt) || value.enteredAt < 0) return null;
            return { view: "home", pageAppId, sourceAppId,
                selectionRevision: value.selectionRevision, enteredAt: value.enteredAt };
        }
        return { view: "detail", pageAppId, sourceAppId };
    };
    const normalizeIgnFallback = (value) => {
        if (value === undefined) return undefined;
        if (!value || typeof value.name !== "string" || !value.name.trim() || !Array.isArray(value.candidates)) return null;
        const candidates = value.candidates.slice(0, 8).filter((item) =>
            item?.format === "mp4" && typeof item.url === "string" && safeMediaUrl(item.url) &&
            Number.isInteger(item.height) && item.height >= 360 && item.height <= 4320);
        return candidates.length ? { name: value.name.trim().slice(0, 200), candidates } : null;
    };
    let activeIdentity = normalizeIdentity(identity);
    let activeIgnFallback = normalizeIgnFallback(nextIgnFallback);
    const ownerRecord = findOwnerRecord();
    if (activeOwnerId && (!ownerRecord || ownerRecord.ownerId !== activeOwnerId || ownerRecord.active !== true)) {
        return { status: rt("steamUiUnavailable"), runtimeMissing: true };
    }
    if (ownerRecord && ownerRecord.ownerId === activeOwnerId && Number.isSafeInteger(ownerRecord.settingsRevision) && ownerRecord.settingsRevision > activeRevision) {
        activeRevision = ownerRecord.settingsRevision;
        settings = normalizeSettings(ownerRecord.settings);
        activeIdentity = normalizeIdentity(ownerRecord.identity);
        activeIgnFallback = normalizeIgnFallback(ownerRecord.ignFallback);
    }
    const isLikelyNonSteamShortcutAppId = (appId) => Number.isInteger(appId) && appId >= 2147483648;
    const coerceAppId = (value) => {
        if (typeof value !== "number" && (typeof value !== "string" || !/^\d{1,10}$/.test(value))) return undefined;
        const appId = Number(value);
        return Number.isInteger(appId) && appId > 0 && appId <= 0xffffffff ? appId : undefined;
    };
    function getGameDetailsRouteAppId(value) {
        let path;
        try {
            const routeText = String(value || "").trim();
            const hashes = [...routeText.matchAll(/#([^\s]*)/g)].map((match) => match[1].toLowerCase());
            if (hashes.some((hash) => hash && hash !== "quickaccess") ||
                /\b(?:tab|page|section|subpage)=/i.test(routeText)) return undefined;
            const route = new URL(routeText.split(/\s+/, 1)[0], window.location?.href ||
                "https://steamloopback.host/");
            if ((route.hash && route.hash.toLowerCase() !== "#quickaccess") ||
                ["tab", "page", "section", "subpage"].some((key) => route.searchParams.has(key))) return undefined;
            path = route.pathname;
        }
        catch { return undefined; }
        const match = path.match(/^\/(?:routes\/)?library\/(?:(?:app|details)\/)?(\d{1,10})\/?$/i) ??
            path.match(/^\/(?:routes\/)?library\/collection\/[^/]+\/(?:app\/)?(\d{1,10})\/?$/i);
        const appId = coerceAppId(match?.[1]);
        return appId;
    }
    const getLocalRouteText = () => [window.location?.href, window.location?.pathname, window.location?.hash, document.URL].filter(Boolean).join(" ").toLowerCase();
    function getOpenerRouteText() {
        try {
            const opener = window.opener;
            if (!opener?.location || new URL(opener.location.href).hostname !== "steamloopback.host") return "";
            return [opener.location.href, opener.location.pathname, opener.location.hash, opener.document?.URL]
                .filter(Boolean).join(" ").toLowerCase();
        }
        catch { return ""; }
    }
    const activeRouteText = () => getOpenerRouteText() || getLocalRouteText();
    const detectLocationAppId = () => getGameDetailsRouteAppId(activeRouteText());
    const readRootRouteKey = () => {
        try {
            const first = activeRouteText().trim().split(/\s+/, 1)[0];
            return new URL(first, window.location.href).pathname.replace(/^\/routes(?=\/)/, "").replace(/\/$/, "") || "/";
        }
        catch { return ""; }
    };
    const getElementAssetText = (element) => {
        let background = "";
        try { background = getComputedStyle(element).backgroundImage || ""; } catch { }
        return [element.getAttribute("style") || "", element.getAttribute("src") || "", element.getAttribute("href") || "", background].join(" ");
    };
    const extractAppIdFromText = (value) => {
        const text = String(value || "");
        const patterns = [
            /(?:steam\/apps|store_item_assets\/steam\/apps|steamcommunity\/public\/images\/apps|assets)\/(\d{1,10})(?:[\/_?.&#-]|$)/i,
            /\/clientassets\/(?:libraryhero|libraryheroblur|librarylogo|hero|logo)\/(\d{1,10})(?:[\/_?.&#-]|$)/i,
            /(?:config\/grid|\/grid\/)(\d{1,10})(?:[._a-z-]|$)/i,
            /\/customimages\/(\d{1,10})(?:[a-z_]*)(?:[._/?#-]|$)/i,
            /store\.steampowered\.com\/app\/(\d{1,10})(?:[/?#-]|$)/i
        ];
        const match = patterns.map((pattern) => text.match(pattern)).find(Boolean);
        const appId = coerceAppId(match?.[1]);
        return appId;
    };
    const isUsableRect = (rect) => {
        const minWidth = Math.min(420, window.innerWidth * 0.35);
        const minHeight = Math.min(180, window.innerHeight * 0.28);
        return rect.width >= minWidth && rect.height >= minHeight && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
    };
    const scoreHeroElement = (element, assetText) => {
        const rect = element.getBoundingClientRect();
        if (!isUsableRect(rect)) return 0;
        const classText = String(element.className || "").toLowerCase();
        const assetLower = assetText.toLowerCase();
        if (assetLower.includes("movie") || assetLower.includes("trailer")) return 0;
        const areaScore = Math.min(900, rect.width * rect.height / 900);
        const topBias = Math.max(0, 260 - Math.abs(rect.top)) / 2;
        const heroBias = assetLower.includes("library_hero") || assetLower.includes("/clientassets/libraryhero/") || classText.includes("hero")
            ? 500
            : assetLower.includes("/clientassets/libraryheroblur/")
                ? 120
                : 0;
        const customHeroBias = assetLower.includes("/customimages/") && assetLower.includes("_hero") ? 700 : 0;
        const backgroundBias = classText.includes("background") || assetLower.includes("page_bg") ? 180 : 0;
        const smallMediaPenalty = element.tagName === "IMG" && rect.height < window.innerHeight * 0.32 ? 350 : 0;
        const offscreenPenalty = Math.max(0, Math.abs(rect.left) - 4) * 4 + Math.max(0, Math.abs(rect.top) - 8) * 4;
        return areaScore + topBias + heroBias + customHeroBias + backgroundBias - smallMediaPenalty - offscreenPenalty;
    };
    function findHeroCandidate(preferredAppId = detectLocationAppId(), within) {
        const selector = [
            "[style*='steam/apps']", "[style*='store_item_assets']", "[style*='/assets/']", "[style*='/clientassets/']", "[style*='/customimages/']", "[style*='library_hero']",
            "img[src*='steam/apps']", "img[src*='store_item_assets']", "img[src*='/assets/']", "img[src*='/clientassets/']", "img[src*='/customimages/']", "img[src*='library_hero']", "a[href*='/app/']"
        ].join(",");
        // Only elements inside `within` can win, so do not read the styles of the rest of the page.
        const nodes = (within
            ? Array.from(document.querySelectorAll(within)).flatMap((root) =>
                [...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector)])
            : Array.from(document.querySelectorAll(selector))).slice(0, 900);
        let best;
        for (const node of nodes) {
            const assetText = getElementAssetText(node);
            const appId = extractAppIdFromText(assetText);
            if (!appId || (preferredAppId && appId !== preferredAppId)) continue;
            const target = node.tagName === "IMG" ? node.parentElement : node;
            if (!(target instanceof HTMLElement) || (within && !target.closest?.(within))) continue;
            const score = scoreHeroElement(target, assetText);
            if (score > 0 && (!best || score > best.score)) best = { appId, element: target, score, assetText };
        }
        return best;
    }
    function findGameLogo(appId, hero) {
        const heroRect = hero.getBoundingClientRect();
        const nativePrefix = `/assets/${appId}/`;
        const clientLogoPrefix = `/clientassets/librarylogo/${appId}/`;
        const customPrefix = `/customimages/${appId}_logo.`;
        const logos = document.querySelectorAll(`img[src*="${nativePrefix}"],img[src*="${clientLogoPrefix}"],img[src*="${customPrefix}"]`);
        for (const logo of logos) {
            const source = logo.getAttribute("src");
            if (!source) continue;
            let asset;
            try { asset = new URL(source, window.location.href); } catch { continue; }
            if (asset.origin !== window.location.origin) continue;
            const path = asset.pathname.toLowerCase();
            const nativeLogo = (path.startsWith(nativePrefix) &&
                /\/(?:library_)?logo\.(?:png|jpe?g|webp)$/.test(path)) ||
                path.startsWith(clientLogoPrefix);
            const customLogo = path.startsWith(customPrefix) &&
                /^(?:png|jpe?g|webp)$/.test(path.slice(customPrefix.length));
            if (!nativeLogo && !customLogo) continue;
            const rect = logo.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.right <= heroRect.left ||
                rect.left >= heroRect.right || rect.bottom <= heroRect.top || rect.top >= heroRect.bottom) continue;
            return logo;
        }
        return undefined;
    }
    function otherTrailerPluginActive() {
        return Boolean(document.getElementById("trailerhero-style") ||
            document.querySelector(".trailerhero-video") ||
            document.getElementById("decky-trailerhero-style") ||
            document.querySelector(".decky-trailerhero-video"));
    }
    function isProbablyGameDetailsPage() {
        if (!document.body) return false;
        const routeText = activeRouteText();
        const routeAppId = getGameDetailsRouteAppId(routeText);
        if (!routeAppId || activeIdentity?.view !== "detail" || activeIdentity.pageAppId !== routeAppId) return false;
        const hero = findHeroCandidate(routeAppId);
        return Boolean(hero && hero.appId === routeAppId);
    }
    const normalizeActionText = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    function isLaunchActionElement(target) {
        if (!(target instanceof HTMLElement)) return false;
        let playButtonClass;
        let appActionButtonClass;
        const candidates = [window];
        try { candidates.push(window.opener); } catch { }
        try { if (window.parent !== window) candidates.push(window.parent); } catch { }
        for (const candidate of candidates) {
            try {
                const translated = candidate?.__DECKY_METADATA_NATIVE_CLASSES__;
                const playButton = candidate?.DFL?.appActionButtonClasses?.PlayButton;
                const appActionButton = candidate?.DFL?.basicAppDetailsSectionStylerClasses?.AppActionButton;
                if (!playButtonClass) {
                    if (typeof playButton === "string" && playButton) playButtonClass = playButton;
                    else if (typeof translated?.playButton === "string" && translated.playButton) playButtonClass = translated.playButton;
                }
                if (!appActionButtonClass) {
                    if (typeof appActionButton === "string" && appActionButton) appActionButtonClass = appActionButton;
                    else if (typeof translated?.appActionButton === "string" && translated.appActionButton) appActionButtonClass = translated.appActionButton;
                }
            } catch { }
        }
        const escape = (value) => typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(value) : /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) ? value : "";
        const nativeSelector = [playButtonClass, appActionButtonClass]
            .map((value) => typeof value === "string" ? escape(value) : "")
            .filter(Boolean).map((value) => `.${value}`).join(", ");
        const control = target.closest(nativeSelector || "button, a, [role='button'], [tabindex], [class*='Button'], [class*='button']");
        if (!control) return false;
        const rect = control.getBoundingClientRect();
        if (rect.width < 44 || rect.height < 28 || rect.bottom < 0 || rect.top > window.innerHeight) return false;
        if (nativeSelector) return true;
        const text = normalizeActionText([control.innerText, control.textContent, control.getAttribute("aria-label"), control.getAttribute("title")].filter(Boolean).join(" "));
        return /\b(play|launch|install|resume|update|stream|gioca|avvia|installa|riprendi|aggiorna|jouer|lancer|installer|reprendre|jugar|iniciar|instalar|reanudar|actualizar|jogar|continuar|spielen|installieren|fortsetzen)\b/.test(text) || ["开始游戏", "开始", "安装", "继续", "更新", "プレイ", "起動", "インストール", "再開"].some((word) => text.includes(word));
    }
    const detectGameTitle = (appId) => {
        try {
            const overview = window.appStore?.GetAppOverviewByAppID?.(appId);
            return String(overview?.display_name || overview?.name || overview?.strDisplayName || "");
        }
        catch { return ""; }
    };
    function readPlaybackDisplaySize(hostWindow) {
        const dpr = Number.isFinite(hostWindow.devicePixelRatio) && hostWindow.devicePixelRatio > 0
            ? hostWindow.devicePixelRatio : 1;
        const valid = (width, height) => Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0;
        const screen = hostWindow.screen;
        const width = valid(screen?.width, screen?.height) ? screen.width : hostWindow.innerWidth;
        const height = valid(screen?.width, screen?.height) ? screen.height : hostWindow.innerHeight;
        if (!valid(width, height)) return null;
        return { width: Math.round(width * dpr), height: Math.round(height * dpr) };
    }
    function resolveQualityTarget(quality, displaySize) {
        return typeof quality === "number" && [720, 1080, 1440, 2160].includes(quality)
            ? quality : displaySize ? Math.min(2160, displaySize.height) : 720;
    }
    function createStyle() {
        return `
      .${targetClass}{position:relative!important;overflow:hidden!important;isolation:isolate!important}
      .${videoClass}{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:cover!important;pointer-events:none!important;opacity:0!important;transform:scale(1.015)!important;transition:opacity ${audioFadeDurationMs}ms linear,transform 7000ms ease!important;z-index:1!important;background:#000!important}
      .${videoClass}.${visibleClass}{opacity:1!important;transform:scale(1.04)!important}
      .${homeTargetClass}>.${videoClass}{transform:none!important;transition:opacity ${audioFadeDurationMs}ms linear!important}
      .${targetClass}.${readyClass}::after{content:"";position:absolute;inset:0;pointer-events:none;z-index:2;opacity:.38;background:linear-gradient(90deg,rgba(0,0,0,.7),rgba(0,0,0,.18) 48%,rgba(0,0,0,.52)),linear-gradient(0deg,rgba(0,0,0,.72),rgba(0,0,0,.04) 42%)}
      .${cleanViewClass} .${videoClass},.${cleanViewClass} .${videoClass}.${visibleClass}{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:contain!important;opacity:1!important;transform:none!important;transition:none!important}
      img.${logoHiddenClass}{opacity:0!important}
    `;
    }
    class AdaptiveSession {
        constructor(video, presentation, candidate) {
            this.video = video;
            this.presentation = presentation;
            this.candidate = candidate;
            this.requests = new Set();
            this.operation = Promise.resolve();
            this.generation = 0;
            this.pendingPump = false;
            this.starting = true;
            this.disposed = false;
            this.failed = false;
            this.handlers = [];
        }
        assertCurrent() {
            if (this.disposed || !this.candidate.isCurrent()) {
                const error = new Error("Trailer request changed");
                error.name = "AbortError";
                throw error;
            }
        }
        waitFor(target, eventName, timeoutMs, action) {
            return new Promise((resolve, reject) => {
                const signal = this.candidate.controller.signal;
                let timer;
                const cleanup = () => {
                    target.removeEventListener(eventName, done);
                    target.removeEventListener("error", failed);
                    signal.removeEventListener("abort", cancelled);
                    window.clearTimeout(timer);
                };
                const done = () => { cleanup(); resolve(); };
                const failed = () => { cleanup(); reject(new Error(`${eventName} failed`)); };
                const cancelled = () => {
                    cleanup();
                    const error = new Error("Trailer request stopped");
                    error.name = "AbortError";
                    reject(error);
                };
                if (signal.aborted || this.disposed) { cancelled(); return; }
                target.addEventListener(eventName, done);
                target.addEventListener("error", failed);
                signal.addEventListener("abort", cancelled, { once: true });
                timer = window.setTimeout(() => {
                    cleanup();
                    reject(new Error(`${eventName} timed out`));
                }, timeoutMs);
                if (action) {
                    try { action(); } catch (error) { cleanup(); reject(error); }
                }
            });
        }
        async fetchBytes(url, generation, segment = false) {
            this.assertCurrent();
            const requestUrl = safeMediaUrl(url);
            if (!requestUrl) throw new Error("Steam media URL is not safe HTTPS");
            const controller = new AbortController();
            const request = { controller, generation, segment };
            this.requests.add(request);
            const cancel = () => controller.abort();
            this.candidate.controller.signal.addEventListener("abort", cancel, { once: true });
            const timeout = window.setTimeout(() => controller.abort(), 12000);
            try {
                const response = await fetch(requestUrl, { signal: controller.signal, cache: "default", redirect: "error" });
                validateResponseUrl(response, requestUrl);
                if (!response.ok) throw new Error(`HTTP ${response.status}: ${requestUrl}`);
                const data = await readBoundedBody(response, segment ? MAX_SEGMENT_BYTES : MAX_INIT_BYTES, false);
                this.assertCurrent();
                if (segment && generation !== this.generation) {
                    const error = new Error("Obsolete seek request");
                    error.name = "AbortError";
                    throw error;
                }
                return data;
            }
            finally {
                window.clearTimeout(timeout);
                this.candidate.controller.signal.removeEventListener("abort", cancel);
                this.requests.delete(request);
            }
        }
        async mutate(buffer, action) {
            const previous = this.operation;
            let release;
            this.operation = new Promise((resolve) => { release = resolve; });
            await previous;
            try {
                this.assertCurrent();
                await this.waitFor(buffer, "updateend", 12000, action);
            }
            finally { release(); }
        }
        async start() {
            try {
                this.assertCurrent();
                if (!Number.isFinite(this.presentation.duration) || this.presentation.duration <= 0 ||
                    !this.presentation.tracks.length || this.presentation.tracks.some((track) =>
                        !track.initUrl || !track.segments.length || track.segments.some((segment) =>
                            !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.end <= segment.start))) {
                    throw new Error("Invalid adaptive presentation");
                }
                this.mediaSource = new MediaSource();
                this.objectUrl = URL.createObjectURL(this.mediaSource);
                const opened = this.waitFor(this.mediaSource, "sourceopen", 12000);
                this.video.loop = false;
                this.video.src = this.objectUrl;
                this.video.load();
                await opened;
                this.assertCurrent();
                // CEF rejects a second SourceBuffer if any init data was appended
                // before it was allocated. Allocate every track synchronously.
                this.tracks = this.presentation.tracks.map((track) => {
                    const buffer = this.mediaSource.addSourceBuffer(track.mimeType);
                    buffer.mode = "segments";
                    const timestampOffset = Number(track.timestampOffset ?? 0);
                    if (!Number.isFinite(timestampOffset)) throw new Error("Invalid media timestamp offset");
                    buffer.timestampOffset = timestampOffset;
                    return { track, buffer, appended: new Set(),
                        pinned: new Set(track.segments.flatMap((segment, index) => segment.start < 8 ? [index] : [])) };
                });
                this.mediaSource.duration = this.presentation.duration;
                for (const state of this.tracks) {
                    const data = await this.fetchBytes(state.track.initUrl);
                    this.assertCurrent();
                    await this.mutate(state.buffer, () => state.buffer.appendBuffer(data));
                }
                await this.pumpWindow(this.generation, true);
                this.assertCurrent();
                this.starting = false;
                const listen = (target, name, handler) => {
                    target.addEventListener(name, handler);
                    this.handlers.push([target, name, handler]);
                };
                listen(this.video, "timeupdate", () => this.requestPump());
                listen(this.video, "waiting", () => this.requestPump());
                listen(this.video, "play", () => this.requestPump());
                listen(this.video, "seeking", () => this.seek(this.video.currentTime));
                listen(this.video, "ended", () => {
                    if (this.disposed) return;
                    this.video.currentTime = 0;
                    this.seek(0);
                    this.video.play().catch(() => undefined);
                });
                this.pumpTimer = window.setInterval(() => this.requestPump(), 700);
                if (this.pendingPump) this.requestPump();
            }
            catch (error) {
                this.fail(error);
                throw error;
            }
        }
        seek(_time) {
            if (this.disposed) return;
            this.generation++;
            for (const request of this.requests) if (request.segment) request.controller.abort();
            this.requestPump();
        }
        requestPump() {
            if (this.disposed) return;
            this.pendingPump = true;
            if (this.starting || this.pumping) return;
            this.pumping = true;
            void (async () => {
                do {
                    this.pendingPump = false;
                    await this.pumpWindow(this.generation, false);
                } while (this.pendingPump && !this.disposed);
            })().catch((error) => this.fail(error)).finally(() => {
                this.pumping = false;
                if (this.pendingPump && !this.disposed) this.requestPump();
            });
        }
        async pumpWindow(generation, priming) {
            this.assertCurrent();
            const time = Math.min(this.presentation.duration, Math.max(0, Number(this.video.currentTime) || 0));
            const from = Math.max(0, time - 6);
            const until = Math.min(this.presentation.duration, time + 12);
            for (const state of this.tracks) {
                if (generation !== this.generation) return;
                const segments = state.track.segments;
                const wanted = new Set(state.pinned);
                segments.forEach((segment, index) => {
                    if (segment.start < until && segment.end > from) wanted.add(index);
                });
                let removeStart, removeEnd;
                const flushRemoval = async () => {
                    if (removeStart === undefined) return;
                    const start = removeStart, end = removeEnd;
                    removeStart = removeEnd = undefined;
                    await this.mutate(state.buffer, () => state.buffer.remove(start, end));
                };
                for (const index of [...state.appended].sort((a, b) => a - b)) {
                    if (generation !== this.generation) return;
                    if (wanted.has(index)) { await flushRemoval(); continue; }
                    const segment = segments[index];
                    if (removeStart === undefined) removeStart = segment.start;
                    else if (segment.start > removeEnd + 0.0001) {
                        await flushRemoval();
                        removeStart = segment.start;
                    }
                    removeEnd = segment.end;
                    state.appended.delete(index);
                }
                await flushRemoval();
                if (!priming && this.video.paused) continue;
                for (const index of [...wanted].sort((a, b) => a - b)) {
                    if (generation !== this.generation) return;
                    if (state.appended.has(index)) continue;
                    const segment = segments[index];
                    let data;
                    try { data = await this.fetchBytes(segment.url, generation, true); }
                    catch (error) {
                        if (generation !== this.generation && !this.disposed) return;
                        throw error;
                    }
                    if (generation !== this.generation) return;
                    this.assertCurrent();
                    await this.mutate(state.buffer, () => state.buffer.appendBuffer(data));
                    state.appended.add(index);
                }
            }
            if (generation === this.generation && !this.video.seeking &&
                this.mediaSource.readyState === "open" &&
                this.tracks.every(({ track, appended }) => appended.has(track.segments.length - 1)) &&
                this.tracks.every(({ buffer }) => !buffer.updating)) {
                this.mediaSource.endOfStream();
            }
        }
        fail(error) {
            if (this.failed || this.disposed || !this.candidate.isCurrent()) return;
            this.failed = true;
            this.candidate.onFailure(error);
        }
        dispose() {
            if (this.disposed) return;
            this.disposed = true;
            this.candidate.controller.abort();
            for (const request of this.requests) request.controller.abort();
            if (this.pumpTimer) window.clearInterval(this.pumpTimer);
            for (const [target, name, handler] of this.handlers) target.removeEventListener(name, handler);
            this.handlers.length = 0;
            this.video.pause();
            this.video.removeAttribute("src");
            this.video.load();
            if (this.mediaSource?.readyState === "open") {
                for (const { buffer } of this.tracks ?? []) {
                    try { if (!buffer.updating) this.mediaSource.removeSourceBuffer(buffer); } catch { }
                }
            }
            if (this.objectUrl) {
                URL.revokeObjectURL(this.objectUrl);
                this.objectUrl = undefined;
            }
            this.video.remove();
        }
    }
    class Runtime {
        constructor(initialSettings, runtimeOwnerId, revision, initialIgnFallback = activeIgnFallback) {
            this.product = "decky-metadata-trailer";
            this.version = runtimeVersion;
            this.ownerId = runtimeOwnerId || "";
            this.settingsRevision = Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
            this.identity = activeIdentity;
            this.settings = normalizeSettings(initialSettings);
            this.ignFallback = normalizeIgnFallback(initialIgnFallback);
            this.needsIgnFallback = false;
            this.steamUnavailable = false;
            this.status = rt(this.settings.enabled ? "waitingGamePage" : "disabled");
            this.requestToken = 0;
            this.trailerCache = new Map();
            this.resumeAttemptCandidate = undefined;
            this.displaySize = readPlaybackDisplaySize(window);
            this.targetHeight = resolveQualityTarget(this.settings.quality, this.displaySize);
            this.trailerAudioEnabled = this.settings.audioEnabled;
            this.lastSecondaryPressAt = -Infinity;
            this.homeInputMode = document.activeElement?.classList?.contains("gpfocus") ? "controller" : "pointer";
            const homeRevision = findOwnerRecord()?.homeSelectionRevision;
            this.homeSelectionRevision = Number.isSafeInteger(homeRevision) && homeRevision >= 0 ? homeRevision : 0;
            this.homeFocusTask = () => {
                this.refreshHomeSelection();
            };
            this.handleHomeFocus = () => queueMicrotask(this.homeFocusTask);
            this.handleHomePointerMove = (event) => {
                if (!event.isTrusted || !this.homeMonitoring) return;
                if (this.homePointerX === event.clientX && this.homePointerY === event.clientY) return;
                this.homePointerX = event.clientX;
                this.homePointerY = event.clientY;
                this.homeInputMode = "pointer";
                this.homePointerCard = event.target?.closest?.("[data-id]");
                this.refreshHomeSelection();
            };
            this.handleHomePointerOut = (event) => {
                if (this.homeInputMode !== "pointer") return;
                const card = event.relatedTarget?.closest?.("[data-id]");
                if (card === this.homePointerCard) return;
                this.homePointerCard = card;
                this.refreshHomeSelection();
            };
            this.handleHomeKeyDown = (event) => {
                if (homeNavigationKeys[event.key] !== true) return;
                this.homeInputMode = "controller";
                queueMicrotask(this.homeFocusTask);
            };
            this.handleHomeGamepadInput = () => {
                this.homeInputMode = "controller";
                queueMicrotask(this.homeFocusTask);
            };
            this.scanQueued = false;
            this.pendingMutations = [];
            this.launchHeld = false;
            this.statusBackdrop = undefined;
            this.rootRouteKey = readRootRouteKey();
            this.handleResize = () => {
                if (this.destroyed || !this.settings.enabled) return;
                const target = this.currentTarget ?? this.statusBackdrop?.target;
                if (target) {
                    this.restoreStatusBackdrop();
                    this.syncStatusBackdrop(target);
                }
                this.queueScan();
            };
            this.handleRouteChange = () => {
                if (this.destroyed || !this.settings.enabled) return;
                if (this.cleanViewingOverlay && (this.steamSideMenuVisible() ||
                    activeRouteText().toLowerCase().includes("#quickaccess"))) this.exitCleanViewing();
                if (this.checkRootRoute()) void this.scan();
            };
            this.handleVisibilityChange = () => {
                if (this.destroyed || !this.settings.enabled) return;
                this.failedVisit = undefined;
                if (document.hidden) {
                    this.pageEnteredAt = undefined;
                    this.setHomeSelection(undefined, undefined);
                    this.cleanupVideo(true);
                }
                else {
                    this.launchHeld = false;
                    this.pageEnteredAt = undefined;
                    void this.scan();
                }
            };
            this.handleLaunchIntent = (event) => {
                if (this.destroyed || !this.settings.enabled) return;
                this.stopTrailerForLaunch(event.target);
            };
            this.handleLaunchKeyDown = (event) => {
                if (this.destroyed || !this.settings.enabled) return;
                if (this.cleanViewingOverlay && (event.key === "Escape" || event.key === "Backspace")) {
                    this.exitCleanViewing();
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    return;
                }
                if (event.key === "Enter" || event.key === " ") this.stopTrailerForLaunch(event.target ?? document.activeElement);
            };
            this.steamSideMenuVisible = () => {
                try {
                    const store = window.opener?.SteamUIStore?.m_WindowStore ??
                        window.SteamUIStore?.m_WindowStore;
                    return store?.GamepadUIMainWindowInstance?.m_MenuStore?.IsAnySideMenuVisible?.() === true;
                }
                catch { return false; }
            };
            this.handleGamepadButtonDown = (event) => {
                if (this.destroyed || !this.settings.enabled) return;
                const button = Number(event?.detail?.button);
                if (event?.detail?.is_repeat || this.steamSideMenuVisible()) return;
                const editable = (element) => element instanceof HTMLElement && Boolean(
                    element.closest("input,textarea,select,[contenteditable],[role='dialog'],[role='menu']")
                );
                if (editable(event.target) || editable(document.activeElement)) return;
                const overlayVisible = Array.from(document.querySelectorAll("[role='dialog'],[role='menu']"))
                    .some((element) => {
                        if (!(element instanceof HTMLElement) || element.hidden ||
                            element.getAttribute("aria-hidden") === "true") return false;
                        const rect = element.getBoundingClientRect();
                        const style = getComputedStyle(element);
                        return rect.width > 0 && rect.height > 0 && style.display !== "none" &&
                            style.visibility !== "hidden";
                    });
                if (overlayVisible) return;
                let handled = false;
                if (button === 4) handled = this.toggleCleanViewing();
                else if (button === 2 && this.cleanViewingOverlay) {
                    this.exitCleanViewing();
                    handled = true;
                }
                else if (button === 3 && Date.now() - this.lastSecondaryPressAt >= 350 &&
                    this.toggleTrailerAudio()) {
                    this.lastSecondaryPressAt = Date.now();
                    handled = true;
                }
                if (!handled) return;
                event.preventDefault?.();
                event.stopPropagation?.();
                event.stopImmediatePropagation?.();
            };
        }
        resolveHomeStyles() {
            if (this.homeStyles) return this.homeStyles;
            const predicate = (module) => typeof module?.RecentGamesContainer === "string" &&
                (typeof module?.RecentGamesBackgroundImages === "string" ||
                    typeof module?.RecentGamesBackgroundContainer === "string") ? module : undefined;
            for (const candidate of [window.opener, window, window.parent]) {
                try {
                    const styles = candidate?.DFL?.findModuleChild?.(predicate);
                    const translated = candidate?.__DECKY_METADATA_NATIVE_CLASSES__;
                    const rawContainer = styles?.RecentGamesContainer || translated?.recentGamesContainer;
                    const rawBackground = styles?.RecentGamesBackgroundImages || translated?.recentGamesBackgroundImages;
                    const rawBackgroundFallback = styles?.RecentGamesBackgroundContainer || translated?.recentGamesBackgroundContainer;
                    if (!rawContainer || (!rawBackground && !rawBackgroundFallback)) continue;
                    const escape = (value) => typeof CSS !== "undefined" && typeof CSS.escape === "function"
                        ? CSS.escape(value) : /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) ? value : "";
                    const container = escape(rawContainer);
                    const backgrounds = [rawBackground, rawBackgroundFallback]
                        .map((value) => value ? escape(value) : "")
                        .filter(Boolean)
                        .map((value) => `.${value}`);
                    if (!container || !backgrounds.length) continue;
                    this.homeStyles = { container: `.${container}`, backgrounds };
                    return this.homeStyles;
                } catch { }
            }
            return undefined;
        }
        isHomeRoute() {
            return /^\/library\/home$/i.test(readRootRouteKey());
        }
        getHomeCardAppId(card) {
            const styles = this.resolveHomeStyles();
            if (!styles || !card?.isConnected || !card.closest?.(styles.container) ||
                !card.querySelector?.("[role='link']")) return undefined;
            return coerceAppId(card.getAttribute("data-id"));
        }
        refreshHomeSelection() {
            if (!this.homeMonitoring || this.destroyed) return;
            const owner = findOwnerRecord();
            if (!this.settings.enabled || !this.settings.homeEnabled || owner?.active !== true ||
                owner.ownerId !== this.ownerId || owner.settings?.enabled !== true ||
                owner.settings?.homeEnabled !== true || !this.isHomeRoute() || document.hidden ||
                document.hasFocus?.() === false || this.steamSideMenuVisible() || this.launchHeld ||
                document.activeElement?.closest?.("input,textarea,select,[contenteditable],[role='dialog'],[role='menu']")) {
                this.setHomeSelection(undefined, undefined);
                return;
            }
            let card;
            if (this.homeInputMode === "pointer") {
                card = this.homePointerCard;
            } else if (document.activeElement?.classList?.contains("gpfocus")) {
                card = document.activeElement.closest?.("[data-id]");
            }
            this.setHomeSelection(this.getHomeCardAppId(card), card);
        }
        setHomeSelection(appId, card) {
            card = appId ? card : undefined;
            if (this.homeAppId === appId && this.homeCard === card) return;
            this.homeAppId = appId;
            this.homeCard = card;
            this.homeSelectionRevision += 1;
            this.homeEnteredAt = Date.now();
            this.steamUnavailable = false;
            this.needsIgnFallback = false;
            this.failedVisit = undefined;
            this.cleanupVideo(true);
            const target = findOwnerWindow();
            const owner = target?.__deckyMetadataTrailerOwner;
            if (owner?.ownerId !== this.ownerId || owner.active !== true) return;
            const detail = { ownerId: this.ownerId, settingsRevision: owner.settingsRevision,
                appId: appId ?? null, selectionRevision: this.homeSelectionRevision, enteredAt: this.homeEnteredAt };
            try { target.dispatchEvent(new target.CustomEvent(homeSelectionEvent, { detail })); } catch { }
        }
        startHomeTracking() {
            if (this.homeMonitoring || !this.monitoring || !this.settings.homeEnabled) return;
            this.homeMonitoring = true;
            const styles = this.resolveHomeStyles();
            this.homePointerCard = styles
                ? document.querySelector(`${styles.container} [data-id]:hover`) ?? undefined : undefined;
            this.homeInputMode = this.homePointerCard && !document.activeElement?.classList?.contains("gpfocus")
                ? "pointer" : "controller";
            document.addEventListener("pointermove", this.handleHomePointerMove, true);
            document.addEventListener("pointerout", this.handleHomePointerOut, true);
            document.addEventListener("focusin", this.handleHomeFocus, true);
            document.addEventListener("focusout", this.handleHomeFocus, true);
            document.addEventListener("keydown", this.handleHomeKeyDown, true);
            document.addEventListener("vgp_onbuttondown", this.handleHomeGamepadInput, true);
            window.addEventListener("blur", this.handleHomeFocus);
            this.refreshHomeSelection();
        }
        stopHomeTracking() {
            this.homeMonitoring = false;
            document.removeEventListener("pointermove", this.handleHomePointerMove, true);
            document.removeEventListener("pointerout", this.handleHomePointerOut, true);
            document.removeEventListener("focusin", this.handleHomeFocus, true);
            document.removeEventListener("focusout", this.handleHomeFocus, true);
            document.removeEventListener("keydown", this.handleHomeKeyDown, true);
            document.removeEventListener("vgp_onbuttondown", this.handleHomeGamepadInput, true);
            window.removeEventListener("blur", this.handleHomeFocus);
            this.homePointerCard = undefined;
            this.homePointerX = undefined;
            this.homePointerY = undefined;
            this.setHomeSelection(undefined, undefined);
        }
        homeIdentityIsCurrent() {
            const owner = findOwnerRecord();
            return this.settings.homeEnabled && owner?.settings?.enabled === true &&
                owner.settings.homeEnabled === true && this.isHomeRoute() && !document.hidden &&
                document.hasFocus?.() !== false && !this.steamSideMenuVisible() &&
                this.identity?.view === "home" && this.homeAppId === this.identity.pageAppId &&
                this.homeSelectionRevision === this.identity.selectionRevision && this.homeCard?.isConnected;
        }
        findHomeBackground() {
            const styles = this.resolveHomeStyles();
            if (!styles) return undefined;
            const container = this.homeCard?.closest?.(styles.container);
            let element;
            for (const selector of styles.backgrounds) {
                const candidate = container?.querySelector?.(selector);
                if (candidate?.isConnected) {
                    element = candidate;
                    break;
                }
            }
            if (!element) return undefined;
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 ? { appId: this.homeAppId, element } : undefined;
        }
        reservedBandHeight(target) {
            const style = getComputedStyle(target);
            if (style.getPropertyValue?.("--sdh-status-band-reserved") !== "1" ||
                !style.getPropertyValue("--CGV-image-height")) return 0;
            const value = Number.parseFloat(style.getPropertyValue("--sdh-status-band-height") || "30");
            return Number.isFinite(value) ? Math.max(0, value) : 0;
        }
        reserveThemeBand(target, height) {
            const style = getComputedStyle(target);
            if (style.getPropertyValue?.("--sdh-status-band-reserved") !== "1" ||
                !style.getPropertyValue("--CGV-image-height") || !nativeBackgroundClass) return;
            const background = target.closest?.("." + nativeBackgroundClass);
            if (!background) return;
            if (this.reservationBackground !== background) this.releaseThemeBand();
            const host = background.ownerDocument?.defaultView ?? window;
            const reservations = host.__sdhStatusBandReservations ??= new WeakMap();
            let reservation = reservations.get(background);
            if (!reservation) {
                reservation = {
                    original: background.style.getPropertyValue("--sdh-status-band-height"),
                    priority: background.style.getPropertyPriority("--sdh-status-band-height"),
                    owner: this
                };
                reservations.set(background, reservation);
            }
            reservation.owner = this;
            this.reservationBackground = background;
            const value = height + "px";
            if (background.style.getPropertyValue("--sdh-status-band-height") !== value ||
                background.style.getPropertyPriority("--sdh-status-band-height") !== "") {
                background.style.setProperty("--sdh-status-band-height", value);
            }
        }
        releaseThemeBand() {
            const background = this.reservationBackground;
            this.reservationBackground = undefined;
            if (!background) return;
            const host = background.ownerDocument?.defaultView ?? window;
            const reservations = host.__sdhStatusBandReservations;
            const reservation = reservations?.get(background);
            if (reservation?.owner !== this) return;
            if (reservation.original) background.style.setProperty("--sdh-status-band-height", reservation.original, reservation.priority);
            else background.style.removeProperty("--sdh-status-band-height");
            reservations.delete(background);
        }
        restoreStatusBackdrop() {
            const backdrop = this.statusBackdrop;
            if (!backdrop) return;
            this.statusBackdrop = undefined;
            backdrop.target.style.setProperty("height", backdrop.inlineHeight, backdrop.priority);
        }
        statusBandLayoutHeight(element, hero, edge) {
            if (!isStatusBand(element) || !element.textContent?.trim()) return 0;
            const band = element.getBoundingClientRect();
            if (element.offsetHeight <= 0 || Math.abs(band.top - edge) > 1 ||
                Math.abs(band.width - hero.width) > 2) return 0;
            const style = getComputedStyle(element);
            const ownSuppression = element.getAttribute?.("data-sdh-ludusavi-paint-suppressed") === "true";
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
                (style.opacity !== undefined && Number(style.opacity) <= 0 && !ownSuppression) ||
                style.position === "absolute" || style.position === "fixed" || style.position === "sticky") return 0;
            return element.offsetHeight;
        }
        syncStatusBackdrop(target) {
            if (this.statusBackdrop?.target !== target) this.restoreStatusBackdrop();
            if (!target?.style || typeof document.elementFromPoint !== "function") return;
            // Without a band there is nothing to measure, and measuring makes Steam lay out the entering page again.
            if (!this.statusBackdrop && !this.reservationBackground && !document.querySelector(statusBandSelector())) return;
            const layoutHeight = target.offsetHeight;
            if (layoutHeight <= 0) {
                this.restoreStatusBackdrop();
                return;
            }
            const hero = target.getBoundingClientRect();
            // Steam scales the page on entry; only hit-testing uses screen heights.
            const scaleY = hero.height / layoutHeight;
            const naturalHeight = this.statusBackdrop?.naturalHeight ?? layoutHeight - this.reservedBandHeight(target);
            const edge = hero.top + naturalHeight * scaleY;
            const hit = document.elementFromPoint(hero.left + hero.width / 2, edge + 4);
            let element = hit;
            let bandHeight = 0;
            let reservationHeight = 0;
            let hasStatusBand = false;
            while (element && element !== document.body) {
                if (isStatusBand(element)) hasStatusBand = true;
                const height = this.statusBandLayoutHeight(element, hero, edge);
                if (height) {
                    reservationHeight = height;
                    if (isPaintedStatusBand(element, target)) {
                        bandHeight = height;
                        break;
                    }
                }
                element = element.parentElement;
            }
            if (!reservationHeight) {
                // Occlusion must not change layout; on-page cover still blocks paint.
                isStatusBand(target);
                const selector = '[data-sdh-ludusavi-status-row="true"]' +
                    (nativeStatusRowClass ? ",." + nativeStatusRowClass : "");
                for (const row of document.querySelectorAll(selector)) {
                    hasStatusBand = true;
                    reservationHeight = this.statusBandLayoutHeight(row, hero, edge);
                    if (!reservationHeight) continue;
                    // Steam's outgoing page covers the entering one for its first frames; that cover is not occlusion.
                    let page = row.parentElement;
                    while (page && !page.contains(target)) page = page.parentElement;
                    if (hit && page && !page.contains(hit) && isPaintedStatusBand(row, target)) bandHeight = reservationHeight;
                    break;
                }
            }
            if (!bandHeight) {
                this.restoreStatusBackdrop();
                if (hasStatusBand) this.reserveThemeBand(target, reservationHeight);
                else this.releaseThemeBand();
                return;
            }
            this.reserveThemeBand(target, bandHeight);
            if (this.statusBackdrop?.bandHeight === bandHeight) return;
            if (this.statusBackdrop) {
                this.statusBackdrop.bandHeight = bandHeight;
            } else {
                this.statusBackdrop = {
                    target, naturalHeight, bandHeight,
                    inlineHeight: target.style.getPropertyValue("height"),
                    priority: target.style.getPropertyPriority("height")
                };
            }
            // Extend the clipped artwork and trailer, not Steam's play-section layout.
            target.style.setProperty("height", `${naturalHeight + bandHeight}px`, "important");
        }
        syncDetailBackdrop(target) {
            if (this.identity?.view !== "home") this.syncStatusBackdrop(target);
        }
        // The current detail route's hero; nothing when this runtime does not paint that route.
        routeHero(within) {
            if (!this.settings.enabled || !this.settings.detailEnabled || this.isHomeRoute()) return undefined;
            const appId = detectLocationAppId();
            const hero = appId ? findHeroCandidate(appId, within) : undefined;
            return hero && hero.appId === appId ? hero : undefined;
        }
        // cleanupVideo restores the inline height, so a band kept for this hero is detached and re-attached around it.
        // Route-derived: playback still needs identity, but the band must not wait for it, and a repeat scan writes nothing.
        syncRouteBackdrop(hero = this.routeHero()) {
            const keep = hero && this.statusBackdrop?.target === hero.element ? this.statusBackdrop : undefined;
            if (keep) this.statusBackdrop = undefined;
            this.cleanupVideo(true);
            if (keep) this.statusBackdrop = keep;
            if (hero) this.syncStatusBackdrop(hero.element);
        }
        // The queued scan lands after Steam's entry animation; size the art while the page is still entering.
        syncEarlyBackdrop() {
            const bands = statusBandSelector();
            if (!document.querySelector(bands)) return;
            const appId = detectLocationAppId();
            const now = Date.now();
            if (this.earlyBackdrop?.appId !== appId) this.earlyBackdrop = { appId, until: now + earlyBackdropMs };
            if (!appId || now > this.earlyBackdrop.until) return;
            // The same stops as scan(): a held launch, a hidden page, or TrailerHero owning the art.
            if (this.launchHeld || document.hidden || otherTrailerPluginActive()) return;
            // Steam's default page keeps its row below the Play bar. After one full look, wait until a row reaches the art.
            const seen = this.earlyBackdrop.hero;
            if (seen?.isConnected) {
                const edge = seen.getBoundingClientRect().bottom + 1;
                if (Array.from(document.querySelectorAll(bands)).every((band) => band.getBoundingClientRect().top > edge)) return;
            }
            // Library Home's background can show the same hero while it leaves; only the game page's header art counts.
            const hero = this.routeHero(nativeBackgroundClass && "." + nativeBackgroundClass);
            if (hero && this.statusBackdrop?.target !== hero.element) {
                this.earlyBackdrop.hero = hero.element;
                this.syncStatusBackdrop(hero.element);
            }
        }
        mount() {
            this.mounted = true;
            this.installStyle();
            this.cleanupVideo();
            this.startMonitoring();
            if (this.settings.enabled) void this.scan();
        }
        startMonitoring() {
            if (!this.mounted || this.monitoring || this.destroyed || !this.settings.enabled) return;
            this.monitoring = true;
            const generation = this.monitoringGeneration = (this.monitoringGeneration || 0) + 1;
            const isCurrent = () => this.monitoring && !this.destroyed && this.settings.enabled &&
                generation === this.monitoringGeneration;
            if (document.body) {
                this.observer = new MutationObserver((mutations) => {
                    if (!isCurrent()) return;
                    if (this.settings.homeEnabled && mutations.some((mutation) =>
                        mutation.type === "childList" || mutation.attributeName === "class")) this.refreshHomeSelection();
                    // Added nodes queue the scan at once. Attribute checks and the early art size read styles, so they
                    // wait for a new resize observation: it reports once after the next layout, before that is painted.
                    // It starts in a frame callback: from inside another observation the browser reports a loop error.
                    // Frames pause while a game covers Steam; a full list queues the scan instead of growing.
                    if (!this.scanQueued) {
                        this.pendingMutations.push(...mutations);
                        if (this.pendingMutations.length > 500 || mutations.some((mutation) => mutation.type === "childList" &&
                            this.shouldQueueScanForMutation(mutation))) {
                            this.pendingMutations.length = 0;
                            this.queueScan();
                        }
                    }
                    this.mutationFrame ??= window.requestAnimationFrame(() => {
                        this.mutationFrame = undefined;
                        this.afterLayout.observe(document.documentElement);
                    });
                });
                this.afterLayout = new window.ResizeObserver(() => {
                    this.afterLayout.disconnect();
                    const pending = this.pendingMutations.splice(0);
                    if (!isCurrent()) return;
                    if (!this.scanQueued && pending.some((mutation) =>
                        this.shouldQueueScanForMutation(mutation))) this.queueScan();
                    this.syncEarlyBackdrop();
                });
                this.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "src", "href", "class"] });
                if (document.head) {
                    this.themeObserver = new MutationObserver(() => { if (isCurrent()) this.handleResize(); });
                    this.themeObserver.observe(document.head, { childList: true, characterData: true, subtree: true, attributes: true });
                }
            }
            document.addEventListener("pointerdown", this.handleLaunchIntent, true);
            document.addEventListener("click", this.handleLaunchIntent, true);
            document.addEventListener("keydown", this.handleLaunchKeyDown, true);
            document.addEventListener("vgp_onbuttondown", this.handleGamepadButtonDown, true);
            this.routeWindows = [window];
            try {
                if (window.opener && new URL(window.opener.location.href).hostname === "steamloopback.host") {
                    this.routeWindows.push(window.opener);
                }
            }
            catch { }
            for (const routeWindow of this.routeWindows) {
                routeWindow.addEventListener("hashchange", this.handleRouteChange);
                routeWindow.addEventListener("popstate", this.handleRouteChange);
            }
            window.addEventListener("resize", this.handleResize);
            document.addEventListener("visibilitychange", this.handleVisibilityChange);
            this.scanTimer = window.setInterval(() => {
                if (isCurrent() && !document.hidden) void this.scan();
            }, routeScanIntervalMs);
            this.startHomeTracking();
        }
        update(nextSettings, revision = this.settingsRevision, nextIdentity = this.identity, nextFallback) {
            if (Number.isSafeInteger(revision) && revision < this.settingsRevision) return this.snapshot();
            const previous = this.settings;
            const previousIdentity = this.identity;
            const previousFallback = this.ignFallback;
            this.settings = normalizeSettings(nextSettings);
            this.settingsRevision = Number.isSafeInteger(revision) && revision >= 0 ? revision : this.settingsRevision;
            activeRevision = this.settingsRevision;
            this.identity = normalizeIdentity(nextIdentity);
            activeIdentity = this.identity;
            const identityChanged = previousIdentity?.view !== this.identity?.view ||
                previousIdentity?.pageAppId !== this.identity?.pageAppId ||
                previousIdentity?.sourceAppId !== this.identity?.sourceAppId ||
                previousIdentity?.selectionRevision !== this.identity?.selectionRevision;
            this.ignFallback = normalizeIgnFallback(arguments.length >= 4 ? nextFallback :
                identityChanged ? undefined : previousFallback);
            const fallbackChanged = (previousFallback === undefined) !== (this.ignFallback === undefined) ||
                (previousFallback === null) !== (this.ignFallback === null);
            if (identityChanged) {
                this.steamUnavailable = false;
                this.needsIgnFallback = false;
                this.failedVisit = undefined;
                this.pageEnteredAt = this.identity?.view === "home" ? this.identity.enteredAt : Date.now();
                this.syncRouteBackdrop();
            }
            if (fallbackChanged && !identityChanged) {
                this.failedVisit = undefined;
                this.needsIgnFallback = false;
                if (this.ignFallback === undefined) {
                    this.steamUnavailable = false;
                    this.syncRouteBackdrop();
                }
            }
            if (previous.audioEnabled !== this.settings.audioEnabled) this.setTrailerAudioEnabled(this.settings.audioEnabled, false);
            if (previous.hideLogoDuringTrailer !== this.settings.hideLogoDuringTrailer) this.syncLogoVisibility();
            if (!this.settings.enabled) {
                this.stopMonitoring();
                this.pageEnteredAt = undefined;
                this.cleanupVideo(true);
                this.releaseThemeBand();
                this.status = rt("disabled");
                return this.snapshot();
            }
            if (!previous.enabled) {
                this.startMonitoring();
                this.launchHeld = false;
                this.failedVisit = undefined;
                this.steamUnavailable = false;
                this.needsIgnFallback = false;
                this.pageEnteredAt = undefined;
            }
            if (this.settings.homeEnabled) this.startHomeTracking();
            else if (this.homeMonitoring) this.stopHomeTracking();
            const delayChanged = this.identity?.view === "home"
                ? previous.homeFadeInDelaySeconds !== this.settings.homeFadeInDelaySeconds
                : previous.detailFadeInDelaySeconds !== this.settings.detailFadeInDelaySeconds;
            if (delayChanged && this.currentVideo && this.currentTarget && this.activeCandidate) {
                this.scheduleTrailerReveal(this.activeCandidate, this.currentVideo, this.currentTarget);
            }
            this.refreshDisplayTarget();
            void this.scan();
            return this.snapshot();
        }
        refreshDisplayTarget() {
            this.displaySize = readPlaybackDisplaySize(window);
            const targetHeight = resolveQualityTarget(this.settings.quality, this.displaySize);
            if (this.targetHeight === targetHeight) return;
            this.targetHeight = targetHeight;
            this.failedVisit = undefined;
            this.steamUnavailable = false;
            this.needsIgnFallback = false;
            this.pageEnteredAt = Date.now();
            this.cleanupVideo(true);
        }
        checkRootRoute() {
            const key = readRootRouteKey();
            if (key === this.rootRouteKey) return false;
            this.rootRouteKey = key;
            this.launchHeld = false;
            this.steamUnavailable = false;
            this.needsIgnFallback = false;
            this.failedVisit = undefined;
            this.pageEnteredAt = undefined;
            this.cleanupVideo(true);
            return true;
        }
        snapshot() {
            const video = this.currentVideo;
            return {
                appId: this.currentAppId,
                sourceAppId: this.identity?.sourceAppId,
                status: this.status,
                trailerName: this.currentTrailerName,
                gameTitle: this.currentGameTitle,
                trailerAudioEnabled: this.trailerAudioEnabled,
                quality: this.settings.quality,
                displayWidth: this.displaySize?.width ?? null,
                displayHeight: this.displaySize?.height ?? null,
                targetHeight: this.targetHeight,
                needsIgnFallback: this.needsIgnFallback,
                // Still resolving or starting a source; bridge-only polling continues until this clears.
                pending: this.pendingRequestToken !== undefined ||
                    Boolean(video?.isConnected && !video.classList?.contains(visibleClass) &&
                        !this.failedVisit && !this.needsIgnFallback)
            };
        }
        destroy() {
            this.destroyed = true;
            this.stopMonitoring();
            this.cleanupVideo(true);
            this.releaseThemeBand();
            document.getElementById(styleId)?.remove();
        }
        stopMonitoring() {
            this.monitoring = false;
            this.stopHomeTracking();
            this.monitoringGeneration = (this.monitoringGeneration || 0) + 1;
            this.observer?.disconnect();
            this.themeObserver?.disconnect();
            this.observer = undefined;
            this.themeObserver = undefined;
            if (this.scanTimer) window.clearInterval(this.scanTimer);
            if (this.queuedScanTimer) window.clearTimeout(this.queuedScanTimer);
            if (this.mutationFrame !== undefined) window.cancelAnimationFrame(this.mutationFrame);
            this.mutationFrame = undefined;
            this.afterLayout?.disconnect();
            this.pendingMutations.length = 0;
            this.scanTimer = undefined;
            this.queuedScanTimer = undefined;
            this.scanQueued = false;
            for (const routeWindow of this.routeWindows ?? []) {
                routeWindow.removeEventListener("hashchange", this.handleRouteChange);
                routeWindow.removeEventListener("popstate", this.handleRouteChange);
            }
            this.routeWindows = [];
            window.removeEventListener("resize", this.handleResize);
            document.removeEventListener("pointerdown", this.handleLaunchIntent, true);
            document.removeEventListener("click", this.handleLaunchIntent, true);
            document.removeEventListener("keydown", this.handleLaunchKeyDown, true);
            document.removeEventListener("vgp_onbuttondown", this.handleGamepadButtonDown, true);
            document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        }
        installStyle() {
            let style = document.getElementById(styleId);
            if (!style) {
                style = document.createElement("style");
                style.id = styleId;
                document.head.appendChild(style);
            }
            style.textContent = createStyle();
        }
        shouldQueueScanForMutation(mutation) {
            const target = mutation.target instanceof HTMLElement ? mutation.target : undefined;
            if (target?.closest(`.${videoClass}`)) return false;
            if (mutation.type === "attributes" && target) {
                const assetText = getElementAssetText(target).toLowerCase();
                return assetText.includes("library_hero") || assetText.includes("libraryhero") || assetText.includes("/clientassets/") || assetText.includes("_hero") || assetText.includes("customimages");
            }
            return true;
        }
        stopTrailerForLaunch(target) {
            if (!this.currentAppId || !isLaunchActionElement(target)) return;
            this.launchHeld = true;
            this.pageEnteredAt = undefined;
            this.cleanupVideo(true);
            this.status = rt("stoppedForLaunch");
        }
        stopAudioFade() {
            if (this.audioFadeTimer) window.clearInterval(this.audioFadeTimer);
            this.audioFadeTimer = undefined;
        }
        applyCurrentMediaAudioState(fadeIn = false) {
            this.stopAudioFade();
            const video = this.currentVideo;
            if (!video) return;
            const audible = this.identity?.view !== "home" && this.trailerAudioEnabled &&
                this.currentMediaReady === true && video.classList.contains(visibleClass);
            video.volume = audible && !fadeIn ? 1 : 0;
            video.muted = !audible;
            video.defaultMuted = !audible;
            if (!audible || !fadeIn) return;
            const startedAt = Date.now();
            this.audioFadeTimer = window.setInterval(() => {
                if (this.currentVideo !== video || !video.isConnected) {
                    this.stopAudioFade();
                    return;
                }
                video.volume = Math.min(1, (Date.now() - startedAt) / audioFadeDurationMs);
                if (video.volume === 1) this.stopAudioFade();
            }, 50);
        }
        dispatchAudioChange() {
            const detail = { ownerId: this.ownerId, settingsRevision: this.settingsRevision, audioEnabled: this.trailerAudioEnabled };
            const targets = [window];
            try { if (window.opener && !targets.includes(window.opener)) targets.push(window.opener); } catch { }
            for (const target of targets) {
                try { target.dispatchEvent(new target.CustomEvent(audioChangeEvent, { detail })); } catch { }
            }
        }
        setTrailerAudioEnabled(enabled, notify = true) {
            if (typeof enabled !== "boolean") return false;
            const changed = this.trailerAudioEnabled !== enabled;
            this.trailerAudioEnabled = enabled;
            this.settings = { ...this.settings, audioEnabled: enabled };
            this.applyCurrentMediaAudioState();
            this.updateTrailerHints();
            if (notify && changed) this.dispatchAudioChange();
            return true;
        }
        toggleTrailerAudio() {
            if (!isProbablyGameDetailsPage() || !this.currentVideo?.isConnected || !this.currentVideo.classList.contains(visibleClass)) return false;
            return this.setTrailerAudioEnabled(!this.trailerAudioEnabled);
        }
        toggleCleanViewing() {
            if (this.cleanViewingOverlay) {
                this.exitCleanViewing();
                return true;
            }
            const video = this.currentVideo;
            if (!video?.isConnected || !video.classList.contains(visibleClass) ||
                !isProbablyGameDetailsPage() || !document.body) return false;
            const overlay = document.createElement("div");
            overlay.className = cleanViewClass;
            Object.assign(overlay.style, {
                position: "fixed", inset: "0", background: "#000", zIndex: "2147483646"
            });
            overlay.addEventListener("click", () => this.exitCleanViewing());
            document.body.appendChild(overlay);
            overlay.appendChild(video);
            this.cleanViewingOverlay = overlay;
            return true;
        }
        exitCleanViewing() {
            const overlay = this.cleanViewingOverlay;
            if (!overlay) return;
            this.cleanViewingOverlay = undefined;
            if (this.currentVideo?.parentElement === overlay && this.currentTarget?.isConnected) {
                this.currentTarget.insertBefore(this.currentVideo, this.currentTarget.firstChild);
            }
            overlay.remove();
        }
        removeTrailerHints() {
            document.getElementById(audioHintId)?.remove();
            document.getElementById(viewHintId)?.remove();
        }
        updateTrailerHints() {
            const hasVideo = Boolean(this.currentVideo?.isConnected &&
                this.currentVideo.classList.contains(visibleClass) && isProbablyGameDetailsPage());
            if (!hasVideo) {
                this.removeTrailerHints();
                return;
            }
            const footer = document.querySelector("#Footer > div");
            if (!(footer instanceof HTMLElement)) return;
            const nativeActions = Array.from(footer.children).filter((element) => element.id !== audioHintId && element.id !== viewHintId);
            const template = nativeActions.find((element) => /_button_[ab](?=[./?#]|$)/i.test(element.querySelector("img")?.src ?? "")) ?? nativeActions.find((element) => element.querySelector("img"));
            const nativeGlyph = template?.querySelector("img");
            const nativeGlyphSrc = nativeGlyph?.src ?? "";
            const nativeButtonToken = /_button_[a-z0-9]+(?=[./?#]|$)/i;
            const nativeLabel = Array.from(template?.children ?? []).find((element) => !element.querySelector("img"));
            if (!(template instanceof HTMLElement) || !nativeGlyph?.parentElement || !nativeLabel) return;
            if (!nativeButtonToken.test(nativeGlyphSrc)) {
                this.removeTrailerHints();
                return;
            }
            for (const [id, button, labelText] of [
                [audioHintId, "x", rt(this.trailerAudioEnabled ? "muteTrailer" : "audio")],
                [viewHintId, "y", rt("expandTrailer")],
            ]) {
                let hint = document.getElementById(id);
                if (!hint || hint.parentElement !== footer) {
                    hint?.remove();
                    hint = document.createElement("div");
                    hint.id = id;
                    hint.className = template.className;
                    hint.style.pointerEvents = "none";
                    hint.setAttribute("aria-hidden", "true");
                    const iconContainer = document.createElement("div");
                    iconContainer.className = nativeGlyph.parentElement.className;
                    const glyph = document.createElement("img");
                    glyph.className = nativeGlyph.className;
                    glyph.src = nativeGlyphSrc.replace(nativeButtonToken, `_button_${button}`);
                    glyph.alt = "";
                    iconContainer.appendChild(glyph);
                    const label = document.createElement("div");
                    label.className = `${nativeLabel.className} decky-metadata-trailer-hint-label`;
                    hint.append(iconContainer, label);
                    const firstAction = Array.from(footer.children).find((element) => element.querySelector("img[src*='shared_button_a']"));
                    footer.insertBefore(hint, firstAction ?? null);
                }
                const label = hint.querySelector(".decky-metadata-trailer-hint-label");
                if (label) label.textContent = labelText;
            }
        }
        restoreLogo() {
            this.hiddenLogo?.classList.remove(logoHiddenClass);
            this.hiddenLogo = undefined;
        }
        syncLogoVisibility() {
            const appId = this.currentAppId;
            if (!this.settings.enabled || !this.settings.hideLogoDuringTrailer ||
                !this.currentVideo?.isConnected || !this.currentVideo.classList.contains(visibleClass) ||
                !this.currentTarget || !appId || this.identity?.pageAppId !== appId ||
                detectLocationAppId() !== appId) {
                this.restoreLogo();
                return;
            }
            const logo = findGameLogo(appId, this.currentTarget);
            if (this.hiddenLogo === logo) {
                if (logo && !logo.classList.contains(logoHiddenClass)) logo.classList.add(logoHiddenClass);
                return;
            }
            this.restoreLogo();
            if (logo) {
                logo.classList.add(logoHiddenClass);
                this.hiddenLogo = logo;
            }
        }
        queueScan() {
            if (this.scanQueued || this.destroyed || !this.settings.enabled) return;
            this.scanQueued = true;
            const generation = this.monitoringGeneration;
            this.queuedScanTimer = window.setTimeout(() => {
                if (generation !== this.monitoringGeneration) return;
                this.queuedScanTimer = undefined;
                this.scanQueued = false;
                if (!this.destroyed && this.settings.enabled) void this.scan();
            }, queuedScanDelayMs);
        }
        async scan() {
            if (this.destroyed || !this.settings.enabled) return;
            if (this.reservationBackground?.isConnected === false) this.releaseThemeBand();
            const owner = findOwnerRecord();
            if (!activeOwnerId || !owner || owner.ownerId !== activeOwnerId || owner.active !== true) {
                this.destroy();
                if (window[runtimeKey] === this) delete window[runtimeKey];
                return;
            }
            if (Number.isSafeInteger(owner.settingsRevision) && owner.settingsRevision > this.settingsRevision) {
                this.update(owner.settings, owner.settingsRevision, owner.identity, owner.ignFallback);
                return;
            }
            if (this.cleanViewingOverlay && (this.steamSideMenuVisible() ||
                !this.cleanViewingOverlay.isConnected ||
                activeRouteText().toLowerCase().includes("#quickaccess"))) this.exitCleanViewing();
            this.refreshDisplayTarget();
            this.checkRootRoute();
            if (this.homeMonitoring) this.refreshHomeSelection();
            if (!this.settings.enabled) {
                this.cleanupVideo(true);
                this.releaseThemeBand();
                this.status = rt("disabled");
                return;
            }
            if (document.hidden) {
                this.cleanupVideo(true);
                return;
            }
            if (otherTrailerPluginActive()) {
                this.cleanupVideo(true);
                this.status = rt("otherPluginActive");
                return;
            }
            if (this.launchHeld) {
                if (this.currentVideo?.isConnected) this.cleanupVideo(true);
                this.status = rt("stoppedForLaunch");
                return;
            }
            const home = this.isHomeRoute() && this.settings.homeEnabled;
            // Route-derived, not identity-derived: the status band must not wait for the identity poll.
            if (!document.body || (!home && (!this.settings.detailEnabled || !detectLocationAppId()))) {
                this.failedVisit = undefined;
                this.currentAppId = undefined;
                this.currentGameTitle = undefined;
                this.currentTrailerName = undefined;
                this.cleanupVideo(true);
                this.status = rt("waitingGamePage");
                return;
            }
            const appId = home ? this.homeAppId : detectLocationAppId();
            const hero = home ? this.findHomeBackground() : appId ? findHeroCandidate(appId) : undefined;
            if (!appId || !this.identity || this.identity.pageAppId !== appId ||
                (home && !this.homeIdentityIsCurrent()) || (!home && this.identity.view !== "detail") ||
                !hero || hero.appId !== appId) {
                this.needsIgnFallback = false;
                this.currentAppId = undefined;
                this.failedVisit = undefined;
                // Identity can arrive a poll interval late; the art takes its band height now instead of after it.
                this.syncRouteBackdrop(!home && hero?.appId === appId ? hero : undefined);
                this.status = rt(home && this.homeAppId ? "waitingHomeDelay" : home ? "waitingHomeSelection" : "waitingGamePage");
                return;
            }
            if (this.needsIgnFallback && this.ignFallback === undefined &&
                this.currentAppId === appId && this.currentTarget === hero.element) return;
            if (this.failedVisit?.appId === appId && this.failedVisit?.hero === hero.element) return;
            if (this.currentTarget === hero.element && this.currentAppId === appId && this.currentMediaSignature === this.getDesiredMediaSignature() && this.currentVideo?.isConnected) {
                if (!home) this.syncStatusBackdrop(hero.element);
                this.resumeVisiblePausedVideo(appId, hero.element);
                this.syncLogoVisibility();
                if (this.currentVideo?.classList.contains(visibleClass) &&
                    (!document.getElementById(audioHintId) || !document.getElementById(viewHintId))) {
                    this.updateTrailerHints();
                }
                return;
            }
            if (this.pendingAppId === appId && this.pendingTarget === hero.element && this.pendingRequestToken === this.requestToken) return;
            const priorAppId = this.currentAppId;
            this.cleanupVideo(true);
            const token = ++this.requestToken;
            this.currentAppId = appId;
            this.currentGameTitle = detectGameTitle(appId);
            this.pageEnteredAt = home ? this.identity.enteredAt
                : priorAppId === appId ? (this.pageEnteredAt ?? Date.now()) : Date.now();
            this.currentTarget = hero.element;
            // After cleanupVideo, so the art already has its final height when the page paints.
            this.syncDetailBackdrop(hero.element);
            this.pendingAppId = appId;
            this.pendingTarget = hero.element;
            this.pendingRequestToken = token;
            this.status = rt("searchTrailerForApp", { appId });
            const sourceAppId = this.identity.sourceAppId;
            let trailer, sourceKind = "steam";
            if (sourceAppId === null || this.steamUnavailable) {
                sourceKind = "ign";
            }
            else {
                trailer = await this.getTrailer(sourceAppId);
                if (token !== this.requestToken || this.destroyed || (home && !this.homeIdentityIsCurrent())) return;
                if (!trailer.ok || !trailer.candidates?.length) {
                    this.steamUnavailable = true;
                    this.trailerCache.delete(sourceAppId);
                    sourceKind = "ign";
                }
            }
            if (sourceKind === "ign") {
                if (this.ignFallback === undefined) {
                    this.needsIgnFallback = true;
                    this.status = rt("searchIgnTrailer");
                    this.pendingAppId = undefined;
                    this.pendingTarget = undefined;
                    this.pendingRequestToken = undefined;
                    return;
                }
                trailer = this.ignFallback
                    ? { ok: true, name: this.ignFallback.name, candidates: this.ignFallback.candidates }
                    : { ok: false, error: rt("noGameTrailer") };
            }
            this.needsIgnFallback = false;
            this.pendingAppId = undefined;
            this.pendingTarget = undefined;
            this.pendingRequestToken = undefined;
            if (!trailer.ok || !trailer.candidates?.length) {
                // The art keeps its status-band height without a trailer; leaving the page restores it.
                this.failedVisit = { appId, hero: hero.element };
                this.releaseThemeBand();
                this.status = trailer.error || rt("noGameTrailer");
                return;
            }
            this.currentTrailerName = trailer.name;
            this.attachVideo(hero.element, appId, this.orderCandidates(trailer.candidates), token,
                { mediaSignature: this.getDesiredMediaSignature(), sourceKind });
        }
        resumeVisiblePausedVideo(appId, hero) {
            const video = this.currentVideo;
            const candidate = this.activeCandidate;
            if (!video?.isConnected || !video.paused || !this.currentMediaReady || document.hidden ||
                this.launchHeld || !this.settings.enabled || !candidate?.isCurrent?.() ||
                this.resumeAttemptCandidate === candidate) return;
            this.resumeAttemptCandidate = candidate;
            let playback;
            try {
                playback = video.play();
            }
            catch (error) {
                playback = Promise.reject(error);
            }
            Promise.resolve(playback).then(() => {
                if (!candidate.isCurrent()) return;
                if (video.paused) throw new Error("Trailer stayed paused after wake");
                this.status = this.currentTrailerName
                    ? rt("trailerLabel", { name: this.currentTrailerName })
                    : rt("trailerActive");
                this.updateTrailerHints();
                this.scheduleTrailerReveal(candidate, video, hero);
            }).catch(() => {
                if (!candidate.isCurrent()) return;
                this.failedVisit = { appId, hero };
                this.cleanupVideo(true);
                this.syncDetailBackdrop(hero);
                this.releaseThemeBand();
                this.status = rt("autoplayBlocked");
            });
        }
        scheduleTrailerReveal(candidate, video, target) {
            if (!candidate.isCurrent() || !this.currentMediaReady || video.paused ||
                video.classList.contains(visibleClass)) return;
            if (this.fadeTimer) window.clearTimeout(this.fadeTimer);
            const delaySeconds = this.identity?.view === "home"
                ? this.settings.homeFadeInDelaySeconds : this.settings.detailFadeInDelaySeconds;
            const delay = Math.max(0, delaySeconds * 1000 - (Date.now() - (this.pageEnteredAt ?? Date.now())));
            this.fadeTimer = window.setTimeout(() => {
                this.fadeTimer = undefined;
                if (!candidate.isCurrent() || video.paused) return;
                target.classList.add(readyClass);
                video.classList.add(visibleClass);
                this.applyCurrentMediaAudioState(true);
                this.syncLogoVisibility();
                this.updateTrailerHints();
                this.status = this.currentTrailerName ? rt("trailerLabel", { name: this.currentTrailerName }) : rt("trailerActive");
            }, delay);
        }
        getDesiredMediaSignature() {
            return `${this.identity?.view}:${this.targetHeight}:${this.identity?.sourceAppId || 0}:${this.identity?.selectionRevision ?? 0}`;
        }
        async getTrailer(appId) {
            const cached = this.trailerCache.get(appId);
            if (cached) {
                this.trailerCache.delete(appId);
                this.trailerCache.set(appId, cached);
                return cached;
            }
            const controller = new AbortController();
            this.metadataController = controller;
            const timeout = window.setTimeout(() => controller.abort(), 9000);
            try {
                const requestUrl = `https://store.steampowered.com/api/appdetails?appids=${appId}&filters=movies`;
                const response = await fetch(requestUrl, {
                    signal: controller.signal, cache: "default", redirect: "error"
                });
                validateResponseUrl(response, requestUrl);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const payload = JSON.parse(await readBoundedBody(response, MAX_METADATA_BYTES, true));
                if (controller.signal.aborted) throw new Error("Steam metadata request stopped");
                const movies = payload?.[String(appId)]?.data?.movies ?? [];
                if (!Array.isArray(movies) || !movies.length) return { ok: false, error: rt("noSteamTrailer") };
                const movie = movies.find((entry) => entry?.highlight) ?? movies[0];
                if (!movie?.id) return { ok: false, error: rt("steamTrailerNotPlayable") };
                const candidates = [];
                const add = (url, format, label = "") => {
                    if (typeof url !== "string") return;
                    const safeUrl = safeMediaUrl(url);
                    if (!safeUrl) return;
                    const height = Number(String(label).match(/(?:^|[^0-9])(2160|1440|1080|720|480|360)(?:p|[^0-9]|$)/i)?.[1]
                        ?? url.match(/movie[_-]?(2160|1440|1080|720|480|360)/i)?.[1] ?? 0);
                    candidates.push({ url: safeUrl, format, height });
                };
                for (const format of ["mp4", "webm"]) {
                    if (!movie[format] || typeof movie[format] !== "object") continue;
                    for (const [label, url] of Object.entries(movie[format])) add(url, format, label);
                }
                for (const format of ["dash_h264", "hls_h264", "dash_av1"]) add(movie[format], format);
                if (!candidates.length) return { ok: false, error: rt("steamTrailerNotPlayable") };
                return this.rememberTrailer(appId, { ok: true, name: movie.name ?? rt("steamTrailer"), candidates });
            }
            catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : rt("steamTrailerNotPlayable") };
            }
            finally {
                window.clearTimeout(timeout);
                if (this.metadataController === controller) this.metadataController = undefined;
            }
        }
        rememberTrailer(appId, result) {
            this.trailerCache.delete(appId);
            this.trailerCache.set(appId, result);
            while (this.trailerCache.size > 32) this.trailerCache.delete(this.trailerCache.keys().next().value);
            return result;
        }
        orderCandidates(candidates) {
            const target = this.targetHeight;
            const formatRank = { mp4: 0, webm: 1, dash_h264: 0, hls_h264: 1, dash_av1: 2 };
            const ranked = candidates.filter((candidate) => {
                if (!safeMediaUrl(candidate.url)) return false;
                if (candidate.format !== "dash_av1") return true;
                return typeof MediaSource !== "undefined" &&
                    MediaSource.isTypeSupported?.('video/mp4; codecs="av01.0.08M.08"');
            }).map((candidate, index) => {
                const adaptive = candidate.format.startsWith("dash_") || candidate.format.startsWith("hls_");
                const height = candidate.height;
                const group = !adaptive && height === target ? 0 : adaptive ? 1 : 2;
                const range = height && height < target ? 0 : !height ? 1 : 2;
                const distance = range === 0 ? -height : range === 2 ? height : index;
                return { candidate, index, group, range, distance };
            });
            ranked.sort((a, b) => a.group - b.group ||
                (a.group === 2 ? a.range - b.range || a.distance - b.distance : 0) ||
                formatRank[a.candidate.format] - formatRank[b.candidate.format] || a.index - b.index);
            const seen = new Set();
            return ranked.map((entry) => entry.candidate).filter((candidate) => {
                if (seen.has(candidate.url)) return false;
                seen.add(candidate.url);
                return true;
            });
        }
        attachVideo(target, appId, candidates, token, options = {}) {
            let index = 0;
            target.classList.add(this.identity?.view === "home" ? homeTargetClass : targetClass);
            this.syncDetailBackdrop(target);
            this.currentTarget = target;
            this.currentAppId = appId;
            this.currentMediaSignature = options.mediaSignature ?? this.getDesiredMediaSignature();
            const clearWatchdog = () => {
                if (this.candidateWatchdog) window.clearTimeout(this.candidateWatchdog);
                this.candidateWatchdog = undefined;
            };
            const clearAttempt = () => {
                clearWatchdog();
                if (this.fadeTimer) window.clearTimeout(this.fadeTimer);
                this.stopAudioFade();
                this.exitCleanViewing();
                this.fadeTimer = undefined;
                this.restoreLogo();
                this.removeVideoHandlers(this.currentVideo);
                this.activeCandidate?.controller.abort();
                this.activeSession?.dispose();
                this.activeSession = undefined;
                this.currentMediaReady = false;
                this.resumeAttemptCandidate = undefined;
                const video = this.currentVideo;
                if (video?.isConnected) {
                    video.pause();
                    video.removeAttribute("src");
                    video.load();
                    video.remove();
                }
                this.currentVideo = undefined;
                this.activeCandidate = undefined;
                target.classList.remove(readyClass);
                this.removeTrailerHints();
            };
            const tryCandidate = () => {
                if (token !== this.requestToken || this.destroyed) return;
                const source = candidates[index++];
                if (!source) {
                    if (options.sourceKind !== "ign" && this.identity?.sourceAppId != null) {
                        this.steamUnavailable = true;
                        this.trailerCache.delete(this.identity.sourceAppId);
                        if (this.ignFallback) {
                            this.currentTrailerName = this.ignFallback.name;
                            this.needsIgnFallback = false;
                            this.attachVideo(target, appId, this.orderCandidates(this.ignFallback.candidates), token,
                                { mediaSignature: this.getDesiredMediaSignature(), sourceKind: "ign" });
                            return;
                        }
                        if (this.ignFallback === undefined) {
                            this.needsIgnFallback = true;
                            this.failedVisit = { appId, hero: target };
                            this.cleanupVideo();
                            this.syncDetailBackdrop(target);
                            this.status = rt("searchIgnTrailer");
                            return;
                        }
                    }
                    this.failedVisit = { appId, hero: target };
                    this.cleanupVideo();
                    this.syncDetailBackdrop(target);
                    this.releaseThemeBand();
                    this.status = rt("noGameTrailer");
                    return;
                }
                const video = document.createElement("video");
                video.className = videoClass;
                video.autoplay = true;
                video.loop = source.format === "mp4" || source.format === "webm";
                video.muted = true;
                video.defaultMuted = true;
                video.playsInline = true;
                video.preload = "auto";
                video.volume = 0;
                video.setAttribute("playsinline", "true");
                video.setAttribute("webkit-playsinline", "true");
                video.setAttribute("aria-hidden", "true");
                target.insertBefore(video, target.firstChild);
                const id = this.attemptId = (this.attemptId || 0) + 1;
                const candidate = {
                    id,
                    controller: new AbortController(),
                    isCurrent: () => !this.destroyed && this.requestToken === token &&
                        this.attemptId === id && this.activeCandidate === candidate &&
                        this.currentVideo === video && video.isConnected &&
                        (this.identity?.view !== "home" || this.homeIdentityIsCurrent()),
                    onFailure: (error) => {
                        if (!candidate.isCurrent() || candidate.failed) return;
                        candidate.failed = true;
                        clearAttempt();
                        tryCandidate();
                    }
                };
                this.activeCandidate = candidate;
                this.resumeAttemptCandidate = undefined;
                this.currentVideo = video;
                this.currentMediaReady = false;
                let readyForPlayback = source.format === "mp4" || source.format === "webm";
                let started = false;
                let lastProgress = 0;
                const watchProgress = () => {
                    clearWatchdog();
                    this.candidateWatchdog = window.setTimeout(() => {
                        if (candidate.isCurrent() && !candidate.controller.signal.aborted) {
                            candidate.onFailure(new Error(`Steam video stalled: ${source.url}`));
                        }
                    }, directPlaybackTimeoutMs);
                };
                const onCanPlay = () => {
                    if (!candidate.isCurrent() || !readyForPlayback || started) return;
                    started = true;
                    video.play().then(() => {
                        if (!candidate.isCurrent()) return;
                        this.currentMediaReady = true;
                        this.applyCurrentMediaAudioState();
                        this.scheduleTrailerReveal(candidate, video, target);
                    }).catch(() => {
                        if (!candidate.isCurrent()) return;
                        clearWatchdog();
                        this.status = rt("autoplayBlocked");
                    });
                };
                const handlers = [];
                const listen = (name, handler) => {
                    video.addEventListener(name, handler);
                    handlers.push([name, handler]);
                };
                video.__deckyMetadataTrailerHandlers = handlers;
                listen("canplay", onCanPlay);
                listen("error", () => candidate.onFailure(new Error(`Steam video error ${video.error?.code ?? 0}`)));
                listen("timeupdate", () => {
                    if (!candidate.isCurrent() || video.paused || !Number.isFinite(video.currentTime)) return;
                    if (video.currentTime > lastProgress + 0.05 || video.currentTime + 0.05 < lastProgress) {
                        lastProgress = video.currentTime;
                        if (this.resumeAttemptCandidate === candidate) this.resumeAttemptCandidate = undefined;
                        watchProgress();
                    }
                });
                listen("seeking", () => {
                    if (!candidate.isCurrent()) return;
                    lastProgress = Number.isFinite(video.currentTime) ? video.currentTime : 0;
                    if (!started || !video.paused) watchProgress();
                });
                listen("pause", () => { if (started && candidate.isCurrent()) clearWatchdog(); });
                listen("play", () => { if (candidate.isCurrent()) watchProgress(); });
                listen("playing", () => {
                    if (!candidate.isCurrent()) return;
                    if (this.resumeAttemptCandidate === candidate) this.resumeAttemptCandidate = undefined;
                    watchProgress();
                });
                watchProgress();
                if (readyForPlayback) {
                    // Native direct playback keeps browser-managed buffering. The browser follows
                    // redirects for these declared MP4/WebM URLs without exposing the target here.
                    video.src = source.url;
                    video.load();
                }
                else {
                    const playback = source.format === "hls_h264"
                        ? this.playHls(video, source.url, candidate)
                        : this.playDash(video, source.url, candidate);
                    playback.then(() => {
                        if (!candidate.isCurrent()) return;
                        readyForPlayback = true;
                        if (video.readyState >= 2) onCanPlay();
                    }).catch((error) => candidate.onFailure(error));
                }
            };
            tryCandidate();
        }
        async playAdaptive(video, presentation, candidate) {
            if (this.activeSession) this.activeSession.dispose();
            const session = new AdaptiveSession(video, presentation, candidate);
            this.activeSession = session;
            await session.start();
        }
        async playHls(video, masterUrl, candidate) {
            if (typeof MediaSource === "undefined") throw new Error(rt("mediaSourceUnavailable"));
            const variant = this.selectHlsVariant(await this.fetchText(masterUrl, candidate), masterUrl);
            if (!candidate.isCurrent()) return;
            const media = this.parseHlsMediaPlaylist(await this.fetchText(variant.url, candidate), variant.url);
            const tracks = [{ kind: "video", mimeType: variant.mimeType, initUrl: media.initUrl, segments: media.segments }];
            if (variant.audio) {
                const audio = this.parseHlsMediaPlaylist(await this.fetchText(variant.audio.url, candidate), variant.audio.url);
                if (Math.abs(media.duration - audio.duration) > 0.5) throw new Error("HLS audio timeline differs from video");
                tracks.push({ kind: "audio", mimeType: variant.audio.mimeType, initUrl: audio.initUrl, segments: audio.segments });
            }
            if (!candidate.isCurrent()) return;
            await this.playAdaptive(video, { duration: media.duration, tracks }, candidate);
        }
        async playDash(video, manifestUrl, candidate) {
            if (typeof MediaSource === "undefined") throw new Error(rt("mediaSourceUnavailable"));
            const presentation = this.selectDashVariant(await this.fetchText(manifestUrl, candidate), manifestUrl);
            if (!candidate.isCurrent()) return;
            await this.playAdaptive(video, presentation, candidate);
        }
        async fetchText(url, candidate) {
            const requestUrl = safeMediaUrl(url);
            if (!requestUrl) throw new Error("Steam manifest URL is not safe HTTPS");
            const controller = new AbortController();
            const cancel = () => controller.abort();
            candidate.controller.signal.addEventListener("abort", cancel, { once: true });
            const timeout = window.setTimeout(() => controller.abort(), 9000);
            try {
                if (!candidate.isCurrent()) throw new Error("Trailer request changed");
                const response = await fetch(requestUrl, { signal: controller.signal, cache: "default", redirect: "error" });
                validateResponseUrl(response, requestUrl);
                if (!response.ok) throw new Error(`HTTP ${response.status}: ${requestUrl}`);
                const text = await readBoundedBody(response, MAX_MANIFEST_BYTES, true);
                if (controller.signal.aborted || !candidate.isCurrent()) throw new Error("Trailer request changed");
                return text;
            }
            finally {
                window.clearTimeout(timeout);
                candidate.controller.signal.removeEventListener("abort", cancel);
            }
        }
        rankRenditions(left, right) {
            const category = (height) => !Number.isFinite(height) || height <= 0 ? 2 : height <= this.targetHeight ? 0 : 1;
            const leftCategory = category(left.height);
            const rightCategory = category(right.height);
            return leftCategory - rightCategory ||
                (leftCategory === 0 ? right.height - left.height : left.height - right.height) ||
                left.bandwidth - right.bandwidth;
        }
        parseHlsAttributes(value) {
            const attributes = {};
            let start = 0, quoted = false;
            const parse = (field) => {
                const separator = field.indexOf("=");
                if (separator <= 0) throw new Error("Malformed HLS attributes");
                const key = field.slice(0, separator).trim();
                const raw = field.slice(separator + 1).trim();
                if (!/^[A-Z0-9-]+$/.test(key) || !raw) throw new Error("Malformed HLS attributes");
                attributes[key] = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
            };
            for (let index = 0; index < value.length; index++) {
                if (value[index] === '"' && value[index - 1] !== "\\") quoted = !quoted;
                if (value[index] === "," && !quoted) {
                    parse(value.slice(start, index));
                    start = index + 1;
                }
            }
            if (quoted) throw new Error("Unclosed HLS attribute");
            parse(value.slice(start));
            return attributes;
        }
        selectHlsVariant(masterText, masterUrl) {
            const lines = masterText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            if (lines[0] !== "#EXTM3U") throw new Error("Invalid HLS master playlist");
            const groups = new Map();
            const variants = [];
            for (let index = 1; index < lines.length; index++) {
                const line = lines[index];
                if (line.startsWith("#EXT-X-SESSION-KEY:")) {
                    const attributes = this.parseHlsAttributes(line.slice("#EXT-X-SESSION-KEY:".length));
                    if (attributes.METHOD !== "NONE") throw new Error("Encrypted HLS is unsupported");
                }
                if (line.startsWith("#EXT-X-MEDIA:")) {
                    const attributes = this.parseHlsAttributes(line.slice("#EXT-X-MEDIA:".length));
                    if (attributes.TYPE === "AUDIO") {
                        const group = groups.get(attributes["GROUP-ID"]) ?? [];
                        group.push(attributes);
                        groups.set(attributes["GROUP-ID"], group);
                    }
                    continue;
                }
                if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
                const attributes = this.parseHlsAttributes(line.slice("#EXT-X-STREAM-INF:".length));
                const uri = lines[index + 1];
                if (!uri || uri.startsWith("#")) continue;
                index++;
                const codecs = (attributes.CODECS || "").split(",").map((codec) => codec.trim()).filter(Boolean);
                const videoCodec = codecs.find((codec) => /^avc1\./i.test(codec));
                if (!videoCodec) continue;
                const videoMimeType = `video/mp4; codecs="${attributes.AUDIO ? videoCodec : codecs.join(",")}"`;
                if (!MediaSource.isTypeSupported(videoMimeType)) continue;
                const height = Number(attributes.RESOLUTION?.match(/^\d+x(\d+)$/)?.[1] || 0);
                const bandwidth = Number(attributes.BANDWIDTH || 0);
                const resolvedUrl = safeMediaUrl(uri, masterUrl);
                if (!resolvedUrl) continue;
                variants.push({ url: resolvedUrl, mimeType: videoMimeType,
                    height, bandwidth, audioGroup: attributes.AUDIO, codecs });
            }
            if (!variants.length) throw new Error("HLS playlist has no supported video variants");
            variants.sort((left, right) => this.rankRenditions(left, right));
            const selected = variants[0];
            if (selected.audioGroup) {
                const group = groups.get(selected.audioGroup) || [];
                const rendition = group.find((item) => item.DEFAULT === "YES") ?? group[0];
                const codec = selected.codecs.find((item) => /^mp4a\./i.test(item));
                if (!rendition?.URI || !codec) throw new Error("HLS audio group is unavailable");
                const mimeType = `audio/mp4; codecs="${codec}"`;
                if (!MediaSource.isTypeSupported(mimeType)) throw new Error("Unsupported HLS audio codec");
                const audioUrl = safeMediaUrl(rendition.URI, masterUrl);
                if (!audioUrl) throw new Error("HLS audio URL is not safe HTTPS");
                selected.audio = { url: audioUrl, mimeType };
            }
            return selected;
        }
        selectDashVariant(manifestText, manifestUrl) {
            const xml = new DOMParser().parseFromString(manifestText, "application/xml");
            const root = xml.documentElement;
            if (root?.localName !== "MPD" || xml.querySelector("parsererror") ||
                root.getAttribute("type") !== "static" ||
                xml.getElementsByTagName("SegmentBase").length || xml.getElementsByTagName("SegmentList").length ||
                Array.from(xml.getElementsByTagName("*")).some((element) => element.localName === "ContentProtection")) {
                throw new Error("Unsupported DASH manifest");
            }
            const children = (node, name) => Array.from(node?.children ?? []).filter((child) => child.localName === name);
            const periods = children(root, "Period");
            if (periods.length !== 1) throw new Error("DASH requires a single Period");
            const period = periods[0];
            if (period.hasAttribute("start") && this.parseIsoDurationSeconds(period.getAttribute("start")) !== 0) {
                throw new Error("DASH Period must start at zero");
            }
            const duration = this.parseIsoDurationSeconds(
                period.getAttribute("duration") || root.getAttribute("mediaPresentationDuration") || ""
            );
            if (!Number.isFinite(duration) || duration <= 0) throw new Error("DASH presentation duration is invalid");
            const resolveBase = (node, base) => {
                const relative = children(node, "BaseURL")[0]?.textContent?.trim();
                const resolved = relative ? safeMediaUrl(relative, base) : safeMediaUrl(base);
                if (!resolved) throw new Error("DASH BaseURL is not safe HTTPS");
                return resolved;
            };
            const periodBase = resolveBase(period, resolveBase(root, manifestUrl));
            const videos = [], audio = [];
            let advertisedAudio = false;
            for (const adaptation of children(period, "AdaptationSet")) {
                const contentType = adaptation.getAttribute("contentType") || "";
                const adaptationMime = adaptation.getAttribute("mimeType") || "";
                const isAudio = contentType === "audio" || adaptationMime.startsWith("audio/");
                const isVideo = contentType === "video" || adaptationMime.startsWith("video/") || (!contentType && !adaptationMime);
                if (!isAudio && !isVideo) continue;
                if (isAudio) advertisedAudio = true;
                const adaptationBase = resolveBase(adaptation, periodBase);
                for (const representation of children(adaptation, "Representation")) {
                    const codec = representation.getAttribute("codecs") || adaptation.getAttribute("codecs") || "";
                    const mime = representation.getAttribute("mimeType") || adaptationMime;
                    const supportedCodec = isAudio ? /^mp4a\./i.test(codec) : /^(avc1|av01)\./i.test(codec);
                    const mimeType = `${mime}; codecs="${codec}"`;
                    if (!supportedCodec || mime !== (isAudio ? "audio/mp4" : "video/mp4") ||
                        !MediaSource.isTypeSupported(mimeType)) continue;
                    const templates = [root, period, adaptation, representation]
                        .map((node) => children(node, "SegmentTemplate")[0]).filter(Boolean);
                    const attribute = (name) => {
                        for (let index = templates.length - 1; index >= 0; index--) {
                            if (templates[index].hasAttribute(name)) return templates[index].getAttribute(name);
                        }
                        return null;
                    };
                    const representationId = representation.getAttribute("id") || "";
                    const bandwidth = Number(representation.getAttribute("bandwidth") || 0);
                    const height = Number(representation.getAttribute("height") || adaptation.getAttribute("maxHeight") || 0);
                    if (!representationId || !Number.isFinite(bandwidth) || bandwidth < 0 || !templates.length) continue;
                    const initTemplate = attribute("initialization"), mediaTemplate = attribute("media");
                    if (!initTemplate || !mediaTemplate) continue;
                    const base = resolveBase(representation, adaptationBase);
                    const timeline = [...templates].reverse()
                        .map((template) => children(template, "SegmentTimeline")[0]).find(Boolean);
                    const spec = {
                        media: mediaTemplate,
                        timescale: Number(attribute("timescale") ?? 1),
                        durationTicks: Number(attribute("duration") ?? 0),
                        offset: Number(attribute("presentationTimeOffset") ?? 0),
                        startNumber: Number(attribute("startNumber") ?? 1),
                        timeline: timeline ? children(timeline, "S").map((item) => ({
                            t: item.hasAttribute("t") ? Number(item.getAttribute("t")) : null,
                            d: Number(item.getAttribute("d")),
                            r: Number(item.getAttribute("r") ?? 0)
                        })) : null
                    };
                    let segments;
                    try { segments = this.buildDashSegments(spec, representationId, bandwidth, duration, base); }
                    catch { continue; }
                    if (!segments.length) continue;
                    const initUrl = safeMediaUrl(this.expandDashTemplate(initTemplate, representationId, bandwidth), base);
                    if (!initUrl) continue;
                    const track = {
                        kind: isAudio ? "audio" : "video", mimeType,
                        timestampOffset: -spec.offset / spec.timescale,
                        initUrl,
                        segments
                    };
                    const entry = { track, height, bandwidth };
                    if (isAudio) audio.push(entry);
                    else videos.push(entry);
                }
            }
            if (!videos.length) throw new Error("DASH manifest has no supported video rendition");
            if (advertisedAudio && !audio.length) throw new Error("DASH audio rendition is unsupported");
            videos.sort((left, right) => this.rankRenditions(left, right));
            audio.sort((left, right) => right.bandwidth - left.bandwidth);
            return { duration, tracks: [videos[0].track, ...(audio.length ? [audio[0].track] : [])] };
        }
        buildDashSegments(spec, representationId, bandwidth, duration, base) {
            const { timescale, durationTicks, offset, startNumber, timeline, media } = spec;
            if (!Number.isSafeInteger(timescale) || timescale <= 0 ||
                !Number.isSafeInteger(offset) || offset < 0 ||
                !Number.isSafeInteger(startNumber) || startNumber < 0) throw new Error("Invalid DASH timebase");
            const segments = [];
            let number = startNumber;
            const push = (tick, endTick) => {
                const start = Math.max(0, (tick - offset) / timescale);
                const end = Math.min(duration, (endTick - offset) / timescale);
                if (Number.isFinite(start) && Number.isFinite(end) && end > start && start < duration) {
                    const url = safeMediaUrl(this.expandDashTemplate(media, representationId, bandwidth, number, tick), base);
                    if (!url) throw new Error("DASH segment URL is not safe HTTPS");
                    segments.push({
                        url,
                        start, end
                    });
                }
                number++;
                if (number - startNumber > 100000) throw new Error("DASH timeline is unbounded");
            };
            if (timeline) {
                if (!timeline.length) throw new Error("Empty DASH SegmentTimeline");
                let tick = 0;
                for (let index = 0; index < timeline.length; index++) {
                    const item = timeline[index];
                    if (!Number.isSafeInteger(item.d) || item.d <= 0 ||
                        !Number.isSafeInteger(item.r) || item.r < -1 ||
                        (item.t !== null && (!Number.isSafeInteger(item.t) || item.t < 0))) {
                        throw new Error("Invalid DASH SegmentTimeline");
                    }
                    if (item.t !== null) tick = item.t;
                    const next = timeline.slice(index + 1).find((entry) => entry.t !== null);
                    const boundary = item.r === -1 ? (next?.t ?? offset + duration * timescale) : Infinity;
                    const count = item.r === -1 ? Math.ceil((boundary - tick) / item.d) : item.r + 1;
                    if (!Number.isSafeInteger(count) || count < 1 || count > 100000) throw new Error("Invalid DASH repeat");
                    for (let repeat = 0; repeat < count; repeat++) {
                        push(tick, Math.min(tick + item.d, boundary));
                        tick += item.d;
                    }
                }
            }
            else {
                if (!Number.isSafeInteger(durationTicks) || durationTicks <= 0) throw new Error("Invalid DASH segment duration");
                const count = Math.ceil(duration * timescale / durationTicks);
                if (!Number.isSafeInteger(count) || count < 1 || count > 100000) throw new Error("Invalid DASH segment count");
                for (let index = 0; index < count; index++) {
                    const tick = offset + index * durationTicks;
                    push(tick, tick + durationTicks);
                }
            }
            return segments;
        }
        expandDashTemplate(value, representationId, bandwidth, number, time) {
            return value.replace(/\$RepresentationID\$/g, representationId).replace(/\$Bandwidth\$/g, String(bandwidth)).replace(/\$Time\$/g, String(time ?? 0)).replace(/\$Number(?:%0(\d+)d)?\$/g, (_match, width) => {
                const text = String(number ?? 0);
                return width ? text.padStart(Number(width), "0") : text;
            }).replace(/\$\$/g, "$");
        }
        parseIsoDurationSeconds(value) {
            const match = String(value).match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
            if (!match || !match.slice(1).some(Boolean)) return NaN;
            return Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 +
                Number(match[3] ?? 0) * 60 + Number(match[4] ?? 0);
        }
        parseHlsMediaPlaylist(mediaText, mediaUrl) {
            const lines = mediaText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            if (lines[0] !== "#EXTM3U" || !lines.includes("#EXT-X-ENDLIST")) throw new Error("HLS requires static VOD");
            let initUrl, duration = 0, pendingDuration, ended = false;
            const segments = [];
            for (const line of lines.slice(1)) {
                if (line.startsWith("#EXT-X-KEY:")) {
                    if (this.parseHlsAttributes(line.slice("#EXT-X-KEY:".length)).METHOD !== "NONE") {
                        throw new Error("Encrypted HLS is unsupported");
                    }
                }
                else if (line.startsWith("#EXT-X-BYTERANGE") || line.startsWith("#EXT-X-DISCONTINUITY") ||
                    line.startsWith("#EXT-X-PART")) throw new Error("Unsupported HLS media timeline");
                else if (line.startsWith("#EXT-X-MAP:")) {
                    const attributes = this.parseHlsAttributes(line.slice("#EXT-X-MAP:".length));
                    if (!attributes.URI || attributes.BYTERANGE || initUrl || segments.length) {
                        throw new Error("Invalid HLS initialization segment");
                    }
                    initUrl = safeMediaUrl(attributes.URI, mediaUrl);
                    if (!initUrl) throw new Error("HLS initialization URL is not safe HTTPS");
                }
                else if (line.startsWith("#EXTINF:")) {
                    if (pendingDuration !== undefined || ended) throw new Error("Malformed HLS segment");
                    pendingDuration = Number(line.slice("#EXTINF:".length).split(",", 1)[0]);
                    if (!Number.isFinite(pendingDuration) || pendingDuration <= 0) throw new Error("Invalid HLS duration");
                }
                else if (line === "#EXT-X-ENDLIST") ended = true;
                else if (!line.startsWith("#")) {
                    if (ended || !initUrl || pendingDuration === undefined) throw new Error("Malformed HLS segment timeline");
                    const end = duration + pendingDuration;
                    if (!Number.isFinite(end) || end <= duration || segments.length >= 100000) throw new Error("Invalid HLS timeline");
                    const url = safeMediaUrl(line, mediaUrl);
                    if (!url) throw new Error("HLS segment URL is not safe HTTPS");
                    segments.push({ url, start: duration, end });
                    duration = end;
                    pendingDuration = undefined;
                }
            }
            if (!initUrl || !segments.length || pendingDuration !== undefined || !ended) {
                throw new Error("Incomplete HLS VOD playlist");
            }
            return { initUrl, duration, segments };
        }
        removeVideoHandlers(video) {
            for (const [name, handler] of video?.__deckyMetadataTrailerHandlers ?? []) {
                video.removeEventListener(name, handler);
            }
            if (video) delete video.__deckyMetadataTrailerHandlers;
        }
        cleanupVideo(cancelPending = false) {
            this.exitCleanViewing();
            this.removeTrailerHints();
            this.restoreLogo();
            if (cancelPending) {
                this.metadataController?.abort();
                this.metadataController = undefined;
                this.requestToken += 1;
                this.pendingAppId = undefined;
                this.pendingTarget = undefined;
                this.pendingRequestToken = undefined;
            }
            this.removeVideoHandlers(this.currentVideo);
            this.activeCandidate?.controller.abort();
            this.activeSession?.dispose();
            this.activeCandidate = undefined;
            this.resumeAttemptCandidate = undefined;
            this.activeSession = undefined;
            this.currentMediaReady = false;
            if (this.fadeTimer) window.clearTimeout(this.fadeTimer);
            this.stopAudioFade();
            if (this.candidateWatchdog) window.clearTimeout(this.candidateWatchdog);
            this.fadeTimer = undefined;
            this.candidateWatchdog = undefined;
            const video = this.currentVideo;
            if (video?.isConnected) {
                video.pause();
                video.removeAttribute("src");
                video.load();
                video.remove();
            }
            this.currentVideo = undefined;
            this.restoreStatusBackdrop();
            this.currentTarget?.classList.remove(targetClass, homeTargetClass, readyClass);
            this.currentTarget = undefined;
            this.currentMediaSignature = undefined;
            document.querySelectorAll(`.${videoClass}`).forEach((element) => element.remove());
            document.querySelectorAll(`.${targetClass},.${homeTargetClass}`).forEach((element) =>
                element.classList.remove(targetClass, homeTargetClass, readyClass));
        }
    }
    const existing = window[runtimeKey];
    if (existing) {
        if (existing.product !== "decky-metadata-trailer") {
            return { status: rt("runtimeConflict"), runtimeMissing: true };
        }
        if (existing.ownerId === activeOwnerId && existing.version === runtimeVersion) {
            return existing.update(settings, activeRevision, activeIdentity, activeIgnFallback);
        }
        try { existing.destroy?.(); } catch { }
        if (window[runtimeKey] === existing) delete window[runtimeKey];
    }
    const runtime = new Runtime(settings, activeOwnerId, activeRevision, activeIgnFallback);
    window[runtimeKey] = runtime;
    runtime.mount();
    return runtime.snapshot();
}
