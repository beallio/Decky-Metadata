#!/usr/bin/env python3
"""Publish a plugin's pull request builds for Decky Loader's Testing page.

Template version: 1
Source: https://github.com/beallio/decky-loader/tree/main/templates/plugin-pr-builds

Copy this file unchanged. The settings are in the workflow file. Each run makes the
`pr-builds` prerelease match the open pull requests, then writes `index.json`.
Builds are only read as data. Never run code from a build here: this job can write releases.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TEMPLATE_VERSION = 1
RELEASE_TAG = "pr-builds"
MAX_ZIP_BYTES = 256 * 1024 * 1024
MAX_UNPACKED_BYTES = 1024 * 1024 * 1024
MAX_FILES = 20_000
MAX_JSON_BYTES = 1024 * 1024
MAX_BUILDS = 100  # The loader refuses a longer index; the newest pull requests stay.


class BuildError(Exception):
    """This pull request has no build that can be published."""


class GitHub:
    """The GitHub calls that the publisher needs, through the `gh` command."""

    def __init__(self, repository: str, default_branch: str) -> None:
        self.repository = repository
        self.default_branch = default_branch

    def _gh(self, *args: str) -> bytes:
        result = subprocess.run(["gh", *args], check=False, capture_output=True)
        if result.returncode != 0:
            raise RuntimeError(f"gh {args[0]} failed: {result.stderr.decode().strip()}")
        return result.stdout

    def _api(self, path: str, *args: str) -> Any:
        return json.loads(self._gh("api", f"repos/{self.repository}/{path}", *args))

    def open_pulls(self) -> list[dict[str, Any]]:
        return self._api("pulls?state=open&per_page=100", "--paginate")

    def assets(self) -> dict[str, int]:
        """The name and ID of each release file. Makes the prerelease if it does not exist."""
        try:
            release = self._api(f"releases/tags/{RELEASE_TAG}")
        except RuntimeError as error:
            if "HTTP 404" not in str(error):
                raise
            self._gh(
                *("release", "create", RELEASE_TAG, "--repo", self.repository),
                *("--prerelease", "--latest=false", "--target", self.default_branch),
                *("--title", "Pull request test builds"),
                *("--notes", "Test builds for the Testing page in Decky Loader. Not a release."),
            )
            return {}
        assets = self._api(f"releases/{release['id']}/assets?per_page=100", "--paginate")
        return {asset["name"]: asset["id"] for asset in assets}

    def download_asset(self, asset_id: int) -> bytes:
        path = f"repos/{self.repository}/releases/assets/{asset_id}"
        return self._gh("api", path, "-H", "Accept: application/octet-stream")

    def upload(self, name: str, data: bytes) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, name)
            path.write_bytes(data)
            self._gh(
                *("release", "upload", RELEASE_TAG, str(path)),
                *("--repo", self.repository, "--clobber"),
            )

    def delete_asset(self, asset_id: int) -> None:
        self._gh("api", "-X", "DELETE", f"repos/{self.repository}/releases/assets/{asset_id}")

    def successful_runs(self, workflow: str, sha: str) -> list[dict[str, Any]]:
        """The passed pull request CI runs of a commit, newest first."""
        query = f"head_sha={sha}&event=pull_request&status=success&per_page=100"
        return self._api(f"actions/workflows/{workflow}/runs?{query}")["workflow_runs"]

    def artifacts(self, run_id: int, name: str) -> list[dict[str, Any]]:
        return self._api(f"actions/runs/{run_id}/artifacts?name={name}")["artifacts"]

    def download_artifact(self, artifact_id: int) -> bytes:
        return self._gh("api", f"repos/{self.repository}/actions/artifacts/{artifact_id}/zip")


def head_repository(pull: dict[str, Any]) -> str:
    # GitHub sends null when the fork was deleted.
    return ((pull["head"].get("repo") or {}).get("full_name") or "").lower()


def read_json(archive: zipfile.ZipFile, name: str) -> dict[str, Any]:
    try:
        info = archive.getinfo(name)
        if info.file_size > MAX_JSON_BYTES:
            raise BuildError(f"{name} is too large")
        value = json.loads(archive.read(info))
    except (KeyError, ValueError) as error:
        raise BuildError(f"{name} is missing or is not valid JSON") from error
    if not isinstance(value, dict):
        raise BuildError(f"{name} is not a JSON object")
    return value


def check_build(data: bytes, plugin_name: str, pr: int, sha: str) -> dict[str, Any]:
    """Check a plugin ZIP without unpacking it, and return the facts to publish."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        raise BuildError("the build is not a ZIP file") from error
    entries = archive.infolist()
    if len(entries) > MAX_FILES or sum(e.file_size for e in entries) > MAX_UNPACKED_BYTES:
        raise BuildError("the build has too many files or is too large")
    if len({entry.filename for entry in entries}) != len(entries):
        raise BuildError("the build has two files with the same name")
    folders = set()
    for entry in entries:
        parts = entry.filename.removesuffix("/").split("/")
        unsafe = "\\" in entry.filename or ":" in parts[0]
        if unsafe or any(part in ("", ".", "..") for part in parts):
            raise BuildError(f"the build has an unsafe path: {entry.filename!r}")
        if stat.S_ISLNK(entry.external_attr >> 16):
            raise BuildError(f"the build has a symbolic link: {entry.filename!r}")
        if len(parts) == 1 and not entry.is_dir():
            raise BuildError(f"{entry.filename!r} is outside the plugin folder")
        folders.add(parts[0])
    if len(folders) != 1:
        raise BuildError("the build must have exactly one top-level folder")

    folder = folders.pop()
    plugin = read_json(archive, f"{folder}/plugin.json")
    package = read_json(archive, f"{folder}/package.json")
    if plugin.get("name") != plugin_name:
        raise BuildError(f"plugin.json has the name {plugin.get('name')!r}, not {plugin_name!r}")
    flags = plugin.get("flags")
    if not isinstance(flags, list) or not all(isinstance(flag, str) for flag in flags):
        raise BuildError("plugin.json has no list of flags")
    if not isinstance(plugin.get("author"), str):
        raise BuildError("plugin.json has no author")
    api_version = plugin.get("api_version", 0)
    if type(api_version) is not int or api_version < 0:
        raise BuildError("plugin.json has an api_version that is not a number")
    version, suffix = package.get("version"), f"-dev.pr{pr}.g{sha[:7]}"
    if (
        not isinstance(version, str)
        or not re.fullmatch(r"[0-9][0-9A-Za-z.+-]{0,99}", version)
        or not version.endswith(suffix)
    ):
        raise BuildError(f"package.json has the version {version!r}; it must end in {suffix!r}")
    return {
        "pluginName": plugin_name,
        "packageName": str(package.get("name", "")),
        "version": version,
        "sourceVersion": version.removesuffix(suffix),
        "tag": f"v{version}",
        "channel": "dev",
        "sha256": hashlib.sha256(data).hexdigest(),
        "prNumber": pr,
        "headSha": sha,
        "root": "root" in flags,
    }


