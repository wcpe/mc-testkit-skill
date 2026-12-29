import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

SKILL = Path(__file__).resolve().parents[1]
REPO = SKILL.parents[1]
SCRIPT = SKILL / "scripts/mc_testkit.py"
sys.path.insert(0, str(SCRIPT.parent))
import mc_testkit


class Toolkit(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mc test ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def cli(self, *args, code=0, data=""):
        run = subprocess.run(
            [sys.executable, "-B", "-X", "utf8", str(SCRIPT), *args],
            cwd=self.root, input=data, capture_output=True, encoding="utf-8", timeout=15,
        )
        self.assertEqual(code, run.returncode, run.stderr)
        return run

    def test_manifests(self):
        manifests = []
        for host in (".", ".codex-plugin", ".claude-plugin", ".devin-plugin"):
            obj = json.loads((REPO / host / "plugin.json").read_text(encoding="utf-8"))
            manifests.append(obj)
            self.assertEqual(obj["version"], "0.22.0")
            self.assertEqual(obj["name"], "mc-testkit-skill" if host in (".", ".codex-plugin") else "mc-testkit")
            self.assertEqual(obj["license"], "MIT")
            self.assertEqual(obj["homepage"], "https://github.com/wcpe/mc-testkit-skill")
            self.assertEqual(obj["repository"], obj["homepage"])
            self.assertEqual(sorted(obj["keywords"]), sorted(manifests[0]["keywords"]))
            for cfg in (obj, obj.get("extensions", {}).get("com.openai", {})):
                self.assertFalse({"mcpServers", "hooks"} & cfg.keys())
        self.assertEqual(manifests[0]["$schema"], "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json")
        self.assertEqual(manifests[1]["skills"], "./skills/")
        for field in ("description", "author"):
            self.assertEqual(manifests[0][field], manifests[1][field])
        for path in (".mcp.json", ".codex-mcp.json", ".codex-plugin/mcp.json", "hooks.json",
                     "hooks/hooks.json", "hooks/codex.json", "mcp/mc-testkit-mcp.mjs"):
            self.assertFalse((REPO / path).exists(), path)

    def test_read_result_and_project_override(self):
        result = self.root / "other project/build/mc-testkit/results/quit-reconnect.properties"
        result.parent.mkdir(parents=True)
        result.write_text("status=FAIL\nmessage=重连超时\n", encoding="utf-8")
        out = self.cli("result", "quit-reconnect", "--project-dir", "other project")
        self.assertEqual(out.stdout, "status=FAIL\nmessage=重连超时\n")
        self.cli("result", "unrun", code=1)

    def test_scenario_cannot_escape_results(self):
        for value in ("../private", r"..\private", "A:stream"):
            with self.assertRaises(ValueError):
                mc_testkit.read_result(self.root, value)

    def test_task_listing_uses_project_wrapper_and_filters(self):
        project = self.root / "other project"
        project.mkdir()
        if os.name == "nt":
            script = project / "gradlew.bat"
            content = '@echo off\nif not "%*"==":tasks --all --console=plain" exit /b 1\n'
        else:
            script = project / "gradlew"
            content = '#!/bin/sh\n[ "$*" = ":tasks --all --console=plain" ] || exit 1\n'
        tasks = ["e2eSmoke", "serveServer", "stopServerServe", "prepareE2e", "npmInstallE2eBot",
                 "syncE2eRuntimeCache", "purgeE2eRuntimeCache"]
        script.write_text(content + "echo build\n" + "".join(f"echo {t}\n" for t in tasks), encoding="utf-8")
        script.chmod(0o755)
        self.assertEqual(self.cli("tasks", "--project-dir", str(project)).stdout.splitlines(), tasks)

    def test_task_listing_reports_wrapper_failure(self):
        self.cli("tasks", code=1)
        (self.root / ("gradlew.bat" if os.name == "nt" else "gradlew")).touch()
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "gradle")):
            with self.assertRaises(subprocess.CalledProcessError):
                mc_testkit.list_tasks(self.root)

    def test_gradle_contract(self):
        for name in ("build.gradle.kts", "settings.gradle", "settings.gradle.kts", "build.gradle"):
            file = self.root / name
            file.write_text('includeBuild(\n file("../mc-testkit")\n)', encoding="utf-8")
            self.assertIn("includeBuild", self.cli("check", name, code=2).stderr)
            file.write_text('includeBuild("../other")\nid("top.wcpe.mc-testkit")', encoding="utf-8")
            self.cli("check", name)

    def test_nested_include_build_stays_within_argument_boundaries(self):
        file = self.root / "settings.gradle.kts"
        for call in (
            'includeBuild(file(rootDir.resolve("../mc-testkit")))',
            'includeBuild(file(providers.gradleProperty("mc-testkit-dir").get()))',
            'includeBuild(\n file(rootDir.resolve("../a)b/mc-testkit"))\n)',
        ):
            file.write_text(call, encoding="utf-8")
            self.cli("check", file.name, code=2)
        file.write_text(
            'includeBuild(file(rootDir.resolve("../other(")))\n'
            'id("top.wcpe.mc-testkit")\n'
            '// includeBuild(file("../mc-testkit"))\n'
            'includeBuild(/* mc-testkit */ file("other"))', encoding="utf-8",
        )
        self.cli("check", file.name)

    def test_check_patch_additions_only(self):
        section = '*** Update File: build.gradle.kts\n@@\n-includeBuild("../mc-testkit")\n'
        docs = '*** Update File: README.md\n@@\n+includeBuild("../mc-testkit")\n'
        self.cli("check", "--patch", data=section + docs)
        self.cli("check", "--patch", data=docs + section + '+includeBuild("../mc-testkit")', code=2)

    def test_check_legacy_events(self):
        for key in ("content", "new_string", "new_str", "newText"):
            data = {"tool_input": {"path": "settings.gradle", key: "includeBuild('../mc-testkit')"}}
            self.cli("check", "--event", data=json.dumps(data), code=2)
        self.cli("check", "--event", data=json.dumps({"toolInput": {
            "filename": "build.gradle.kts", "changes": [{"new_str": "includeBuild('../mc-testkit')"}]
        }}), code=2)

    def test_contract_warning_is_nonblocking(self):
        payload = {"tool_input": {"filePath": r"e2e\bot\src\entry.js", "content": "E2E_READY"}}
        self.assertIn("冻结契约", self.cli("check", "--event", data=json.dumps(payload)).stderr)

    def test_version_refs(self):
        refs = json.loads((SKILL / "scripts/template-refs.json").read_text(encoding="utf-8"))
        self.assertEqual(len(refs), 30)
        self.assertEqual(refs["0.5.1"], "b5452ab454f1e2fe52535625c284db9fb07fc312")
        self.assertEqual(refs["0.22.0"], "b7106ad5b1df2a01dab766dd03972fc1655eb9fb")
        self.assertEqual(refs["0.23.1"], "28b817082c6b2da23a17cbd6ac482b77b6f95d0c")
        for version, sha in refs.items():
            self.assertRegex(sha, "^[0-9a-f]{40}$")
            self.assertEqual(mc_testkit.normalize_ref(version), sha)
            self.assertEqual(mc_testkit.normalize_ref("v" + version), sha)
        self.assertEqual(mc_testkit.normalize_ref("9.99.99"), "v9.99.99")
        for key in ("dev", "a" * 40):
            self.assertEqual(mc_testkit.normalize_ref(key), key)

    def test_docs_and_archive_agree(self):
        version = mc_testkit.DEFAULT_VERSION
        filename = f"mc-testkit-template-v{version}.zip"
        skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        command = (REPO / "commands/mc-testkit-init.md").read_text(encoding="utf-8")
        self.assertIn(mc_testkit.normalize_ref(version), skill)
        for text in (skill, command):
            self.assertIn(filename, text)
            self.assertIn("mc_testkit.py", text)
        with ZipFile(SKILL / "assets" / filename) as archive:
            self.assertIn("template/harness/src/main/kotlin/com/example/e2e/ScenarioName.kt", archive.namelist())

    def test_embedded_and_legacy_template(self):
        for dest, flags in [("current", []), ("legacy", ["--version", "0.18.0"])]:
            out = self.cli("template", "--source", "embedded", "--destination", dest, *flags)
            self.assertNotIn(str(self.root), out.stdout)
            self.assertTrue((self.root / dest / "harness/build.gradle.kts").is_file())
            self.assertTrue((self.root / dest / "bot/src/connectAndWait.js").is_file())
        self.assertTrue((self.root / "current/bot/src/scenarios/quitReconnect.js").is_file())
        self.assertTrue((self.root / "current/bot/test/quitReconnect.test.js").is_file())

    def test_template_preserves_user_files_until_ready(self):
        for name in ("e2e", "temp"):
            (self.root / name).mkdir()
            (self.root / name / "keep").touch()
        flags = ["template", "--source", "embedded", "--destination", "e2e", "--work-dir", "temp"]
        self.cli(*flags, code=1)
        self.cli(*flags, "--force", "--version", "9.9.9", code=1)
        self.assertTrue((self.root / "e2e/keep").exists())
        self.cli(*flags, "--force")
        self.assertTrue((self.root / "temp/keep").exists())
        self.assertTrue((self.root / "e2e/bot").is_dir())
        self.cli("template", "--destination", ".", "--source", "embedded", "--force", code=1)

    def test_sparse_checkout_with_local_git_fixture(self):
        source = self.root / "repo"
        source.mkdir()
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=source, encoding="utf-8").strip()
        git("init", "-q")
        (source / "template").mkdir()
        (source / "template/file.txt").write_text("test", encoding="utf-8")
        git("add", "template")
        git("-c", "user.name=fixture", "-c", "user.email=fixture@localhost",
            "-c", "commit.gpgSign=false", "commit", "-q", "-m", "fixture")
        git("tag", "v9.9.9")
        for i, version in enumerate([git("rev-parse", "HEAD"), "9.9.9"]):
            self.cli("template", "--source", "github", "--repo", str(source),
                     "--version", version, "--destination", f"copy-{i}")
            self.assertEqual((self.root / f"copy-{i}/file.txt").read_text(encoding="utf-8"), "test")
