"""Test-only parser probe; not a SHO runtime, public schema, or source-span parser.

Requires markdown-it-py==4.2.0. Run: python -m unittest -v probe_research_index
"""
from pathlib import Path
import socket
import unittest
from unittest.mock import patch

from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parent


def link_occurrences(markdown: str, preset: str = "commonmark") -> list[dict]:
    """Return approximate block-line positions; not exact inline source byte offsets."""
    parent_stack: list[int] = []
    links = []
    for token in MarkdownIt(preset).parse(markdown):
        if token.type == "list_item_open":
            parent_stack.append(token.map[0] + 1)
        elif token.type == "list_item_close":
            parent_stack.pop()
        elif token.type == "inline":
            children = token.children or []
            for index, child in enumerate(children):
                if child.type != "link_open":
                    continue
                end = index + 1
                while end < len(children) and children[end].type != "link_close":
                    end += 1
                label = "".join(c.content for c in children[index + 1:end] if c.type in {"text", "code_inline"})
                links.append({
                    "line": token.map[0] + 1 if token.map else None,
                    "listItemLine": parent_stack[-1] if parent_stack else None,
                    "parentListItemLine": parent_stack[-2] if len(parent_stack) >= 2 else None,
                    "href": child.attrGet("href"),
                    "label": label,
                })
    return links


class ResearchIndexProbe(unittest.TestCase):
    def setUp(self):
        self.p1 = (ROOT / "fixtures" / "RI-L0-01.md").read_text(encoding="utf-8")
        self.p2 = (ROOT / "fixtures" / "RI-L0-02.md").read_text(encoding="utf-8")

    def test_nested_and_reference_links(self):
        got = link_occurrences(self.p1)
        self.assertEqual(len(got), 5)
        self.assertEqual(len({r["href"] for r in got}), 4)
        self.assertEqual([r["line"] for r in got], [4, 5, 6, 9, 9])
        self.assertEqual([r["href"] for r in got], [
            "https://example.org/a", "https://example.org/b", "https://example.org/a",
            "https://example.org/c", "https://example.org/d",
        ])
        self.assertEqual(got[1]["parentListItemLine"], 4)
        self.assertEqual(got[0]["parentListItemLine"], 3)
        self.assertEqual(got[-2]["listItemLine"], got[-1]["listItemLine"])
        self.assertNotIn("https://example.org/fake", [x["href"] for x in got])
        self.assertNotIn("https://example.org/other-b", [x["href"] for x in got])

    def test_link_tokens_do_not_cover_all_rendered_anchors(self):
        for preset, anchor_count in [("commonmark", 3), ("default", 2)]:
            with self.subTest(preset=preset):
                md = MarkdownIt(preset)
                links = link_occurrences(self.p2, preset)
                self.assertEqual([r["href"] for r in links], [
                    "https://example.org/md", "https://example.org/angle"
                ])
                rendered = md.render(self.p2)
                self.assertEqual(rendered.count('<a href='), anchor_count)
                self.assertNotIn('<a href="https://example.org/bare">', rendered)
                self.assertNotIn('<a href="https://example.org/code">', rendered)
                if preset == "commonmark":
                    self.assertIn('<a href="https://example.org/html">', rendered)
                else:
                    self.assertIn('&lt;a href=', rendered)

    def test_index_parse_never_issues_network_connections(self):
        def reject(*_args, **_kwargs):
            raise AssertionError("unexpected network connection in Index-only parse")
        with patch.object(socket.socket, "connect", reject), patch.object(socket, "create_connection", reject):
            for preset in ("commonmark", "default"):
                self.assertEqual(len(link_occurrences(self.p2, preset)), 2)
                MarkdownIt(preset).render(self.p2)


if __name__ == "__main__":
    unittest.main()
