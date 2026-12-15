import React from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { PlaytimeSession } from "../api";

type TestElement = React.ReactElement<Record<string, unknown>>;

const originalTz = process.env.TZ;

const mocks = vi.hoisted(() => ({
  hookCursor: 0,
  states: [] as unknown[],
  showModal: vi.fn(),
  updateSession: vi.fn(),
  refreshOverview: vi.fn(async () => undefined),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] => {
      const index = mocks.hookCursor++;
      if (!(index in mocks.states)) mocks.states[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [mocks.states[index] as T, (next) => {
        mocks.states[index] = typeof next === "function" ? (next as (previous: T) => T)(mocks.states[index] as T) : next;
      }];
    },
  };
});

vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  ConfirmModal: "ConfirmModal",
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  Field: "Field",
  Focusable: "Focusable",
  NavEntryPositionPreferences: { PREFERRED_CHILD: 4 },
  TextField: "TextField",
  ToggleField: "ToggleField",
  ScrollPanel: "div",
  findModuleExport: vi.fn(() => null),
  showModal: mocks.showModal,
}));

vi.mock("../../i18n", () => {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = (value: Date | number) => {
    const date = new Date(value);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  };
  const clock = (value: Date | number) => {
    const date = new Date(value);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const templates: Record<string, string> = {
    "playtimeCore.units.daysShort": "{{value}} d",
    "playtimeCore.units.hoursShort": "{{value}} h",
    "playtimeCore.units.minutesShort": "{{value}} min",
    "playtimeCore.units.secondsShort": "{{value}} s",
  };
  const translate = (key: string, options?: Record<string, unknown>) => {
    const template = templates[key] ?? key;
    return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => (
      options && name in options ? String(options[name]) : match
    ));
  };
  return {
    useT: () => translate,
    t: translate,
    formatNumber: (value: number) => String(value),
    formatDate: (value: Date | number) => `D(${stamp(value)})`,
    formatTime: (value: Date | number) => `T(${clock(value)})`,
    formatDateTime: (value: Date | number) => `DT(${stamp(value)} ${clock(value)})`,
    translateBackendError: (cause: unknown) => `error:${cause instanceof Error ? cause.message : String(cause)}`,
  };
});
vi.mock("../api", () => ({ updateSession: mocks.updateSession, deleteSession: vi.fn() }));
vi.mock("../controller", () => ({ playtimeController: { refreshOverview: mocks.refreshOverview } }));
// Keeps the dialog's owner hook out of this focused harness; dialog opening is not under test.
vi.mock("./ownedModals", () => ({ useOwnedModals: () => mocks.showModal }));

import {
  buildSessionIso,
  formatSessionWindowLabel,
  parseSessionDateTime,
  SessionEditModal,
} from "./SessionEditModal";

const session: PlaytimeSession = {
  sessionId: "sess-1",
  date: "2026-01-02T10:00:00",
  duration: 1800,
  migrated: null,
  checksum: null,
};
const displayTime = { showTimeInHours: true, showSeconds: false };

function nodes(value: React.ReactNode): TestElement[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(value)) return [];
  const element = value as TestElement;
  if (typeof element.type === "function") {
    return nodes((element.type as (props: Record<string, unknown>) => React.ReactNode)(element.props));
  }
  return [element, ...nodes(element.props.children as React.ReactNode)];
}

function makeProps(overrides: Partial<React.ComponentProps<typeof SessionEditModal>> = {}): React.ComponentProps<typeof SessionEditModal> {
  return {
    gameName: "Example Game",
    session,
    isRemote: false,
    displayTime,
    onSaved: vi.fn(),
    onDeleted: vi.fn(),
    closeModal: vi.fn(),
    ...overrides,
  };
}

function view(props: React.ComponentProps<typeof SessionEditModal>): TestElement[] {
  mocks.hookCursor = 0;
  return nodes(SessionEditModal(props));
}

