import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SettingsSectionHeader } from "./SettingsSectionHeader";

function walkTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkTsxFiles(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("SettingsSectionHeader", () => {
  it("renders SteamOS native SettingsDialogSubHeader with heading semantics and no bottom divider class", () => {
    const el = SettingsSectionHeader({ children: "Reports & tools", className: "extra" });
    expect(el.type).toBe("div");
    expect(el.props.className).toBe("SettingsDialogSubHeader extra");
    expect(el.props.role).toBe("heading");
    expect(el.props["aria-level"]).toBe(3);
    expect(el.props.children).toBe("Reports & tools");
  });

  it("ensures no production component uses @decky/ui DialogControlsSectionHeader", () => {
    const srcRoot = resolve(__dirname, "..");
    const offenders = walkTsxFiles(srcRoot).filter((file) => {
      if (file.endsWith("SettingsSectionHeader.tsx")) return false;
      return /\bDialogControlsSectionHeader\b/.test(readFileSync(file, "utf8"));
    });
    expect(offenders).toEqual([]);
  });
});
