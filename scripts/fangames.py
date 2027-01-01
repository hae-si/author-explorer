"""Collect the public fangame catalogue and revision evidence. Run from the project root."""
import json
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import urlencode, quote
from datetime import datetime, timezone

CACHE = Path("dist/fangame-sources")
WIKI = "https://yume.wiki/"
LIMIT = 15


def api(**params):
    url = WIKI + "api.php?" + urlencode(dict(action="query", format="json", formatversion=2, **params))
    for attempt in range(3):
        try:
            raw = subprocess.check_output(["curl", "-fsSL", "--max-time", "45", "--user-agent",
                "Yume2kkiAuthorExplorer/1.0 (public author-credit snapshot)", url])
            d = json.loads(raw)
            if "error" in d:
                raise ValueError(d["error"])
            return d
        except (ValueError, subprocess.CalledProcessError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def category(title, namespace=0):
    rows = []
    continuation = {}
    while True:
        data = api(list="categorymembers", cmtitle="Category:" + title, cmlimit=500,
                   cmnamespace=namespace, **continuation)
        rows.extend(data["query"]["categorymembers"])
        if "continue" not in data:
            break
        continuation = data["continue"]
    return rows


def pages(titles):
    result = {}
    for offset in range(0, len(titles), 40):
        batch = titles[offset:offset + 40]
        raw = api(titles="|".join(batch), prop="revisions", rvprop="ids|content", rvslots="main",
                  redirects=1)
        query = raw["query"]
        aliases = {row["from"]: row["to"] for field in ("normalized", "redirects")
                   for row in query.get(field, [])}
        indexed = {row["title"]: row for row in query["pages"]}
        for title in batch:
            key = title
            while key in aliases:
                key = aliases[key]
            page = indexed.get(key, {})
            revision = page.get("revisions", [{}])[0]
            result[title] = dict(title=key, pageid=page.get("pageid"), revision=revision.get("revid"),
                                 text=revision.get("slots", {}).get("main", {}).get("content", ""))
        print("Page batch", offset + len(batch), "/", len(titles), flush=True)
        time.sleep(0.3)
    return result


def cached(name, collect):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / (name + ".json")
    if not path.exists():
        data = collect()
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf8")
    return json.loads(path.read_text(encoding="utf8"))


def catalogue():
    rows = category("Fangames")
    info = api(prop="categoryinfo", titles="Category:Fangames")["query"]["pages"][0]["categoryinfo"]
    if len({row["pageid"] for row in rows}) != len(rows) or len(rows) != info["pages"]:
        raise ValueError("Incomplete Fangames category")
    return rows


def field(text, key):
    match = re.search(r"^[ \t]*\|[ \t]*" + key + r"[ \t]*=[ \t]*([^\n]*)", text, re.I | re.M)
    return match[1].strip() if match else ""


def links(value):
    return [x.strip().lstrip(":").replace("_", " ") for x in re.findall(r"\[\[([^\]|#]+)", value)]


def image_title(game):
    return "File:" + field(game["text"], "image").split("|", 1)[0].replace("_", " ").strip()


def images(names=None):
    games = cached("games", None)
    names = names or sorted({image_title(x) for x in games.values() if field(x["text"], "image")})
    result = {}
    for offset in range(0, len(names), 40):
        batch = names[offset:offset + 40]
        query = api(titles="|".join(batch), prop="imageinfo", iiprop="url|size|extmetadata", iiurlwidth=256,
                    iiextmetadatafilter="Artist|LicenseShortName|LicenseUrl|Credit|UsageTerms", redirects=1)["query"]
        aliases = {row["from"]: row["to"] for key in ("normalized","redirects") for row in query.get(key,[])}
        index = {row["title"]: row for row in query["pages"]}
        for name in batch:
            key = name
            while key in aliases:
                key = aliases[key]
            row = index.get(key, {})
            info = row.get("imageinfo", [{}])[0]
            result[name] = dict(title=key, pageid=row.get("pageid"),url=info.get("url"),thumb=info.get("thumburl"),
                page=info.get("descriptionurl"), metadata={k:v["value"] for k,v in (info.get("extmetadata") or {}).items()})
        print("Images", len(result), flush=True)
        time.sleep(0.35)
    return result


def extra_sources():
    games = cached("games", None)
    heroes = cached("heroes", None)
    refs = cached("references", None)
    titles = set()
    for page in refs.values():
        titles.update(links(page["text"]))
    for page in heroes.values():
        section = appearances(page["text"])
        if section:
            titles.update(links(section))
    for game in games.values():
        value = field(game["text"], "Protagonist")
        if not links(value) and not re.search(r"^(?:N/A|Unknown|Various|None|\?|\[http|Protagonist)", value, re.I):
            titles.update(re.split(r"\s*/\s*", value.replace("'", "").split(" (")[0]))
    titles.update(["Yume Nikki", "Madotsuki", "Yume Nikki:Madotsuki", "2i9", "oudn", "Kontena",
                   "Muma Rope:Authors", "Note Dream:Authors", "Without a Clear Path:Authors"])
    titles = sorted(x for x in titles if x and not re.search(r"^(?:File|Image|Category|Wikipedia|Special|Template):", x, re.I)
                    and x not in games and x not in heroes and not x.endswith("/reference"))
    cached("extra", lambda: pages(titles))


def appearances(text):
    match = re.search(r"^==+\s*Other Games? Appearances? and References\s*==+\s*\n(.*?)(?=^==|\Z)",
                      text, re.M | re.I | re.S)
    return match[1] if match else ""


def collect():
    entries = cached("catalogue", catalogue)
    games = cached("games", lambda: pages([x["title"] for x in entries]))
    creators = set()
    heroes = set()
    for game in games.values():
        creators.update(links(field(game["text"], "Creator")))
        heroes.update(links(field(game["text"], "Protagonist")))
    for label, titles in [
        ("references", [title + "/reference" for title in games]),
        ("heroes", sorted(heroes)),
        ("creators", sorted(creators)),
        ("teams", ["Muma Rope:Version History", "Uneven Dream:Authors", "Dream Factory Production Committee",
                   "Kontena", "Team Compote", "Collective Unconscious:Authors", "Yume 2kki:Authors"])
    ]:
        data = cached(label, lambda: pages(titles))
        print(label, len(data), sum(bool(x["revision"]) for x in data.values()), flush=True)
    for title in ["Yume 2kki Map Authors", "Collective Unconscious Map Authors", "Uneven Dream Map Authors"]:
        members = cached(title, lambda: category(title, 14))
        print(title, len(members), flush=True)



def source(page, line=None):
    out = {"title": page["title"], "pageid": page["pageid"],
           "url": WIKI + quote(page["title"].replace(" ", "_"), safe=":/()"),
           "revision": page["revision"]}
    if line:
        out["line"] = line
    return out


def canonical(name):
    return " ".join(name.replace("_", " ").split()).casefold()


def author_records(games, creators, teams):
    # An organization is not a person. Expand only work-specific rosters.
    groups = {
        "Dream Factory": ("Dream Factory Production Committee",
            ["Viola", "Mpiku", "2i9", "S.Izumina", "oudn", "Humiha", "Hinamokke", "TaSK",
             "Saki-Izuriha", "Kontena", "Gosui", "TITONEHO"]),
        "Yume Smashi": ("Toilet Head Studios", ["Zane Byrnes", "Smash Cooper"]),
        "Amillusion": ("Team Compote", []),
        "Muma Rope": ("Muma Rope:Version History", ["Anton_", "Ephy", "Mamie", "Roi of the Suisse",
            "Zam", "Subotai", "Hellper", "Qb!k", "Criket", "Crea", "Romain"])
    }
    large = {"Yume 2kki", "Collective Unconscious", "Uneven Dream"}
    review = {"Cyphersomnia", "INSULTED", "Kyoku Yume", "Yume Nikki ver. 1.00", "Muma Rope", "Amillusion", "Wakana Nikki", "Anarchy", "Without a Clear Path", "Dreams of Dead",
              "Yume Nikki Solitude", "Yume Shikki", "Citrus", "Note Dream", "Black Rain", "Dream vs Dream",
              "Feelin Roger's Dream Adventure: Add Your Own World", "Yume Nyaki", "Project Somnia"}
    manual = {"INSULTED": ["Nexus0.10"], "Kyoku Yume": [], "Yume Nikki ver. 1.00": [],
              "Signature": ["sunnys_games", "me and my kidney", "Skull and Horns"],
              "Journal Nikki": ["dreamingFIFI", "Nexus0.10"], "Yume Nyaki": ["dreamingFIFI", "Nexus0.10"],
              "Wakana Nikki": ["Rindre", "Doc Saturn", "Annie-Mienai"], "Dreams of Dead": ["Djeck"],
              "Citrus": ["im berond"], "Project Somnia": ["GunsForGuns34", "charii", "Mishanator5"],
              "Black Rain": ["Murasaki no Yume", "Vangare"], "Cyphersomnia": [], "Yume Nikki Solitude": [], "Note Dream": ["Dragerasor", "ZLD1", "oliver", "Moucky"],
              "Without a Clear Path": []}
    identity = {"kontena": "Kontentsu", "samenika": "2i9", "noiracide": "Romain",
                "river": "Ruri", "rurima": "Beloth", "milica": "Noyemi K", "ferdy": "Stheven",
                "saba": "Sabamiso", "koronba": "N3", "sunflower starman": "GALAXY",
                "spectrumw": "QMark", "vangare 4453": "Vangare"}
    linked_credits = {
        "saba": ("saba", "sabamiso"), "koronba": ("Koronba", "n3"),
        "sunflower starman": ("Sunflower Starman", "GALAXY"), "spectrumw": ("SpectrumW", "QMark"),
        "vangare 4453": ("Yume 2kki:Authors", "Rightmock Mirchway")
    }
    verified = {
        "Collective Unconscious": ["bralsra"],
        "Uneven Dream": ["gummy", "Hashtag_Underscore"]
    }
    aliases = {
        "Ruri": ("Uneven Dream:Authors", ["River", "Hecatia"]),
        "Beloth": ("Uneven Dream:Authors", ["Rurima"]),
        "Noyemi K": ("Uneven Dream:Authors", ["Milica"]),
        "José Ruiz": ("Uneven Dream:Authors", ["BackBeatAnthem", "John Ruiz"]),
        "Stheven": ("Yume 2kki:Authors", ["Ferdy", "gH8PoF17WqX"]),
        "BWF5": ("Collective Unconscious:Authors", ["Maylily"]),
        "Maple": ("Collective Unconscious:Authors", ["lumiscosity"])
    }
    catalog = json.loads(Path("data/current.json").read_text(encoding="utf8"))["catalog"]
    existing = {canonical(a["name"]): a for a in catalog["authors"]}
    authors = {}
    records = {}
    for game, page in games.items():
        raw = field(page["text"], "Creator")
        refs = []
        names = []
        if game in large:
            key = game + " Map Authors"
            members = cached(key, None)
            names = [x["title"].split(":", 1)[1] for x in members]
            refs.append({"title": "Category:" + key, "url": WIKI + "Category:" + key.replace(" ", "_")})
            roster = teams[game + ":Authors"]
            refs.append(source(roster))
            for name in verified.get(game, []):
                if not re.search(r"\|author_name\s*=\s*" + re.escape(name) + r"\s*\n", roster["text"]):
                    raise ValueError("Review developer: " + name)
                names.append(name)
        elif game in groups:
            roster, names = groups[game]
            entry = teams.get(roster) or creators[roster]
            if not all(re.search(re.escape(n), entry["text"], re.I) for n in names):
                raise ValueError("Review roster: " + game)
            refs.append(source(entry))
        elif game in manual:
            names = manual[game]
        else:
            # Protect names and external URLs inside links before splitting explicit lists.
            value = re.sub(r"\[\[([^\]|]+)(?:\|[^\]]*)?\]\]", lambda m: m[1], raw)
            value = re.sub(r"\[https?://\S+\s+([^\]]+)\]", r"\1", value)
            names = re.split(r"\s*,\s*|\s+and\s+", value)
            if game not in {"A Quiet Air", "Yoake"} and (re.search(r"\b(?:team|group|studio|studios|productions?|developers|community|games|anons|collective|archives)\b|"
                         r"\b(?:unknown|anonymous|various|others)\b|\b\w+Studios\b|^\?|^N/A$",
                         value, re.I) or game in {"Eutanazie", "POSTMORTEM", "Visare", "Other Realm", "R1VEN"}):
                review.add(game)
                names = []
                for name in links(raw):
                    if creators.get(name, {}).get("revision"):
                        refs.append(source(creators[name]))
        if game == "Black Rain":
            refs.extend(source(teams[title]) for title in ["Yume 2kki:Authors", "Uneven Dream:Authors"])
        if game in {"Black Rain", "Cyphersomnia", "Yume Nikki Solitude", "Without a Clear Path"}:
            refs.extend(source(creators[n]) for n in links(raw) if creators.get(n, {}).get("revision"))
        ids = []
        for name in names:
            name = re.sub(r"^:?(?:Category|User):", "", name.strip(), flags=re.I)
            if not name:
                continue
            page_info = creators.get(name)
            if page_info and page_info["revision"]:
                name = re.sub(r"^Category:", "", page_info["title"])
            canonical_name = identity.get(canonical(name), name)
            match = existing.get(canonical(canonical_name))
            key = match["id"] if match else "fangame:" + canonical(canonical_name)
            if key not in authors:
                authors[key] = {"id": key, "name": match["name"] if match else canonical_name, "aliases": []}
            record = authors[key]
            if page_info and page_info["revision"]:
                record.setdefault("source", source(page_info))
            if name != record["name"] and name not in record["aliases"]:
                record["aliases"].append(name)
            if canonical(name) in linked_credits:
                page_title, marker = linked_credits[canonical(name)]
                identity_page = teams.get(page_title) or creators[page_title]
                if marker not in identity_page["text"]:
                    raise ValueError("Review linked developer: " + name)
                record["identitySource"] = source(identity_page)
            if record["name"] in aliases:
                page_title, alternatives = aliases[record["name"]]
                roster = teams[page_title]
                if any(alias not in roster["text"] for alias in alternatives):
                    raise ValueError("Review aliases: " + record["name"])
                record["identitySource"] = source(roster)
                for alias in alternatives:
                    if alias not in record["aliases"]:
                        record["aliases"].append(alias)
            if canonical(name) == "kontena":
                record["identitySource"] = source(teams["Kontena"])
            if key == "2i9" and game == "Dream Factory":
                record["identitySource"] = source(teams["Dream Factory Production Committee"])
                if "Samenika" not in record["aliases"]:
                    record["aliases"].append("Samenika")
            if key not in ids:
                ids.append(key)
        if len(ids) > LIMIT:
            status = "large"
        elif game in review or not ids:
            status = "review"
        else:
            status = "eligible"
        records[game] = {"creator": raw, "authors": ids, "status": status, "sources": refs}
        if status == "review":
            records[game]["reviewReason"] = "incomplete-or-ambiguous-credits"
    return records, list(authors.values())


def references(games, heroes, refs, extra):
    aliases = {canonical(key): value["title"] for key, value in extra.items()}
    titles = {}
    for title in games:
        key = canonical(title)
        titles[key] = None if key in titles else title
    owners = {}
    for title, game in games.items():
        raw = field(game["text"], "Protagonist")
        names = links(raw)
        if not names and not re.search(r"^(?:N/A|Unknown|Various|None|\?|\[http|Protagonist)", raw, re.I):
            names = re.split(r"\s*/\s*", raw.replace("'", "").split(" (")[0])
        for name in names:
            entry = heroes.get(name) or extra.get(name)
            if entry and entry["revision"]:
                owners.setdefault(entry["title"], set()).add(title)

    def game_name(name):
        if name in games:
            return name
        return titles.get(canonical(aliases.get(canonical(name), name)))

    def character_name(name):
        entry = heroes.get(name) or extra.get(name)
        return entry["title"] if entry else name

    observations = {}
    unresolved = []
    def add(origin, target, page, line, route, subject, scene):
        if origin == target:
            return
        key = (origin, target)
        item = {"route": route, "source": source(page, line), "subject": subject}
        if scene:
            item["scene"] = scene
        observations.setdefault(key, []).append(item)

    def plain(text):
        text = re.sub(r"\[\[(?:File|Image):[^\]]+\]\]", "", text, flags=re.I)
        text = re.sub(r"\[\[(?:[^\]|]+\|)?([^\]]+)\]\]", r"\1", text)
        return re.sub(r"<[^>]+>|'{2,}|\{\{[^}]*\}\}", "", text).strip(" |!\n")[:320]

    # Use the first column of each appearance row, never the character page as source.
    for name, targets in owners.items():
        page = next((v for v in heroes.values() if v["title"] == name), extra.get(name))
        if not page:
            continue
        section = appearances(page["text"])
        if not section:
            continue
        first = page["text"][:page["text"].index(section)].count("\n") + 1
        for row in re.split(r"(?m)^\|-.*\n", section):
            header = next((s for s in row.splitlines() if s.startswith("|") and not s.startswith("|}")), "")
            origin = next((game_name(x) for x in links(header) if game_name(x)), None)
            if not origin:
                if header and links(header):
                    unresolved.append({"source": source(page, first), "subject": header[:180]})
            elif len(targets) == 1:
                description = [plain(s) for s in row.splitlines() if s.startswith("|") and s != header]
                add(origin, next(iter(targets)), page, first, "appearance", name,
                    " ".join(x for x in description if x and x != "}"))
            else:
                unresolved.append({"source": source(page, first), "subject": name, "candidates": sorted(targets)})
            first += row.count("\n") + 1

    for path, page in refs.items():
        if not page["revision"]:
            continue
        origin = path.removesuffix("/reference")
        lines = page["text"].splitlines()
        heading = ""
        for number, line in enumerate(lines, 1):
            if line.startswith("=="):
                heading = plain(line.strip("="))
            if line.startswith(("{{Gamepage", "[[Category:", "==", "<gallery", "{|")):
                continue
            names = links(line) + re.findall(r"\{\{gamearticle\|([^}|]+)", line, re.I)
            for name in names:
                if re.match(r"^(?:File|Image|Category|Wikipedia|Template):", name, re.I):
                    continue
                target = game_name(name)
                character = character_name(name)
                if not target and len(owners.get(character, [])) == 1:
                    target = next(iter(owners[character]))
                if target:
                    location = next((plain(s) for s in lines[number:number + 5] if "Location:" in s), "")
                    scene = " · ".join(x for x in [heading, location or plain(line)] if x)
                    add(origin, target, page, number, "reference", name, scene)
                elif character in owners:
                    unresolved.append({"source": source(page, number), "subject": name,
                                       "candidates": sorted(owners[character])})
    result = []
    for (origin, target), evidence in sorted(observations.items()):
        result.append({"from": games[origin]["pageid"], "to": games[target]["pageid"], "observations": evidence})
    return result, unresolved


def extra_creators():
    names = set()
    for page in cached("games", None).values():
        raw = field(page["text"], "Creator")
        if not links(raw) and not re.search(r"^\[|^Unknown$|^/v/|^\?", raw, re.I):
            names.update(re.split(r"\s*,\s*|\s+and\s+", raw))
    names.update(["Nabisae", "Gosui", "TITONEHO", "S.Izumina", "Viola", "Mpiku", "Humiha", "Hinamokke", "TaSK",
                  "Saki-Izuriha", "2i9", "Kontena", "oudn", "Romain", "Ruri", "River", "Doc Saturn", "Calci Soya", "JPiggs"])
    cached("extra-creators", lambda: pages(sorted(names)))


def export():
    games = cached("games", None)
    heroes = cached("heroes", None)
    refs = cached("references", None)
    images = cached("images", None)
    images.update(cached("image-fixes", None))
    cached_files = cached("file-pages", None)
    creators = cached("creators", None)
    creators.update(cached("extra-creators", None))
    authors_by_game, authors = author_records(games, creators, cached("teams", None))
    citations, unresolved = references(games, heroes, refs, cached("extra", None))
    works = []
    for title, page in games.items():
        image = field(page["text"], "image")
        ref = refs[title + "/reference"]
        record = {"id": page["pageid"], "title": title, "source": source(page), "date": field(page["text"], "Date"),
                  "protagonist": field(page["text"], "Protagonist"), **authors_by_game[title]}
        if title == "Remedy" and not record["date"]:
            # The download table dates Alpha 3, while the gamebox leaves Date blank.
            match = re.search(r"(?m)^\|\{\{Date\|(\d{4}-\d{2}-\d{2})\}\}", page["text"])
            if match:
                record["date"] = match[1]
                record["dateSource"] = source(page, page["text"][:match.start()].count("\n") + 1)
        if image:
            record["image"] = images[image_title(page)]
            file_page = cached_files[image_title(page)]
            record["image"]["revision"] = file_page["revision"]
            record["image"]["templates"] = re.findall(r"\{\{([^|}\n]+)", file_page["text"])
            if "CC-BY-SA" in record["image"]["templates"]:
                record["image"]["licenseNote"] = "https://creativecommons.org/licenses/by-sa/3.0/"
        if ref["revision"]:
            record["reference"] = source(ref)
        works.append(record)
    entries = cached("catalogue", None)
    if len(works) != len(entries) or {x["id"] for x in works} != {x["pageid"] for x in entries}:
        raise ValueError("Mismatched catalogue IDs")
    if len({(x["from"], x["to"]) for x in citations}) != len(citations):
        raise ValueError("Duplicate reference pair")
    checked = cached("checked", lambda: datetime.now(timezone.utc).date().isoformat())
    output = {"checked": checked, "source": WIKI + "Category:Fangames",
              "largeAbove": LIMIT, "works": works, "authors": authors, "references": citations,
              "unresolved": unresolved}
    path = Path("data/fangames.json")
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    temp.replace(path)
    print(len(works), "works", len(authors), "authors", len(citations), "references", len(unresolved), "unresolved")


if __name__ == "__main__":
    collect()
    extra_sources()
    extra_creators()
    image_cache = cached("images", images)
    missing = sorted({image_title(x) for x in cached("games", None).values()
                      if field(x["text"], "image") and image_title(x) not in image_cache})
    cached("image-fixes", lambda: images(missing) if missing else {})
    cached("file-pages", lambda: pages(sorted({image_title(x) for x in cached("games", None).values()
                                            if field(x["text"], "image")})))
    export()
