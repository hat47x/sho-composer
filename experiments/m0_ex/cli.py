"""Offline Research Index experiment; NOT the SHO production CLI.

Requires markdown-it-py==4.2.0. No source URL is fetched.
"""
import argparse
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import sys
from markdown_it import MarkdownIt

class InputConflict(ValueError):
    """Revision is stale or source line no longer matches."""

class SourceChangedAfterPublication(InputConflict):
    """The new working file exists, but the source changed during the operation."""

    def __init__(self, output_path: Path, observed_sha256: str):
        self.output_path = str(output_path)
        self.observed_sha256 = observed_sha256
        super().__init__("Source changed after working copy creation; output retained for reconciliation")

class WorkingCopyPublicationUncertain(OSError):
    """A working copy may have been published, but its contents/state are not verified."""

    def __init__(self, output_path: Path, reason: str):
        self.output_path = str(output_path)
        super().__init__(reason)

def inspect(raw: bytes, preset: str = "commonmark") -> dict:
    if preset not in {"commonmark", "default"}:
        raise ValueError("Unsupported parser preset")
    parents, links, headings = [], [], []
    next_heading_level = None
    for token in MarkdownIt(preset).parse(raw.decode("utf-8")):
        if token.type == "heading_open":
            next_heading_level = int(token.tag[1:])
        elif token.type == "list_item_open":
            parents.append(token.map[0] + 1)
        elif token.type == "list_item_close":
            parents.pop()
        elif token.type == "inline":
            if next_heading_level is not None:
                headings = [(level, title) for level, title in headings
                            if level < next_heading_level]
                headings.append((next_heading_level, token.content))
                next_heading_level = None
            children = token.children or []
            for i, child in enumerate(children):
                if child.type != "link_open":
                    continue
                label_parts = []
                for part in children[i + 1:]:
                    if part.type == "link_close":
                        break
                    if part.type in {"text", "code_inline", "image"}:
                        label_parts.append(part.content)
                links.append({
                    "ordinal": len(links) + 1,
                    "label": "".join(label_parts),
                    "href": child.attrGet("href"),
                    "headingPath": [title for _, title in headings],
                    "blockStartLine": token.map[0] + 1 if token.map else None,
                    "listItemStartLine": parents[-1] if parents else None,
                    "parentListItemStartLine": parents[-2] if len(parents) > 1 else None,
                })
    return {
        "sourceSha256": sha256(raw).hexdigest(),
        "sourceByteLength": len(raw),
        "parser": "markdown-it-py",
        "parserVersion": version("markdown-it-py"),
        "parserPreset": preset,
        "indexScope": "markdown-it link_open tokens only",
        "coverage": {
            "parsedMarkdownLinkTokens": True,
            "allDocumentReferencesEnumerated": False,
            "renderedAnchorsObserved": False,
            "externalSourcesAcquired": False,
        },
        "linkOccurrences": links,
        "linkOccurrenceCount": len(links),
        "distinctHrefCandidates": list(dict.fromkeys(l["href"] for l in links)),
    }

def revise_to_new_file(source: Path, output: Path, expected_sha256: str,
                       line: int, expected_line: str, replacement_line: str) -> dict:
    """Write to a NEW working file only, not in place.

    Local experiment; no atomic cross-process CAS or crash-safe publication.
    """
    if line < 1 or any("\n" in s or "\r" in s for s in (expected_line, replacement_line)):
        raise ValueError("Expected positive line and single-line edits")
    if source.resolve() == output.resolve():
        raise ValueError("Output must be separate from the source")
    raw = source.read_bytes()
    digest = sha256(raw).hexdigest()
    if digest != expected_sha256:
        raise InputConflict("Source SHA-256 does not match expected revision")
    rows = raw.splitlines(keepends=True)
    if line > len(rows):
        raise InputConflict("Selected line is outside the source")
    selected = rows[line - 1]
    ending = b"\r\n" if selected.endswith(b"\r\n") else (
        selected[-1:] if selected.endswith((b"\n", b"\r")) else b"")
    actual = selected[:-len(ending)] if ending else selected
    if actual != expected_line.encode("utf-8"):
        raise InputConflict("Selected line text has changed")
    rows[line - 1] = replacement_line.encode("utf-8") + ending
    changed = b"".join(rows)
    # This reduces a known race window; it does NOT implement a cross-process CAS.
    if source.read_bytes() != raw:
        raise InputConflict("Source changed after validation, before output creation")
    opened_output = False
    try:
        with output.open("xb") as stream:
            opened_output = True
            stream.write(changed)
            stream.flush()
        if output.read_bytes() != changed:
            raise OSError("Working copy differs after reopening")
    except OSError as exc:
        if opened_output:
            raise WorkingCopyPublicationUncertain(output, str(exc)) from exc
        raise
    try:
        observed = source.read_bytes()
    except OSError as exc:
        raise WorkingCopyPublicationUncertain(output, "Source recheck failed: " + str(exc)) from exc
    if observed != raw:
        # Do not treat a published output as a clean success when the base moved.
        # Preserve the new file; return a distinct partially-completed outcome.
        raise SourceChangedAfterPublication(output, sha256(observed).hexdigest())
    return {
        "sourceSha256": digest, "workingCopySha256": sha256(changed).hexdigest(),
        "workingCopyPath": str(output), "sourceLeftUnchanged": True
    }

def main(argv=None):
    p = argparse.ArgumentParser(description="Offline Research Index EXPERIMENT, not SHO")
    sub = p.add_subparsers(dest="action", required=True)
    a = sub.add_parser("inspect")
    a.add_argument("--input", type=Path, required=True)
    a.add_argument("--preset", choices=("commonmark", "default"), default="commonmark")
    b = sub.add_parser("revise-line")
    b.add_argument("--input", type=Path, required=True)
    b.add_argument("--output", type=Path, required=True)
    b.add_argument("--expected-sha256", required=True)
    b.add_argument("--line", type=int, required=True)
    b.add_argument("--expected-line", required=True)
    b.add_argument("--replacement-line", required=True)
    args = p.parse_args(argv)
    try:
        if args.action == "inspect":
            value = inspect(args.input.read_bytes(), args.preset)
        else:
            value = revise_to_new_file(args.input, args.output, args.expected_sha256,
                                       args.line, args.expected_line, args.replacement_line)
        print(json.dumps(value, ensure_ascii=False, indent=2))
        return 0
    except SourceChangedAfterPublication as exc:
        print(json.dumps({
            "error": type(exc).__name__, "message": str(exc),
            "workingCopyPath": exc.output_path, "workingCopyCreated": True,
            "observedSourceSha256": exc.observed_sha256,
            "reconciliationRequired": True,
        }, ensure_ascii=False), file=sys.stderr)
        return 3
    except WorkingCopyPublicationUncertain as exc:
        print(json.dumps({
            "error": type(exc).__name__, "message": str(exc),
            "workingCopyPath": exc.output_path, "workingCopyMayExist": True,
            "reconciliationRequired": True,
            "effectStatus": "partial_or_unknown",
        }, ensure_ascii=False), file=sys.stderr)
        return 4
    except (InputConflict, OSError, UnicodeError, ValueError) as exc:
        print(json.dumps({"error": type(exc).__name__, "message": str(exc)},
                         ensure_ascii=False), file=sys.stderr)
        return 2

if __name__ == "__main__":
    raise SystemExit(main())
