"""Test-only M0 experiment: snapshot-bound index and scoped edit/reopen.

Requires markdown-it-py 4.2.0. Does not implement the SHO product.
"""
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parent


def link_occurrences(markdown: str, preset: str = "commonmark") -> tuple[dict, ...]:
    parents, out = [], []
    for token in MarkdownIt(preset).parse(markdown):
        if token.type == "list_item_open":
            parents.append(token.map[0] + 1)
        elif token.type == "list_item_close":
            parents.pop()
        elif token.type == "inline":
            for child in token.children or []:
                if child.type == "link_open":
                    out.append({
                        "href": child.attrGet("href"),
                        "line": token.map[0] + 1 if token.map else None,
                        "parent_list_item_line": parents[-2] if len(parents) >= 2 else None,
                    })
    return tuple(out)


@dataclass(frozen=True)
class Observation:
    digest: str
    preset: str
    occurrence_links: tuple[dict, ...]


def observe(raw: bytes, preset: str = "commonmark") -> Observation:
    return Observation(sha256(raw).hexdigest(), preset, link_occurrences(raw.decode("utf-8"), preset))


def still_applicable(old: Observation, current: bytes, parser_profile: str) -> bool:
    return old.digest == sha256(current).hexdigest() and old.preset == parser_profile


class M0BoundaryProbe(unittest.TestCase):
    def test_copy_save_reopen_preserves_raw_bytes_and_two_occurrences(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_bytes()
        with TemporaryDirectory() as d:
            p = Path(d) / "index.md"
            p.write_bytes(original)
            after = p.read_bytes()
        self.assertEqual(original, after)
        got = observe(after)
        self.assertTrue(still_applicable(got, after, "commonmark"))
        self.assertEqual(len(got.occurrence_links), 5)
        self.assertEqual(len({link["href"] for link in got.occurrence_links}), 4)
        self.assertEqual(got.occurrence_links[0]["href"], got.occurrence_links[2]["href"])
        self.assertEqual(got.occurrence_links[1]["parent_list_item_line"], 4)

    def test_edit_one_repeated_link_memo_preserves_other_occurrence(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_text(encoding="utf-8")
        edited = original.replace("— 別の観点から再掲", "— 再掲の注記だけ変更", 1)
        self.assertNotEqual(original, edited)
        with TemporaryDirectory() as d:
            p = Path(d) / "index.md"
            p.write_text(edited, encoding="utf-8")
            after = p.read_text(encoding="utf-8")
        self.assertEqual(after.count("— 重みの定義"), 1)
        self.assertIn("— 再掲の注記だけ変更", after)
        self.assertEqual(len(observe(after.encode()).occurrence_links), 5)
        # No durable occurrence-ID is claimed; only a scoped source edit is tested.

    def test_same_link_and_target_counts_cannot_revalidate_stale_snapshot(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_bytes()
        previous = observe(original)
        modified = original.replace(b"https://example.org/c", b"https://example.org/z", 1)
        current = observe(modified)
        self.assertEqual(len(previous.occurrence_links), len(current.occurrence_links))
        self.assertEqual(len({x["href"] for x in previous.occurrence_links}),
                         len({x["href"] for x in current.occurrence_links}))
        self.assertFalse(still_applicable(previous, modified, "commonmark"))
        self.assertTrue(still_applicable(current, modified, "commonmark"))

    def test_reindent_changes_parent_relation_without_changing_urls(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_text(encoding="utf-8")
        changed = original.replace("    - [補足B]", "  - [補足B]", 1)
        before, after = observe(original.encode()), observe(changed.encode())
        self.assertEqual([x["href"] for x in before.occurrence_links],
                         [x["href"] for x in after.occurrence_links])
        self.assertEqual(before.occurrence_links[1]["parent_list_item_line"], 4)
        self.assertEqual(after.occurrence_links[1]["parent_list_item_line"], 3)
        self.assertFalse(still_applicable(before, changed.encode(), "commonmark"))

    def test_reference_definition_update_rebinds_unmodified_inline_link(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_bytes()
        old = observe(original)
        updated = original.replace(b"[paper-b]: https://example.org/b ",
                                   b"[paper-b]: https://example.org/new-b ", 1)
        new = observe(updated)
        self.assertEqual(len(old.occurrence_links), len(new.occurrence_links))
        self.assertEqual(old.occurrence_links[1]["line"], new.occurrence_links[1]["line"])
        self.assertEqual(old.occurrence_links[1]["href"], "https://example.org/b")
        self.assertEqual(new.occurrence_links[1]["href"], "https://example.org/new-b")
        self.assertFalse(still_applicable(old, updated, "commonmark"))

    def test_unreferenced_duplicate_definition_changes_bytes_not_resolved_link(self):
        original = (ROOT / "fixtures" / "RI-L0-01.md").read_bytes()
        old = observe(original)
        updated = original.replace(b"[paper-b]: https://example.org/other-b ",
                                   b"[paper-b]: https://example.org/other-new-b ", 1)
        new = observe(updated)
        self.assertEqual(old.occurrence_links, new.occurrence_links)
        self.assertNotEqual(old.digest, new.digest)
        self.assertFalse(still_applicable(old, updated, "commonmark"))
        # A more selective semantic cache may reuse an equivalent projection only
        # after verifying the dependency graph; raw revision still differs.

    def test_parser_profile_change_invalidates_result_even_when_bytes_same(self):
        raw = (ROOT / "fixtures" / "RI-L0-01.md").read_bytes()
        result = observe(raw, "commonmark")
        self.assertFalse(still_applicable(result, raw, "default"))
        self.assertTrue(still_applicable(observe(raw, "default"), raw, "default"))


if __name__ == "__main__":
    unittest.main()
