"""mc-testkit 按需命令。仅使用 Python 3.9+ 标准库。"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_VERSION = "0.23.1"
TASK = re.compile(r"^(e2e|serve|stop|prepareE2e|npmInstallE2eBot|syncE2eRuntimeCache|purgeE2eRuntimeCache)")
BUILD = re.compile(r"(^|/)(build|settings)\.gradle(\.kts)?$", re.I)
GRADLE_TOKEN = re.compile(
    r'//[^\n]*|/\*[\s\S]*?\*/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'
    r"'(?:\\.|[^'\\])*'|\bincludeBuild\s*\(|[()]|mc-testkit", re.I,
)
HARNESS = re.compile(r"(^|/)e2e/(harness|bot)/|McTestkitE2eHarness|ScenarioName|connectAndWait", re.I)
CONTRACT = re.compile(r"MC_TESTKIT_E2E_|E2E_READY|E2E_STRESS_RESULT|E2E_DISCONNECT_NOW|E2E_UI_TOKEN|E2E_CMD|__mc_testkit_serve__")


def read_result(project, scenario):
    if not scenario.strip() or scenario in (".", "..") or re.search(r"[/\\:\x00]", scenario):
        raise ValueError("请传入场景 id，不能使用路径")
    file = project / "build/mc-testkit/results" / (scenario + ".properties")
    if file.is_symlink() or not file.is_file():
        raise ValueError(f"找不到场景 {scenario} 的结果文件，请确认桩已写出结果")
    print(file.read_text(encoding="utf-8"), end="")


def list_tasks(project):
    wrapper = project.resolve() / ("gradlew.bat" if os.name == "nt" else "gradlew")
    if not wrapper.is_file():
        raise ValueError("指定的项目目录没有 Gradle Wrapper")
    result = subprocess.run(
        [str(wrapper), ":tasks", "--all", "--console=plain"], cwd=project,
        stdout=subprocess.PIPE, encoding="utf-8", errors="replace", check=True,
    )
    tasks = [line.strip() for line in result.stdout.splitlines() if TASK.match(line.strip())]
    print("\n".join(tasks) or "没找到 mc-testkit 任务，请确认插件已应用且已声明场景")


def patch_entries(text):
    """按文件收集新增行，删除违规语句时不应反向阻止。"""
    entries = []
    current = None
    for line in text.splitlines():
        header = re.match(r"^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$", line)
        if header:
            current = []
            entries.append((header[1].strip(), current))
        elif line.startswith("*** End Patch"):
            current = None
        elif line.startswith("+") and current is not None:
            current.append(line[1:])
    return [(path, "\n".join(lines)) for path, lines in entries]


def event_entries(payload):
    if not isinstance(payload, dict):
        raise ValueError("请输入编辑事件 JSON 对象")
    tool = payload.get("tool_input") or payload.get("toolInput") or payload
    if not isinstance(tool, dict):
        raise ValueError("请输入有效的编辑内容")
    fields = ("content", "new_string", "new_str", "newText", "text", "patch", "input", "diff")
    edits = [tool]
    for key in ("edits", "changes", "replacements"):
        if isinstance(tool.get(key), list):
            edits.extend(item for item in tool[key] if isinstance(item, dict))
    text = "\n".join(e[k] for e in edits for k in fields if isinstance(e.get(k), str))
    paths = ("file_path", "filePath", "path", "notebook_path", "filename")
    path = next((tool[k] for k in paths if isinstance(tool.get(k), str)), "")
    return patch_entries(text) or [(path, text)]


def includes_mc_testkit(text):
    """按括号配对限定 includeBuild 的参数范围，忽略注释及字符串中的括号。"""
    depth = 0
    matched = False
    for token in GRADLE_TOKEN.finditer(text):
        value = token.group().lower()
        if value.startswith(("/*", "//")):
            continue
        if value.startswith("includebuild") or (depth and value == "("):
            depth += 1
        elif depth and value == ")":
            depth -= 1
            if not depth and matched:
                return True
        elif depth and "mc-testkit" in value:
            matched = True
    return False


def check(entries):
    denied = False
    reminded = set()
    for path, text in entries:
        path = path.replace("\\", "/")
        if (not path or BUILD.search(path)) and includes_mc_testkit(text):
            print(f"{path} 禁用 includeBuild 引入 mc-testkit，请从 Maven 引用 top.wcpe.mc-testkit。", file=sys.stderr)
            denied = True
        if path not in reminded and HARNESS.search(path) and CONTRACT.search(text):
            print(f"{path} 涉及冻结契约名，请确认桩、bot 与编排使用相同名称。", file=sys.stderr)
            reminded.add(path)
    return 2 if denied else 0


def normalize_ref(version):
    refs = json.loads((ROOT / "scripts/template-refs.json").read_text(encoding="utf-8"))
    version = version.strip()
    if version.removeprefix("v") in refs:
        return refs[version.removeprefix("v")]
    return f"v{version}" if re.fullmatch(r"\d+\.\d+\.\d+(?:[-+].*)?", version) else version


def github_template(repo, version, destination):
    ref = normalize_ref(version)
    pinned = re.fullmatch(r"[0-9a-fA-F]{40}", ref)
    clone = ["git", "clone", "--filter=blob:none", "--sparse"]
    if not pinned:
        clone.extend(["--depth", "1", "--branch", ref])
    subprocess.run([*clone, "--", repo, str(destination)], check=True)
    if pinned:
        subprocess.run(["git", "checkout", ref], cwd=destination, check=True)
    subprocess.run(["git", "sparse-checkout", "set", "template"], cwd=destination, check=True)
    source = destination / "template"
    if source.is_symlink() or any(p.is_symlink() for p in source.rglob("*")):
        raise ValueError("模板中不能包含符号链接")
    return source


def template(args):
    target = args.destination.absolute()
    if target.is_symlink() or target.resolve() in (Path.cwd(), *Path.cwd().parents, ROOT, *ROOT.parents, Path.home()):
        raise ValueError("不能覆盖当前目录、技能目录、上级目录或符号链接")
    if target.exists() and not args.force:
        raise ValueError("目标已存在，请确认可覆盖后再加 --force")
    if args.work_dir:
        if args.work_dir.resolve().is_relative_to(target.resolve()):
            raise ValueError("临时目录不能位于目标目录中")
        args.work_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.work_dir) as temp:
        if args.source == "embedded":
            if not re.fullmatch(r"\d+\.\d+\.\d+", args.version):
                raise ValueError("内置快照需要数字版本号")
            archive = ROOT / "assets" / f"mc-testkit-template-v{args.version}.zip"
            if not archive.is_file():
                raise ValueError(f"找不到内置模板快照 {archive.name}")
            with ZipFile(archive) as z:
                for name in z.namelist():
                    if not name.startswith("template/") or ".." in name.split("/") or "\\" in name:
                        raise ValueError("快照条目不在 template/ 内")
                z.extractall(temp)
            source = Path(temp) / "template"
            print(f"使用内置模板快照 {archive.name}")
        else:
            source = github_template(args.repo, args.version, Path(temp) / "upstream")
        if not source.is_dir():
            raise ValueError("缺少 template/ 目录")
        target.parent.mkdir(parents=True, exist_ok=True)
        # 只在模板准备成功后替换用户指定的目标，保留调用方工作目录中的其他内容。
        with TemporaryDirectory(dir=target.parent) as stage:
            prepared = Path(stage) / "new"
            shutil.copytree(source, prepared)
            previous = None
            if target.exists():
                if not args.force:
                    raise ValueError("目标已存在")
                previous = Path(stage).with_suffix(".old")
                target.rename(previous)
            try:
                prepared.rename(target)
            except OSError:
                if previous:
                    previous.rename(target)
                raise
            if previous:
                if previous.is_dir():
                    shutil.rmtree(previous)
                else:
                    previous.unlink()
    print(f"已复制 mc-testkit 模板到 {target.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="action", required=True)
    result = modes.add_parser("result", help="读取场景 properties 文件")
    result.add_argument("scenario")
    tasks = modes.add_parser("tasks", help="通过项目 Gradle Wrapper 列出生成任务")
    for mode in (result, tasks):
        mode.add_argument("--project-dir", type=Path, default=Path.cwd())
    guard = modes.add_parser("check", help="检查指定文件、补丁或编辑数据")
    guard.add_argument("files", nargs="*", type=Path)
    formats = guard.add_mutually_exclusive_group()
    formats.add_argument("--patch", action="store_true", help="从 stdin 读取 apply_patch 文本")
    formats.add_argument("--event", action="store_true", help="从 stdin 读取编辑事件 JSON")
    copy = modes.add_parser("template", help="按已确认的来源复制模板")
    copy.add_argument("--source", required=True, choices=["embedded", "github"])
    copy.add_argument("--destination", required=True, type=Path)
    copy.add_argument("--version", default=DEFAULT_VERSION)
    copy.add_argument("--work-dir", type=Path)
    copy.add_argument("--repo", default="https://github.com/wcpe/mc-testkit")
    copy.add_argument("--force", action="store_true")
    args = parser.parse_args()
    if args.action == "result":
        read_result(args.project_dir, args.scenario)
    elif args.action == "tasks":
        list_tasks(args.project_dir)
    elif args.action == "check":
        if bool(args.files) == (args.patch or args.event):
            parser.error("check 需要文件路径、--patch 或 --event 之一")
        if args.patch:
            return check(patch_entries(sys.stdin.read()))
        if args.event:
            return check(event_entries(json.load(sys.stdin)))
        return check((str(p), p.read_text(encoding="utf-8-sig")) for p in args.files)
    else:
        template(args)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, BadZipFile, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"mc-testkit 操作失败：{exc}")