function nudge(tree: TestElement[], deltaMinutes: number): void {
  (tree.find((node) => node.props["data-session-nudge"] === deltaMinutes)!.props.onClick as () => void)();
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

beforeAll(() => {
  // `buildSessionIso` and the window label use local Date constructors; pin DST-observing local time.
  process.env.TZ = "America/New_York";
});

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

beforeEach(() => {
  mocks.hookCursor = 0;
  mocks.states = [];
  mocks.showModal.mockReset();
  mocks.showModal.mockReturnValue({ Close: vi.fn() });
  mocks.updateSession.mockReset();
  mocks.updateSession.mockResolvedValue({ sessionId: "sess-1", replacedRemote: false });
  mocks.refreshOverview.mockClear();
});

describe("SessionEditModal", () => {
  it("keeps Save disabled until a real local date and start time replace the original", () => {
    const props = makeProps();
    let tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);

    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionDateLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "2026-02-30" },
    });
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);
    expect(tree.some((node) => node.props.children === "playtimeScreens.invalidDateTime")).toBe(true);

    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "25:00" },
    });
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);

    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionDateLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "2028-02-29" },
    });
    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "10:00" },
    });
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(false);
  });

  it("enables Reset after an invalid date or time edit while keeping Save disabled", () => {
    const props = makeProps();
    let tree = view(props);
    const date = () => tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionDateLabel")!;
    const start = () => tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!;
    const reset = () => tree.find((node) => node.type === "ButtonItem" && node.props["data-session-action"] === "reset")!;
    expect(reset().props.disabled).toBe(true);

    (date().props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "2026-02-30" } });
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);
    expect(reset().props.disabled).toBe(false);

    (reset().props.onClick as () => void)();
    tree = view(props);
    expect(date().props.value).toBe("2026-01-02");
    expect(start().props.value).toBe("10:00");
    expect(reset().props.disabled).toBe(true);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);

    (start().props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "25:00" } });
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);
    expect(reset().props.disabled).toBe(false);
  });

  it("preserves seconds in original, delta and new duration summaries", () => {
    const props = makeProps({ session: { ...session, duration: 45 } });
    let tree = view(props);
    const summaryValues = () => tree
      .filter((node) => String(node.props.className ?? "").includes("__adj-summary-value"))
      .map((node) => node.props.children);
    const delta = () => tree.find((node) => String(node.props.className ?? "").includes("__adj-summary-delta"))!.props.children;
    expect(summaryValues()).toEqual(["45 s", "45 s"]);
    expect(delta()).toBe("playtimeScreens.noChange");

    (tree.find((node) => node.type === "ToggleField" && node.props["data-session-action"] === "toggle-exact")!.props.onChange as (checked: boolean) => void)(true);
    tree = view(props);
    const setExact = (label: string, value: string) => {
      (tree.find((node) => node.type === "TextField" && node.props.label === label)!.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value } });
      tree = view(props);
    };
    setExact("playtimeScreens.seconds", "0");
    setExact("playtimeScreens.minutes", "1");
    expect(summaryValues()).toEqual(["45 s", "1 min"]);
    expect(delta()).toBe("+15 s");
    setExact("playtimeScreens.seconds", "15");
    expect(summaryValues()).toEqual(["45 s", "1 min 15 s"]);
    expect(delta()).toBe("+30 s");
  });

  it("resets the original date, start time and duration together", async () => {
    const props = makeProps();
    let tree = view(props);
    const date = () => tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionDateLabel")!;
    const start = () => tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!;

    (date().props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "2026-01-03" } });
    nudge(tree, 15);
    tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(false);

    const resetBtn = tree.find((node) => node.type === "ButtonItem" && node.props["data-session-action"] === "reset")!;
    expect(resetBtn.props.disabled).toBe(false);
    (resetBtn.props.onClick as () => void)();
    tree = view(props);
    expect(date().props.value).toBe("2026-01-02");
    expect(start().props.value).toBe("10:00");
    expect(tree.find((node) => node.type === "ButtonItem" && node.props["data-session-action"] === "reset")!.props.disabled).toBe(true);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);

    (start().props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "11:00" } });
    tree = view(props);
    (tree.find((node) => node.type === "ConfirmModal")!.props.onOK as () => void)();
    await flush();
    expect(mocks.updateSession).toHaveBeenCalledWith({
      session_id: "sess-1",
      date_time: "2026-01-02T11:00:00",
      duration: 1800,
    });
  });

  it("keeps the editor open when the delete confirmation is cancelled", () => {
    const props = makeProps();
    const closeDialog = vi.fn();
    mocks.showModal.mockReturnValueOnce({ Close: closeDialog });
    const tree = view(props);
    expect(tree.some((node) => node.type === "ToggleField" && node.props["data-session-action"] === "toggle-exact")).toBe(true);
    (tree.find((node) => node.type === "ButtonItem" && node.props["data-session-action"] === "delete")!.props.onClick as () => void)();

    const dialog = mocks.showModal.mock.calls[0]![0] as TestElement;
    expect(dialog.type).toBe("ConfirmModal");
    expect(dialog.props.focusButton).toBe("secondary");
    (dialog.props.onCancel as () => void)();
    expect(closeDialog).toHaveBeenCalledOnce();
    expect(props.closeModal).not.toHaveBeenCalled();
  });

  it("keeps sub-minute sessions editable without sending a zero duration", async () => {
    const props = makeProps({ session: { ...session, duration: 30 } });
    let tree = view(props);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(true);

    nudge(tree, -60);
    tree = view(props);
    const modal = tree.find((node) => node.type === "ConfirmModal")!;
    expect(modal.props.bOKDisabled).toBe(false);
    await (modal.props.onOK as () => void)();
    expect(mocks.updateSession).toHaveBeenCalledWith(expect.objectContaining({ duration: 1 }));
  });

  it("keeps local wall clock across midnight and both DST transitions", () => {
    expect(buildSessionIso("2026-12-31", "00:00", 0)).toBe("2026-12-31T00:00:00");
    expect(buildSessionIso("2027-01-01", "0:00", 0)).toBe("2027-01-01T00:00:00");
    expect(formatSessionWindowLabel("2026-12-31T23:50:00", 1800))
      .toBe("D(2026-12-31) · T(23:50) – DT(2027-01-01 00:20)");

    // 02:30 does not exist locally on spring-forward day; store the wall clock without shifting it.
    expect(buildSessionIso("2026-03-08", "02:30", 0)).toBe("2026-03-08T02:30:00");
    expect(formatSessionWindowLabel("2026-03-08T01:50:00", 1800))
      .toBe("D(2026-03-08) · T(01:50) – T(03:20)");

    // A one-hour session through fall-back ends at the same wall clock on the repeated hour.
    expect(formatSessionWindowLabel("2026-11-01T01:30:00", 3600))
      .toBe("D(2026-11-01) · T(01:30) – T(01:30)");
  });

  it("keeps second precision when parsing and building session timestamps", () => {
    expect(parseSessionDateTime("2026-12-31T23:59:07")).toEqual({
      datePart: "2026-12-31",
      timePart: "23:59",
      secondsPart: 7,
    });
    expect(parseSessionDateTime("2026-12-31T23:59:07.512").secondsPart).toBe(7);
    expect(buildSessionIso("2026-12-31", "23:59", 7)).toBe("2026-12-31T23:59:07");
    expect(buildSessionIso("2026-12-31", "10:00", 59)).toBe("2026-12-31T10:00:59");
  });

  it("marks remote sessions and keeps exact recorded seconds when only the date changes", async () => {
    const onSaved = vi.fn();
    const props = makeProps({ session: { ...session, duration: 3625 }, isRemote: true, onSaved });
    let tree = view(props);
    expect(tree.some((node) => node.props.children === "playtimeScreens.editSessionRemoteNotice")).toBe(true);

    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionDateLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "2026-01-03" },
    });
    tree = view(props);
    mocks.updateSession.mockResolvedValueOnce({ sessionId: "sess-1", replacedRemote: true });
    (tree.find((node) => node.type === "ConfirmModal")!.props.onOK as () => void)();
    await flush();

    expect(mocks.updateSession).toHaveBeenCalledWith({
      session_id: "sess-1",
      date_time: "2026-01-03T10:00:00",
      duration: 3625,
    });
    expect(onSaved).toHaveBeenCalledWith(true, "sess-1");
    expect(props.closeModal).toHaveBeenCalledOnce();
  });

  it("keeps the edited draft visible after a failed save and retries the same values", async () => {
    const onSaved = vi.fn();
    const props = makeProps({ onSaved });
    let tree = view(props);
    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: "10:15" },
    });
    tree = view(props);
    nudge(tree, 5);
    tree = view(props);

    mocks.updateSession.mockRejectedValueOnce(new Error("offline"));
    (tree.find((node) => node.type === "ConfirmModal")!.props.onOK as () => void)();
    await flush();
    tree = view(props);

    expect(tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!.props.value).toBe("10:15");
    expect(tree.some((node) => node.props.children === "error:offline")).toBe(true);
    expect(tree.find((node) => node.type === "ConfirmModal")!.props.bOKDisabled).toBe(false);
    expect(onSaved).not.toHaveBeenCalled();
    expect(props.closeModal).not.toHaveBeenCalled();

    mocks.updateSession.mockResolvedValueOnce({ sessionId: "sess-1", replacedRemote: false });
    (tree.find((node) => node.type === "ConfirmModal")!.props.onOK as () => void)();
    await flush();

    expect(mocks.updateSession).toHaveBeenLastCalledWith({
      session_id: "sess-1",
      date_time: "2026-01-02T10:15:00",
      duration: 2100,
    });
    expect(onSaved).toHaveBeenCalledWith(false, "sess-1");
    expect(props.closeModal).toHaveBeenCalledOnce();
  });
});