class Publisher:
    def __init__(self, github: Any, plugin: str, prefix: str, artifact: str, ci: str) -> None:
        self.github = github
        self.plugin = plugin
        self.prefix = prefix
        self.artifact = artifact
        self.ci = ci
        self.now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def names(self, pr: int) -> tuple[str, str, str]:
        base = f"{self.prefix}-pr-{pr}"
        return f"{base}.zip", f"{base}.zip.sha256", f"{base}.manifest.json"

    def fetch_artifact(self, pull: dict[str, Any]) -> bytes | None:
        """The CI artifact from the newest passed CI run, or None if there is no build."""
        for run in self.github.successful_runs(self.ci, pull["head"]["sha"]):
            source = ((run.get("head_repository") or {}).get("full_name") or "").lower()
            if source != head_repository(pull):
                continue
            for artifact in self.github.artifacts(run["id"], self.artifact):
                if artifact["expired"]:
                    continue
                if artifact["size_in_bytes"] > MAX_ZIP_BYTES:
                    raise BuildError("the CI artifact is too large")
                return self.github.download_artifact(artifact["id"])
        return None

    def read_build(self, artifact: bytes, pull: dict[str, Any]) -> tuple[bytes, dict[str, Any]]:
        """The plugin ZIP in a CI artifact, and the facts to publish."""
        name = f"{self.prefix}.zip"
        try:
            outer = zipfile.ZipFile(io.BytesIO(artifact))
            if name not in outer.namelist():
                raise BuildError(f"the CI artifact {self.artifact} has no {name}")
            if outer.getinfo(name).file_size > MAX_ZIP_BYTES:
                raise BuildError(f"{name} is too large")
            data = outer.read(name)
            return data, check_build(data, self.plugin, pull["number"], pull["head"]["sha"])
        except BuildError:
            raise
        except Exception as error:  # A damaged ZIP can cause many kinds of error.
            raise BuildError(f"the build cannot be read: {error!r}") from error

    def published(self, assets: dict[str, int], pull: dict[str, Any]) -> dict[str, Any] | None:
        """The manifest of the published build, if it is for the pull request's current commit."""
        names = self.names(pull["number"])
        if any(name not in assets for name in names):
            return None
        try:
            manifest = json.loads(self.github.download_asset(assets[names[2]]))
        except ValueError:
            return None
        # A manifest without "root" is from an older publisher; publish that build again.
        needed = {"headSha", "version", "root", "assetName", "sha256"}
        if not isinstance(manifest, dict) or not needed <= manifest.keys():
            return None
        return manifest if manifest["headSha"] == pull["head"]["sha"] else None

    def publish(
        self, assets: dict[str, int], pr: int, data: bytes, facts: dict[str, Any]
    ) -> dict[str, Any]:
        zip_name, sha_name, manifest_name = self.names(pr)
        manifest = {"schemaVersion": 1, "assetName": zip_name, "generatedAt": self.now, **facts}
        # Without a manifest, a build does not count as published. Remove the old one first and
        # add the new one last, so that a stop between the uploads is repaired by the next run.
        if manifest_name in assets:
            self.github.delete_asset(assets[manifest_name])
        self.github.upload(zip_name, data)
        self.github.upload(sha_name, f"{facts['sha256']}  {zip_name}\n".encode())
        self.github.upload(manifest_name, (json.dumps(manifest, indent=2) + "\n").encode())
        return manifest

    def index_entry(self, pull: dict[str, Any], manifest: dict[str, Any]) -> dict[str, Any]:
        repository = self.github.repository
        download = f"https://github.com/{repository}/releases/download/{RELEASE_TAG}"
        return {
            "pr": pull["number"],
            "title": pull["title"],
            "author": (pull.get("user") or {}).get("login", ""),
            "fork": head_repository(pull) != repository.lower(),
            "draft": bool(pull.get("draft")),
            "createdAt": pull["created_at"],
            "updatedAt": pull["updated_at"],
            "headSha": manifest["headSha"],
            "version": manifest["version"],
            "root": manifest["root"],
            "artifactUrl": f"{download}/{manifest['assetName']}",
            "sha256": manifest["sha256"],
        }

    def run(self, approve_pr: int | None = None, approve_sha: str = "") -> list[str]:
        """Publish, remove and index. Returns the problems; one bad build does not stop others."""
        errors = []
        repository = self.github.repository
        pulls = {pull["number"]: pull for pull in self.github.open_pulls()}
        assets = self.github.assets()

        if approve_pr is not None:
            pull = pulls.get(approve_pr)
            if pull is None:
                errors.append(f"PR #{approve_pr} is not open")
            elif head_repository(pull) == repository.lower():
                errors.append(f"PR #{approve_pr} is not from a fork and needs no approval")
            elif pull["head"]["sha"] != approve_sha:
                errors.append(f"PR #{approve_pr} is now at {pull['head']['sha']}; review it again")
            if errors:
                approve_pr = None

        # A GitHub error stops the run, here and below; to skip the pull request would remove its
        # good build, and a fork build would need approval again.
        published = {pr: self.published(assets, pull) for pr, pull in pulls.items()}
        builds, keep = [], {"index.json"}
        for pr, pull in sorted(pulls.items(), reverse=True):
            try:
                manifest = published[pr]
                fork = head_repository(pull) != repository.lower()
                if manifest is None and (not fork or pr == approve_pr):
                    artifact = self.fetch_artifact(pull)
                    if artifact is not None:
                        data, facts = self.read_build(artifact, pull)
                        manifest = self.publish(assets, pr, data, facts)
                        print(f"PR #{pr}: published {manifest['version']}")
                    elif pr == approve_pr:
                        raise BuildError(f"no passed CI run has the artifact {self.artifact}")
                if manifest is None:
                    print(f"PR #{pr}: no build for the current commit")
                    continue
                builds.append(self.index_entry(pull, manifest))
                keep.update(self.names(pr))
            except BuildError as error:
                errors.append(f"PR #{pr}: {error}")

        index = {
            "schemaVersion": 1,
            "pluginName": self.plugin,
            "repository": repository,
            "generatedAt": self.now,
            "builds": builds[:MAX_BUILDS],
        }
        self.github.upload("index.json", (json.dumps(index, indent=2) + "\n").encode())
        # Remove old files after the index, so that the index never lists a removed file.
        pattern = re.compile(re.escape(self.prefix) + r"-pr-\d+\.(zip|zip\.sha256|manifest\.json)")
        for name, asset_id in self.github.assets().items():
            if name not in keep and pattern.fullmatch(name):
                self.github.delete_asset(asset_id)
                print(f"removed {name}")
        return errors


def main() -> int:
    env = os.environ
    print(f"Plugin PR build template version {TEMPLATE_VERSION}")
    approve_pr = env.get("APPROVE_PR", "").strip()
    approve_sha = env.get("APPROVE_SHA", "").strip().lower()
    if bool(approve_pr) != bool(approve_sha):
        sys.exit("Enter both the pull request number and its commit, or neither")
    if approve_pr and not (approve_pr.isdecimal() and re.fullmatch(r"[0-9a-f]{40}", approve_sha)):
        sys.exit("Enter a pull request number and the full 40-digit commit")
    if not re.fullmatch(r"[0-9A-Za-z._-]+", env["ASSET_PREFIX"]):
        sys.exit("ASSET_PREFIX can only have letters, digits, dots, underscores and hyphens")
    publisher = Publisher(
        GitHub(env["GITHUB_REPOSITORY"], env["DEFAULT_BRANCH"]),
        plugin=env["PLUGIN_NAME"],
        prefix=env["ASSET_PREFIX"],
        artifact=env["ARTIFACT_NAME"],
        ci=env["CI_WORKFLOW"],
    )
    errors = publisher.run(int(approve_pr) if approve_pr else None, approve_sha)
    for error in errors:
        print(f"::error::{error}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
