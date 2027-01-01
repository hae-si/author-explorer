"""Read Collective Unconscious page revisions, checking the release on both sides of collection."""
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
import fangames as wiki

wiki.CACHE = Path("dist/cu-sources")
GAME = "Collective Unconscious"
HISTORY = GAME + ":Version History"
AUTHORS = GAME + ":Authors"
WORLD_CATEGORY = GAME + " Locations"
CATEGORIES = [(GAME + " Authors", "作者目录"), (GAME + " Map Authors", "地图署名"),
              (GAME + " BGM Authors", "作曲署名")]


def read_release(pages):
    release = wiki.field(pages[GAME]["text"], "Version").split()[0]
    history = pages[HISTORY]["text"]
    latest = re.search(r"(?im)^\|(0\.\d+\.\d+)\s*$", history)
    if not latest or release != latest[1]:
        raise ValueError("Release and version history disagree")
    return release


def location(page, years, files):
    text = page["text"]
    box = re.search(r"(?ims)^\{\{Locationbox\b(.*?^\|[ \t]*VersionAdded\b.*?)^\}\}", text)
    if not box:
        if "[[Category:Multi-page Locations]]" in text:
            return None
        raise ValueError("Missing location box: " + page["title"])
    def value(key):
        match = re.search(r"^\|[ \t]*" + key + r"[ \t]*=[ \t]*([^\n]*)", box[1], re.M | re.I)
        return match[1].strip() if match else ""

    def split(name):
        return [n.strip() for n in name.split(",") if n.strip()]

    title = page["title"].split(":", 1)[1]
    added = value("VersionAdded")
    if added not in years:
        raise ValueError("Unconfirmed addition: " + title)
    music = []
    for raw in re.findall(r"\{\{BGM\|(.+?)\}\}", box[1], re.I | re.S):
        fields = dict((k.strip().lower(), v.strip()) for k, v in
                      (entry.split("=", 1) for entry in raw.split("|") if "=" in entry))
        music.append({"BGM/Title": {"item": [fields.get("title", "")]},
                      "BGM/Author": {"item": split(fields.get("author", ""))}})
    if len(music) != len(re.findall(r"\{\{BGM\|", text, re.I)):
        raise ValueError("Unexpected BGM outside location box: " + title)
    image = files["File:" + value("image").replace("_", " ")]
    return {"title": title, "url": wiki.WIKI + "index.php?oldid=" + str(page["revision"]),
            "revision": page["revision"], "imageSource": {"title": image["title"],
            "url": wiki.WIKI + quote(image["title"].replace(" ", "_"), safe=":()"),
            "revision": image["revision"]},
            "values": {"Has primary author": split(value("Primary")),
                       "Has contributing author": split(value("Contributing")),
                       "Japanese name": [value("JapaneseName")], "Version added": [added],
                       "Version removed": [value("VersionRemoved")], "Version gaps": split(value("VersionGaps")),
                       "Has BGM": music, "Date added": [{"Year": {"item": [years[added]]}}]}}


def collect():
    # Never combine a new release with a previous run's location pages.
    head = wiki.pages([GAME, HISTORY, AUTHORS])
    initial = wiki.cached("start", lambda: head)
    if any(head[key]["revision"] != initial[key]["revision"] for key in head):
        raise ValueError("Source revisions changed; collect again with an empty dist/cu-sources cache")
    version = read_release(head)
    rows = wiki.cached("worlds", lambda: wiki.category(WORLD_CATEGORY, 3018))
    titles = [row["title"] for row in rows]
    pages = wiki.cached("pages", lambda: wiki.pages(titles))
    if len(set(titles)) != len(pages) or any(not p["revision"] for p in pages.values()):
        raise ValueError("Incomplete world catalogue")
    files = wiki.cached("files", lambda: wiki.pages(sorted({
        "File:" + wiki.field(x["text"], "image").replace("_", " ")
        for x in pages.values() if wiki.field(x["text"], "image")})))
    categories = []
    for title, role in CATEGORIES:
        members = wiki.cached(title, lambda: wiki.category(title, 14))
        categories.extend({"name": x["title"][9:], "role": role} for x in members)
    roster = head[AUTHORS]["text"]
    categories.extend({"name": name.strip(), "role": "作者目录", "listing": True}
                      for name in re.findall(r"^\|author_name[ \t]*=[ \t]*([^\n]+)", roster, re.M))
    years = {m[1]: int(m[2]) for m in re.finditer(
        r"\{\{vh\s*\n\|([^\n]*)\n\|[^\n]*\n\|[^\n]*\n\|(\d{4})/", head[HISTORY]["text"])}
    worlds = [location(page, years, files) for page in pages.values()]
    end = wiki.pages([GAME, HISTORY, AUTHORS])
    if read_release(end) != version or any(head[key]["revision"] != end[key]["revision"] for key in head):
        raise ValueError("Version changed; collect again with an empty cache")
    info = wiki.api(prop="categoryinfo", titles="Category:" + WORLD_CATEGORY)["query"]["pages"][0]["categoryinfo"]
    if len(titles) != info["pages"] or len(titles) != len(set(titles)):
        raise ValueError("Catalogue coverage changed")
    print(version, len(titles), "pages", len(files), "image sources")
    result = {"release": {"version": version, "revision": head[GAME]["revision"],
                         "historyRevision": head[HISTORY]["revision"]},
              "authorPage": {"revid": head[AUTHORS]["revision"]}, "categories": CATEGORIES,
              "worldCategory": WORLD_CATEGORY, "categoryRows": categories,
              "checked": datetime.now(timezone.utc).date().isoformat(),
              "worlds": [w for w in worlds if w], "excluded": [title for title, world in zip(titles, worlds) if not world]}
    target = wiki.CACHE / "input.json"
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf8")
    temporary.replace(target)


if __name__ == "__main__":
    collect()
