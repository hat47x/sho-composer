"""M0-EX experiment tests against independently fixed RI-L0-01 fixture."""
import json
from contextlib import redirect_stderr
from io import StringIO
from hashlib import sha256
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from experiments.m0_ex.cli import InputConflict, SourceChangedAfterPublication, inspect, main, revise_to_new_file

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "plan/research/fixtures/RI-L0-01.md"

class M0ExperimentTests(unittest.TestCase):
    def setUp(self):
        self.raw = FIXTURE.read_bytes()

    def test_fixed_links_and_independent_occurrences(self):
        result = inspect(self.raw)
        self.assertEqual(result["linkOccurrenceCount"], 5)
        self.assertEqual(len(result["distinctHrefCandidates"]), 4)
        links = result["linkOccurrences"]
        self.assertEqual([x["label"] for x in links],
                         ["論文A", "補足B", "論文A", "論文C", "実装D"])
        self.assertEqual([x["headingPath"] for x in links],
                         [["計算アルゴリズム研究"]] * 5)
        self.assertEqual([x["href"] for x in links], [
            "https://example.org/a", "https://example.org/b",
            "https://example.org/a", "https://example.org/c", "https://example.org/d"])
        self.assertEqual([x["blockStartLine"] for x in links], [4, 5, 6, 9, 9])
        self.assertEqual(links[1]["parentListItemStartLine"], 4)
        self.assertEqual(links[0]["parentListItemStartLine"], 3)
        self.assertEqual(links[2]["listItemStartLine"], 6)
        self.assertFalse(result["coverage"]["allDocumentReferencesEnumerated"])
        self.assertFalse(result["coverage"]["externalSourcesAcquired"])

    def test_no_network_from_inspection(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("network attempted by inspect")
        with patch.object(socket.socket, "connect", forbidden):
            inspect(self.raw, "commonmark")

    def test_local_copy_revision_and_reopen(self):
        previous = sha256(self.raw).hexdigest()
        original_line = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        replacement = "  - [論文A](https://example.org/a) — 評価視点のメモ"
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "fixed.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            record = revise_to_new_file(src, dst, previous, 6, original_line, replacement)
            self.assertTrue(record["sourceLeftUnchanged"])
            self.assertEqual(src.read_bytes(), self.raw)
            self.assertIn(replacement.encode(), dst.read_bytes())
            self.assertIn("— 重みの定義".encode(), dst.read_bytes())
            self.assertEqual(inspect(dst.read_bytes())["linkOccurrenceCount"], 5)
            self.assertNotEqual(record["workingCopySha256"], previous)

    def test_reject_stale_input_even_when_link_count_unchanged(self):
        previous = sha256(self.raw).hexdigest()
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "doc.md", Path(root) / "working.md"
            src.write_bytes(self.raw.replace(b"https://example.org/c", b"https://example.org/z"))
            self.assertEqual(inspect(src.read_bytes())["linkOccurrenceCount"], 5)
            with self.assertRaises(InputConflict):
                revise_to_new_file(src, dst, previous, 6, "unused", "unused")
            self.assertFalse(dst.exists())

    def test_reject_wrong_selected_line(self):
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "doc.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            with self.assertRaises(InputConflict):
                revise_to_new_file(src, dst, sha256(self.raw).hexdigest(),
                                   6, "同じURLの別位置", "new")
            self.assertFalse(dst.exists())

    def test_no_overwrite_output_or_source(self):
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "doc.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            dst.write_text("protected", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                revise_to_new_file(src, dst, sha256(self.raw).hexdigest(), 6,
                    "  - [論文A](https://example.org/a) — 別の観点から再掲", "x")
            self.assertEqual(dst.read_text(), "protected")
            self.assertEqual(src.read_bytes(), self.raw)

    def test_reference_definition_changes_href_without_inline_change(self):
        changed = self.raw.replace(b"[paper-b]: https://example.org/b ",
                                   b"[paper-b]: https://example.org/new-b ", 1)
        before, after = inspect(self.raw), inspect(changed)
        self.assertEqual(before["linkOccurrenceCount"], after["linkOccurrenceCount"])
        self.assertEqual(before["linkOccurrences"][1]["blockStartLine"],
                         after["linkOccurrences"][1]["blockStartLine"])
        self.assertNotEqual(before["linkOccurrences"][1]["href"],
                            after["linkOccurrences"][1]["href"])

    def test_parent_changed_with_same_hrefs(self):
        changed = self.raw.replace("    - [補足B]".encode(), "  - [補足B]".encode(), 1)
        before, after = inspect(self.raw), inspect(changed)
        self.assertEqual([v["href"] for v in before["linkOccurrences"]],
                         [v["href"] for v in after["linkOccurrences"]])
        self.assertEqual(before["linkOccurrences"][1]["parentListItemStartLine"], 4)
        self.assertEqual(after["linkOccurrences"][1]["parentListItemStartLine"], 3)

    def test_source_drift_before_publication_refuses_without_output(self):
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        original_read = Path.read_bytes
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            source_reads = 0
            def concurrent_read(path):
                nonlocal source_reads
                if path == src:
                    source_reads += 1
                    if source_reads == 2:
                        src.write_bytes(self.raw + b"\n<!-- other writer -->\n")
                return original_read(path)
            with patch.object(Path, "read_bytes", concurrent_read):
                with self.assertRaises(InputConflict) as ctx:
                    revise_to_new_file(src, dst, sha256(self.raw).hexdigest(), 6,
                                       selected, selected + "（追補）")
            self.assertNotIsInstance(ctx.exception, SourceChangedAfterPublication)
            self.assertEqual(source_reads, 2)
            self.assertFalse(dst.exists())

    def test_source_drift_after_publication_reports_partial_effect(self):
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        original_read = Path.read_bytes
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            source_reads = 0
            def concurrent_read(path):
                nonlocal source_reads
                if path == src:
                    source_reads += 1
                    if source_reads == 3:
                        src.write_bytes(self.raw + b"\n<!-- other writer -->\n")
                return original_read(path)
            with patch.object(Path, "read_bytes", concurrent_read):
                with self.assertRaises(SourceChangedAfterPublication) as ctx:
                    revise_to_new_file(src, dst, sha256(self.raw).hexdigest(), 6,
                                       selected, selected + "（追補）")
            self.assertEqual(source_reads, 3)
            self.assertTrue(dst.exists(), "working copy is preserved for reconciliation")
            self.assertEqual(ctx.exception.output_path, str(dst))
            self.assertEqual(ctx.exception.observed_sha256, sha256(src.read_bytes()).hexdigest())
            self.assertIn("（追補）".encode(), dst.read_bytes())
            self.assertNotEqual(src.read_bytes(), self.raw)

    def test_cli_distinguishes_post_publication_conflict_exit_3(self):
        problem = SourceChangedAfterPublication(Path("/illustrative/new.md"), "observed-example-sha")
        error = StringIO()
        command = ["revise-line", "--input", "/illustrative/source.md",
                   "--output", "/illustrative/new.md", "--expected-sha256", "oldsha",
                   "--line", "1", "--expected-line", "a", "--replacement-line", "b"]
        with patch("experiments.m0_ex.cli.revise_to_new_file", side_effect=problem):
            with redirect_stderr(error):
                status = main(command)
        self.assertEqual(status, 3)
        diagnostic = json.loads(error.getvalue())
        self.assertTrue(diagnostic["workingCopyCreated"])
        self.assertTrue(diagnostic["reconciliationRequired"])
        self.assertEqual(diagnostic["workingCopyPath"], "/illustrative/new.md")
        self.assertEqual(diagnostic["error"], "SourceChangedAfterPublication")

    def test_cli_subprocess_revision_and_stale_rejection(self):
        sha = sha256(self.raw).hexdigest()
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        with TemporaryDirectory() as root:
            src, dest = Path(root) / "source.md", Path(root) / "work.md"
            src.write_bytes(self.raw)
            command = [sys.executable, "-m", "experiments.m0_ex.cli", "revise-line",
                       "--input", str(src), "--output", str(dest),
                       "--expected-sha256", sha, "--line", "6",
                       "--expected-line", selected,
                       "--replacement-line", selected + "（追補）"]
            result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(json.loads(result.stdout)["sourceLeftUnchanged"])
            self.assertEqual(src.read_bytes(), self.raw)
            self.assertEqual(inspect(dest.read_bytes())["linkOccurrenceCount"], 5)
            another = Path(root) / "second.md"
            # A simpler deliberate stale digest call is tested below.
            stale = subprocess.run([
                sys.executable, "-m", "experiments.m0_ex.cli", "revise-line",
                "--input", str(dest), "--output", str(another),
                "--expected-sha256", sha, "--line", "6",
                "--expected-line", selected,
                "--replacement-line", "irrelevant"
            ], cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(stale.returncode, 2)
            self.assertEqual(json.loads(stale.stderr)["error"], "InputConflict")
            self.assertFalse(another.exists())

    def test_cli_subprocess_inspect(self):
        cmd = [sys.executable, "-m", "experiments.m0_ex.cli", "inspect",
               "--input", str(FIXTURE)]
        result = subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True, check=True)
        value = json.loads(result.stdout)
        self.assertEqual(value["linkOccurrenceCount"], 5)
        self.assertEqual(value["parserPreset"], "commonmark")

    def test_partial_output_write_is_explicitly_reconciliation_required(self):
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        original_open = Path.open
        class PartialWrite:
            def __init__(self, handle):
                self.handle = handle
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                self.handle.close()
            def write(self, data):
                self.handle.write(data[:13])
                self.handle.flush()
                raise OSError("injected disk-full after 13 bytes")
            def flush(self):
                return self.handle.flush()
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            def injected_open(path, mode="r", *args, **kwargs):
                handle = original_open(path, mode, *args, **kwargs)
                return PartialWrite(handle) if path == dst and mode == "xb" else handle
            stderr = StringIO()
            with patch.object(Path, "open", injected_open):
                with redirect_stderr(stderr):
                    status = main(["revise-line", "--input", str(src), "--output", str(dst),
                                   "--expected-sha256", sha256(self.raw).hexdigest(),
                                   "--line", "6", "--expected-line", selected,
                                   "--replacement-line", selected + "（追補）"])
            self.assertEqual(status, 4)
            result = json.loads(stderr.getvalue())
            self.assertEqual(result["error"], "WorkingCopyPublicationUncertain")
            self.assertTrue(result["workingCopyMayExist"])
            self.assertTrue(result["reconciliationRequired"])
            self.assertEqual(result["workingCopyPath"], str(dst))
            self.assertEqual(dst.read_bytes(), self.raw[:13])
            self.assertEqual(src.read_bytes(), self.raw)

    def test_source_recheck_io_failure_after_publication_is_not_clean_failure(self):
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        original_read = Path.read_bytes
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            source_reads = 0
            def injected_read(path):
                nonlocal source_reads
                if path == src:
                    source_reads += 1
                    if source_reads == 3:
                        raise OSError("injected source recheck I/O failure")
                return original_read(path)
            stderr = StringIO()
            with patch.object(Path, "read_bytes", injected_read):
                with redirect_stderr(stderr):
                    status = main(["revise-line", "--input", str(src), "--output", str(dst),
                                   "--expected-sha256", sha256(self.raw).hexdigest(),
                                   "--line", "6", "--expected-line", selected,
                                   "--replacement-line", selected + "（追補）"])
            self.assertEqual(status, 4)
            self.assertEqual(source_reads, 3)
            result = json.loads(stderr.getvalue())
            self.assertTrue(result["workingCopyMayExist"])
            self.assertTrue(result["reconciliationRequired"])
            self.assertTrue(dst.exists())
            self.assertEqual(src.read_bytes(), self.raw)

    def test_same_content_from_distinct_paths_is_not_same_source_identity(self):
        # Content-index equality is not a proof that the document occurrence
        # originated from the same logical source or filesystem location.
        with TemporaryDirectory() as root:
            first, second = Path(root) / "left.md", Path(root) / "right.md"
            first.write_bytes(self.raw)
            second.write_bytes(self.raw)
            self.assertNotEqual(first.resolve(), second.resolve())
            self.assertEqual(first.read_bytes(), second.read_bytes())
            a, b = inspect(first.read_bytes()), inspect(second.read_bytes())
            self.assertEqual(a, b)  # CLI inspect(raw) currently has no locator.
            self.assertEqual(a["sourceSha256"], b["sourceSha256"])
            self.assertNotIn("sourceLocator", a)
            # A consumer MUST keep origin/DocumentOccurrence separately.

    def test_aba_rewrite_between_checks_is_not_detectable_by_digest_alone(self):
        # An actor can rewrite A->B->A between snapshot checks. Successful
        # rereads and equal SHA-256 do NOT prove an unchanged source history.
        original_read = Path.read_bytes
        selected = "  - [論文A](https://example.org/a) — 別の観点から再掲"
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "working.md"
            src.write_bytes(self.raw)
            visits, rewritten_and_restored = 0, False
            def aba_read(path):
                nonlocal visits, rewritten_and_restored
                if path == src:
                    visits += 1
                    if visits == 3:
                        src.write_bytes(self.raw + b"\n<!-- concurrent B -->\n")
                        self.assertNotEqual(original_read(src), self.raw)
                        src.write_bytes(self.raw)
                        rewritten_and_restored = True
                return original_read(path)
            with patch.object(Path, "read_bytes", aba_read):
                record = revise_to_new_file(src, dst, sha256(self.raw).hexdigest(),
                                             6, selected, selected + "（追補）")
            self.assertTrue(rewritten_and_restored)
            self.assertEqual(visits, 3)
            self.assertTrue(record["sourceLeftUnchanged"])
            self.assertEqual(src.read_bytes(), self.raw)
            self.assertTrue(dst.exists())
            # The observed result is a bounded snapshot consistency claim,
            # not a proof that the source has never changed.

    def test_mixed_newlines_bom_and_opaque_content_survive_scoped_edit(self):
        # TEI source-fidelity SF-04 / SHO authored-Markdown boundary:
        # parsing a document is not permission to serialize it from tokens.
        source_bytes = (
            b"\xef\xbb\xbf" + "# 文献一覧\r\n".encode("utf-8")
            + b"<!-- preserve author's opaque note -->\n"
            + "- [論文A](https://example.org/a) — 最初のメモ \t\r\n".encode("utf-8")
            + b"~~~graphviz\r\n"
            + b"digraph G { a -> b }\n"
            + b"~~~\r\n"
            + "- [論文A](https://example.org/a) — 別の掲載箇所\n".encode("utf-8")
            + b"tail-without-final-newline"
        )
        old = "- [論文A](https://example.org/a) — 最初のメモ \t"
        new = "- [論文A](https://example.org/a) — 変更後のメモ \t"
        self.assertEqual(source_bytes.count(old.encode("utf-8")), 1)
        expected_bytes = source_bytes.replace(old.encode("utf-8"), new.encode("utf-8"), 1)
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "authored.md", Path(root) / "working.md"
            src.write_bytes(source_bytes)
            result = revise_to_new_file(src, dst, sha256(source_bytes).hexdigest(),
                                        3, old, new)
            self.assertEqual(src.read_bytes(), source_bytes)
            self.assertEqual(dst.read_bytes(), expected_bytes)
            self.assertEqual(result["workingCopySha256"], sha256(expected_bytes).hexdigest())
            self.assertTrue(dst.read_bytes().startswith(b"\xef\xbb\xbf"))
            self.assertTrue(dst.read_bytes().endswith(b"tail-without-final-newline"))
            self.assertIn(b"<!-- preserve author's opaque note -->", dst.read_bytes())
            self.assertIn(b"digraph G { a -> b }", dst.read_bytes())
            # Only the intended bytes differ, even though a transient AST
            # may normalize line endings during parsing.

    def test_equivalent_index_projection_does_not_mean_equal_authoring_bytes(self):
        # Two authoring sources can parse into the same link projection while
        # preserving distinct CRLF vs LF forms is still mandatory at Save.
        crlf = b"# Index\r\n- [A](https://example.org/a)\r\n"
        lf = b"# Index\n- [A](https://example.org/a)\n"
        before, after = inspect(crlf), inspect(lf)
        self.assertEqual(before["linkOccurrences"], after["linkOccurrences"])
        self.assertNotEqual(before["sourceSha256"], after["sourceSha256"])
        self.assertNotEqual(crlf, lf)

    def test_explicit_working_copy_is_not_a_product_no_op_save(self):
        # The experimental operation explicitly creates a NEW working copy.
        # It is not a product Save API; SF-L1 zero-write no-op remains NOT RUN.
        source_bytes = b"# unchanged\n- [A](https://example.org/a)\n"
        line = "- [A](https://example.org/a)"
        with TemporaryDirectory() as root:
            src, dst = Path(root) / "source.md", Path(root) / "explicit-copy.md"
            src.write_bytes(source_bytes)
            result = revise_to_new_file(src, dst, sha256(source_bytes).hexdigest(),
                                        2, line, line)
            self.assertTrue(dst.exists())
            self.assertEqual(dst.read_bytes(), source_bytes)
            self.assertEqual(src.read_bytes(), source_bytes)
            self.assertEqual(result["sourceSha256"], result["workingCopySha256"])

if __name__ == "__main__":
    unittest.main()
