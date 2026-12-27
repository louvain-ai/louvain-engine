"""The keyword index's DOCUMENT ENTRIES, `/list` and `/entries` (`bm25_listing.py` `listing`): the listing's page, total and facets from the
index, under the fence.

Self-contained, like `test_bm25.py`, whose helpers it uses: a real server on a free port, a temporary index directory.

    services/keyword-index/.venv/bin/python services/keyword-index/test_bm25_listing.py

- One entry per document, as the engine sends it; a passage is never a listed document. A document entry is never a
  `/search` hit, and a word only a document entry holds is never completed or corrected.
- Newest first by `modified`, paged by `offset`; the total is exact; `relevance` ranks by the words.
- `from`/`to` narrow by `modified`, inclusive, in whole seconds wider than asked; `ids` narrows to the entries named
  (Elasticsearch's `ids` query), never past the fence. Both narrow the facets; a malformed one is a 400.
- Facets count by app and container, everything but the app filter: never a connection, which could name a collection
  the reader cannot read.
- The fence: a reader of one container never counts another container's or another org's documents, in the page, the
  total or a facet; no readable container is an empty listing.
- An index built before the listing fields refuses a document entry (409), never storing it as a passage, and an index
  an earlier build's listing made still opens and lists nothing until it is rebuilt.

`/entries` (`bm25_listing.py` `entries`, for the engine's reconcile after a schema dropped whole), below `main`:
- An org's entries are listed in the order of their bytes, every one and only its own: never another workspace's.
- A page at a time: `next` walks them all, each once, and is null on the last page; `prefix` keeps one kind (`doc:`).
- An entry deleted is not listed, though its id stays in the term dictionary until its segment merges.
- An org with no index lists none, and the listing makes no index.
- A delete that names the org reaches an entry the directory of entries lost; one by ids alone leaves it, as before.
- Ids only: no text, title or container in the answer. The bearer guards it as it guards `/delete`. A bad ask is a 400.
"""

import json
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).parent))
from bm25_orgs import DIRECTORY, dir_of  # noqa: E402
from test_bm25 import HOST, check, free_port, org_dir, request, status_of, stop, wait_healthy  # noqa: E402


def entry(i: str, day: int, app: str, text: str, *, container: str = "c1", org: str = "o1") -> dict:
    """A document entry as the engine sends it."""
    at = f"2026-03-{day:02d}T10:00:00Z"
    return {"id": f"doc:{i}", "kind": "document", "org": org, "container": container, "occurredAt": at,
            "modified": at, "app": app, "text": text}


DOCS = [
    entry("a", 1, "drive", "Warehouse relocation plan for the Leeds site."),
    entry("b", 3, "drive", "Relocation budget, second draft.", container="c3"),
    entry("c", 5, "slack", "Standup: relocation moved to May."),
    entry("d", 7, "slack", "Lunch order for Friday, from Zanthorpe Deli."),
    entry("hidden", 9, "drive", "Relocation of the board office.", container="c2"),
    entry("hidden-chat", 8, "slack", "Relocation chatter.", container="c2"),
    entry("other-org", 9, "drive", "Relocation elsewhere.", org="o2"),
    # A passage of document a: never listed, and the document entries never answer `/search`.
    {"id": "p:a:0", "org": "o1", "container": "c1", "occurredAt": "2026-03-01T10:00:00Z",
     "text": "Warehouse relocation plan for the Leeds site."},
]


def server(tmpdir: str) -> tuple[subprocess.Popen, str]:
    port = free_port()
    proc = subprocess.Popen(
        [sys.executable, str(Path(__file__).parent / "bm25.py")],
        env={"PORT": str(port), "LOUVAIN_BM25_DIR": tmpdir, "LOUVAIN_BM25_HEAP_MB": "64"},
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    base = f"http://{HOST}:{port}"
    wait_healthy(base, proc)
    return proc, base


def older(tmpdir: str, **schema: bool) -> None:
    """An index made with an earlier schema (`bm25_schema._schema(**schema)`), opened by this sidecar: no listing, and no
    document entry stored."""
    made = str(Path(tmpdir) / ("older-" + "-".join(sorted(schema))))
    here = str(Path(__file__).parent)
    make = (f"import os, sys; os.environ['LOUVAIN_BM25_DIR'] = {made + '-scratch'!r}; sys.path.insert(0, {here!r}); "
            f"import bm25_schema, tantivy; tantivy.Index(bm25_schema._schema(**{schema!r}), path={org_dir(made)!r})")
    Path(made).mkdir(exist_ok=True)
    subprocess.run([sys.executable, "-c", make], check=True, capture_output=True)
    proc, base = server(made)
    try:
        for path, body in (("/index", {"docs": [entry("x", 1, "drive", "Relocation.")]}),
                           ("/list", {"org": "o1", "containers": ["c1"]})):
            try:
                request(base, "POST", path, body)
                check(f"an older index ({schema}) refuses {path}", False)
            except HTTPError as err:
                check(f"an older index ({schema}) refuses {path} with 409", err.code == 409, str(err.code))
    finally:
        stop(proc)


def main() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        proc, base = server(tmpdir)
        try:
            request(base, "POST", "/index", {"docs": DOCS})
            fence = {"org": "o1", "containers": ["c1"]}

            page = request(base, "POST", "/list", {**fence, "limit": 2})
            check("newest first, one entry a document", page["ids"] == ["doc:d", "doc:c"], str(page["ids"]))
            check("the total is exact over readable documents", page["total"] == 3, str(page["total"]))
            rest = request(base, "POST", "/list", {**fence, "limit": 10, "offset": 2})
            check("the next page", rest["ids"] == ["doc:a"], str(rest["ids"]))

            words = request(base, "POST", "/list", {**fence, "query": "relocation", "limit": 10})
            check("the words narrow the listing", set(words["ids"]) == {"doc:a", "doc:c"} and words["total"] == 2,
                  str(words))
            ranked = request(base, "POST", "/list", {**fence, "query": "warehouse relocation", "order": "relevance"})
            check("relevance ranks by the words", ranked["ids"][:1] == ["doc:a"], str(ranked["ids"]))

            apps = request(base, "POST", "/list", {**fence, "apps": ["slack"], "limit": 10})
            check("an app filter", apps["ids"] == ["doc:d", "doc:c"] and apps["total"] == 2, str(apps))
            check("the facets ignore the app filter", apps["facets"] == page["facets"], str(apps["facets"]))
            check("facets by app and container, readable documents only", page["facets"] == [
                {"app": "slack", "container": "c1", "count": 2},
                {"app": "drive", "container": "c1", "count": 1},
            ] and page["facetsBounded"] is False, str(page))
            two = request(base, "POST", "/list", {"org": "o1", "containers": ["c1", "c3"], "limit": 10})
            check("a reader of two containers counts both, and never a third", two["total"] == 4 and two["facets"] == [
                {"app": "slack", "container": "c1", "count": 2},
                {"app": "drive", "container": "c1", "count": 1},
                {"app": "drive", "container": "c3", "count": 1},
            ], str(two))

            # `from`/`to` on `modified`, inclusive, in whole seconds wider than asked: c is 2026-03-05T10:00:00Z.
            span = request(base, "POST", "/list", {**fence, "from": "2026-03-02T00:00:00Z",
                                                   "to": "2026-03-05T10:00:00Z", "limit": 10})
            check("from/to narrow by modified, inclusive", span["ids"] == ["doc:c"] and span["total"] == 1, str(span))
            check("from/to narrow the facets too", span["facets"] == [{"app": "slack", "container": "c1", "count": 1}],
                  str(span["facets"]))
            inside = request(base, "POST", "/list", {**fence, "from": "2026-03-05T10:00:00.900Z",
                                                     "to": "2026-03-05T09:59:59.100Z", "limit": 10})
            check("an edge inside the same second is kept (the engine re-checks it)", inside["ids"] == ["doc:c"],
                  str(inside))
            since = request(base, "POST", "/list", {**fence, "from": "2026-03-04T00:00:00Z", "limit": 10})
            check("from alone", since["ids"] == ["doc:d", "doc:c"], str(since))
            until = request(base, "POST", "/list", {**fence, "to": "2026-03-04T00:00:00Z", "limit": 10})
            check("to alone", until["ids"] == ["doc:a"], str(until))

            named = request(base, "POST", "/list", {**fence, "ids": ["doc:a", "doc:d", "doc:hidden", "doc:nope"],
                                                    "limit": 10})
            check("ids narrow to the entries named, newest first", named["ids"] == ["doc:d", "doc:a"]
                  and named["total"] == 2, str(named))
            check("ids never reach past the fence", "doc:hidden" not in named["ids"], str(named))
            both = request(base, "POST", "/list", {**fence, "ids": ["doc:a", "doc:c"], "query": "relocation",
                                                   "from": "2026-03-04T00:00:00Z", "limit": 10})
            check("ids, words and from/to together", both["ids"] == ["doc:c"], str(both))
            none = request(base, "POST", "/list", {**fence, "ids": [], "limit": 10})
            check("no ids named lists nothing", none["ids"] == [] and none["total"] == 0, str(none))
            for body, why in (({"ids": "doc:a"}, "ids not a list"), ({"ids": ["doc:a", ""]}, "an empty id"),
                              ({"from": "yesterday"}, "from not an instant"), ({"to": 5}, "to not a string")):
                try:
                    request(base, "POST", "/list", {**fence, **body})
                    check(f"{why} is refused", False)
                except HTTPError as err:
                    check(f"{why} is a 400", err.code == 400, str(err.code))

            empty = request(base, "POST", "/list", {"org": "o1", "containers": [], "limit": 10})
            check("no readable container lists nothing",
                  empty == {"ids": [], "snippets": [], "total": 0, "facets": [], "facetsBounded": False}, str(empty))

            hits = request(base, "POST", "/search", {**fence, "query": "relocation", "limit": 20})["hits"]
            check("a search reads passages only", [h["id"] for h in hits] == ["p:a:0"], str(hits))
            for word in ("zanthorpe", "zanthorp", "zanthorpi", "lunch zanthorpi"):
                page = request(base, "POST", "/search", {**fence, "query": word, "limit": 20, "strategy": "last"})
                check(f"a word only a document entry holds is never completed or corrected ({word})",
                      page["hits"] == [] and page["completed"] == [] and page["corrected"] == [], str(page))
        finally:
            stop(proc)
        older(tmpdir, listing=False)
        older(tmpdir, series=True)
        entries_main()
        print("ok: test_bm25_listing")


AT = "2026-01-01T00:00:00Z"
TOKEN = "entries-test-token"


def held(i: str, org: str, text: str, document: bool = False) -> dict:
    entry = {"id": i, "org": org, "container": "c1", "occurredAt": AT, "text": text}
    return {**entry, "kind": "document", "modified": AT, "app": "drive"} if document else entry


ALPHA = [
    held("01JB0000000000000000000003", "alpha", "The pump runs at four bar during the night shift."),
    held("01JB0000000000000000000001", "alpha", "The canteen menu changes every Monday."),
    held("01JB0000000000000000000002", "alpha", "Pump maintenance is booked after the audit."),
    held("doc:d-alpha-1", "alpha", "The pump runs at four bar during the night shift.", document=True),
    held("doc:d-alpha-2", "alpha", "Pump maintenance is booked after the audit.", document=True),
]
BETA = [held("01JB0000000000000000000009", "beta", "pump pump night shift"), held("doc:d-beta", "beta", "x", True)]


def entries_server(index_dir: str) -> tuple[subprocess.Popen, str]:
    port = free_port()
    proc = subprocess.Popen(
        [sys.executable, str(Path(__file__).parent / "bm25.py")],
        env={"PORT": str(port), "LOUVAIN_BM25_DIR": index_dir, "LOUVAIN_BM25_HEAP_MB": "64",
             "LOUVAIN_SIDECAR_TOKEN": TOKEN},
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    base = f"http://{HOST}:{port}"
    wait_healthy(base, proc)
    return proc, base


def ask(base: str, path: str, body: dict) -> dict:
    return request(base, "POST", path, body, TOKEN)


def walk(base: str, org: str, limit: int, prefix: str = "") -> tuple[list[str], int]:
    ids: list[str] = []
    after, pages = None, 0
    while True:
        page = ask(base, "/entries", {"org": org, "limit": limit, "prefix": prefix,
                                      **({"after": after} if after else {})})
        ids += page["ids"]
        pages += 1
        if page["next"] is None:
            return ids, pages
        after = page["next"]


def entries_listing(base: str) -> None:
    ask(base, "/index", {"docs": ALPHA + BETA})
    every = sorted(d["id"] for d in ALPHA)
    whole = ask(base, "/entries", {"org": "alpha"})
    check("an org's entries, in the order of their bytes, and only its own", whole["ids"] == every, str(whole))
    check("one page holds them all: no next", whole["next"] is None)
    check("ids only: no text, title or container", set(whole) == {"ids", "next"}
          and "pump" not in json.dumps(whole).lower())
    paged, pages = walk(base, "alpha", 2)
    check("two at a time, next walks them all, each once", paged == every and pages == 3, f"{paged} in {pages}")
    docs, _ = walk(base, "alpha", 1, "doc:")
    check("prefix doc: keeps the document entries", docs == ["doc:d-alpha-1", "doc:d-alpha-2"], str(docs))
    ask(base, "/delete", {"ids": ["01JB0000000000000000000002"]})
    left = ask(base, "/entries", {"org": "alpha"})["ids"]
    check("an entry deleted is not listed", "01JB0000000000000000000002" not in left and len(left) == 4, str(left))


def no_index(base: str, root: Path) -> None:
    check("an org with no index lists none", ask(base, "/entries", {"org": "gamma"}) == {"ids": [], "next": None})
    check("and the listing makes no index", not (root / "orgs" / dir_of("gamma")).exists())


def lost_directory_row(base: str, root: Path) -> None:
    lost = "01JB0000000000000000000001"
    with sqlite3.connect(root / DIRECTORY) as db:
        db.execute("delete from entry where id = ?", (lost,))
    ask(base, "/delete", {"ids": [lost]})
    check("a delete by ids alone misses an entry the directory lost", lost in ask(base, "/entries", {"org": "alpha"})["ids"])
    ask(base, "/delete", {"ids": [lost], "org": "alpha"})
    check("a delete naming the org reaches it", lost not in ask(base, "/entries", {"org": "alpha"})["ids"])
    check("and leaves another workspace's entries", ask(base, "/entries", {"org": "beta"})["ids"]
          == ["01JB0000000000000000000009", "doc:d-beta"])


def refusals(base: str) -> None:
    check("the bearer guards it", status_of(base, "POST", "/entries", {"org": "alpha"}) == 401)
    for bad in ({}, {"org": ""}, {"org": "alpha", "limit": 0}, {"org": "alpha", "limit": 10_001},
                {"org": "alpha", "limit": True}, {"org": "alpha", "after": ""}, {"org": "alpha", "prefix": 3}):
        check(f"a bad ask is a 400: {bad}", status_of(base, "POST", "/entries", bad, TOKEN) == 400)
    check("a delete naming an empty org is a 400", status_of(base, "POST", "/delete", {"ids": ["x"], "org": ""}, TOKEN) == 400)


def entries_main() -> None:
    with tempfile.TemporaryDirectory(prefix="bm25-entries-") as tmp:
        proc, base = entries_server(tmp)
        try:
            entries_listing(base)
            no_index(base, Path(tmp))
            lost_directory_row(base, Path(tmp))
            refusals(base)
        finally:
            stop(proc)
    print("ok: test_bm25_entries (in this file)")


if __name__ == "__main__":
    main()
