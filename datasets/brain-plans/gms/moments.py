#!/usr/bin/env python3
"""Decision moments from Critical Role Wiki transcripts of tables run by GMs other than Matt Mercer.

Fetches every transcript page through the wiki's MediaWiki API (CC BY-SA), names each episode's GM as the speaker who most often
calls for rolls (ties go to the most frequent speaker), and keeps GM setup -> player declarations -> GM ruling exchanges where a
player acts and the GM resolves it.
Writes one moments-<cohort>.jsonl per GM cohort for plan writers.

  python3 datasets/brain-plans/gms/moments.py [--cache .cache/crwiki] [--out out/gm-moments] [--strict]
"""
import argparse, collections, concurrent.futures, json, os, random, re, urllib.parse, urllib.request
from pathlib import Path

API = "https://criticalrole.fandom.com/api.php"
WIKI = "https://criticalrole.fandom.com/wiki/"
LICENSE = "CC BY-SA 3.0"
NOT_PLAY = re.compile(r"Talks Machina|Q&A|Fireside|Wrap|Tale Gate|Comic-Con|Roundtable|Intimate|Session Zero|Anime NYC|Answers")
COHORTS = {"BRENNAN": "brennan", "AABRIA": "aabria", "SAM": "sam", "LIAM": "liam"}
NAMES = {"BRENNAN": "Brennan Lee Mulligan", "AABRIA": "Aabria Iyengar", "SAM": "Sam Riegel", "LIAM": "Liam O'Brien",
         "MARISHA": "Marisha Ray", "TRAVIS": "Travis Willingham", "TALIESIN": "Taliesin Jaffe", "SPENSER": "Spenser Starke",
         "BRIAN": "Brian W. Foster", "LAURA": "Laura Bailey", "ASHLEY": "Ashley Johnson", "ASHLY": "Ashly Burch",
         "MARK": "Mark Hulmes", "GEORGE": "George Primavera", "ROBBIE": "Robbie Daymond", "STEPHEN": "Stephen Colbert"}
CROWD = {"ALL", "EVERYONE", "MULTIPLE", "AUDIENCE", "CREW", "BOTH", "OFF-SCREEN", "VOICE", "VOICES", "SEVERAL"}
LINE = re.compile(r"^([A-Z][A-Z .'\-]{1,20}):\s*(.*)$")
ACTION = re.compile(r"\b(I (want to|would like to|'d like to|try to|attack|cast|go|move|run|grab|pull|search|look|check|use|swing|"
                    r"shoot|fire|sneak|hide|ask|say|tell|buy|sell|help|give|draw|throw|jump|climb|rage|dash|disengage|investigate|"
                    r"examine|open|pick|persuade|insight|perception)|can I|could I|is there|do I see|what do I|how far|I'm going to|I'll)\b", re.I)
ASKS_ROLL = re.compile(r"\b(make (me )?an? \b[^.?!]{0,30}\b(check|save|saving throw|roll)|roll (for )?(initiative|perception|stealth|me)|"
                       r"go ahead and roll|give me an? \b[^.?!]{0,25}\b(check|roll|save))", re.I)
FIRST_PERSON = re.compile(r"\b(I|I'll|I'd|I'm|we|we'll|let me|let's)\b[^.?!]{0,25}$", re.I)
RULING = re.compile(r"\b(roll|check|saving throw|save|damage|advantage|disadvantage|hits?|miss|DC|perception|investigation|insight|"
                    r"stealth|persuasion|deception|intimidation|athletics|acrobatics|initiative|d20|you see|you notice|you find|"
                    r"go ahead|make a|natural|crit)", re.I)
CATEGORIES = [("combat", r"attack|hit|damage|sword|axe|bow|swing|strike|initiative|AC\b|crit|shoot"),
              ("spell", r"\bcast|spell|slot|cantrip|ritual|concentrat"), ("stealth", r"sneak|stealth|hide|hidden|quiet"),
              ("perception", r"perception|notice|look around|do I see|listen|hear"),
              ("investigation", r"investigat|search|examine|inspect|read|study"),
              ("social", r"persua|decept|intimid|insight|convince|lie|ask (him|her|them)|tell (him|her|them)"),
              ("trade", r"buy|sell|gold|coin|price|cost|shop"),
              ("movement", r"climb|jump|run|move|swim|ride|travel|door|athletics|acrobatics"),
              ("help", r"help|heal|stabiliz|potion|assist"), ("rest", r"rest|sleep|camp"),
              ("rules", r"how does|rule|can I use|does that|bonus action|reaction")]


def api(**params):
    request = urllib.request.Request(f"{API}?{urllib.parse.urlencode({**params, 'format': 'json'})}",
                                     headers={"User-Agent": "astarion-dataset (github.com/kerbaras/astarion)"})
    return json.load(urllib.request.urlopen(request, timeout=120))


def episodes():
    """Titles of every page with a /Transcript subpage."""
    titles, more = [], {}
    while True:
        data = api(action="query", list="allpages", apnamespace=0, aplimit=500, **more)
        titles += [p["title"] for p in data["query"]["allpages"]]
        if "continue" not in data:
            return [t[: -len("/Transcript")] for t in titles if t.endswith("/Transcript") and not NOT_PLAY.search(t)]
        more = {"apcontinue": data["continue"]["apcontinue"]}


def transcript(title, cache):
    path = cache / (re.sub(r"[^A-Za-z0-9]+", "_", title)[:120] + ".txt")
    if not path.exists():
        page = next(iter(api(action="query", prop="revisions", rvprop="content", rvslots="main",
                             titles=f"{title}/Transcript")["query"]["pages"].values()))
        path.write_text(page["revisions"][0]["slots"]["main"]["*"])
    return path.read_text()


def calls_for_roll(line):
    """A roll call the speaker gives someone else, not "can I make a perception check?"."""
    return any(not FIRST_PERSON.search(line[: m.start()]) for m in ASKS_ROLL.finditer(line))


def category(text):
    return next((name for name, pattern in CATEGORIES if re.search(pattern, text, re.I)), "other")


def moments(title, text, strict):
    turns = [[m.group(1).strip(), re.sub(r"\[\[([^|\]]*\|)?([^\]]*)\]\]", r"\2", m.group(2)).strip()]
             for m in (LINE.match(line.strip()) for line in text.splitlines()) if m]
    speakers = collections.Counter(s for s, _ in turns if s not in CROWD)
    if sum(speakers.values()) < 300:
        return
    asks = collections.Counter(s for s, line in turns if s in speakers and calls_for_roll(line))
    gm = max(speakers, key=lambda s: (asks[s], speakers[s]))
    if gm == "MATT":
        return
    name = NAMES.get(gm, gm.title())
    i = 0
    while i < len(turns) - 2:
        if turns[i][0] != gm:
            i += 1
            continue
        j, players = i + 1, []
        while j < len(turns) and turns[j][0] != gm and len(players) < 6:
            if turns[j][0] not in CROWD:
                players.append({"speaker": turns[j][0], "text": turns[j][1], "turn": j})
            j += 1
        setup, ruling = turns[i][1], turns[j][1] if j < len(turns) else ""
        if (players and j < len(turns) and turns[j][0] == gm and any(ACTION.search(p["text"]) for p in players)
                and (RULING.search(ruling) or not strict) and 40 < len(setup) < 1500 and len(ruling) > 30):
            yield COHORTS.get(gm, "guests"), {
                "id": f"crwiki/{re.sub(r'[^A-Za-z0-9]+', '_', title)[:60]}/{i}", "episode": title, "gm": name, "turns": [i, j],
                "category": category(" ".join(p["text"] for p in players) + " " + ruling), "strict": bool(RULING.search(ruling)),
                "dmSetup": setup[-900:], "players": players, "dmRuling": ruling[:900],
                "source": {"dataset": "Critical Role Wiki transcripts", "url": WIKI + urllib.parse.quote(f"{title}/Transcript".replace(" ", "_")),
                           "license": LICENSE, "gm": name}}
            i = j
        else:
            i += 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=".cache/crwiki")
    ap.add_argument("--out", default="out/gm-moments")
    ap.add_argument("--strict", action="store_true", help="only rulings that name a roll, check or result")
    a = ap.parse_args()
    cache, out = Path(a.cache), Path(a.out)
    cache.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    titles = episodes()
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        texts = dict(zip(titles, pool.map(lambda t: transcript(t, cache), titles)))
    cohorts = collections.defaultdict(list)
    for title in sorted(texts):
        for cohort, moment in moments(title, texts[title], a.strict):
            cohorts[cohort].append(moment)
    random.seed(7)
    for cohort, rows in sorted(cohorts.items()):
        random.shuffle(rows)
        with open(out / f"moments-{cohort}.jsonl", "w") as f:
            f.writelines(json.dumps(m, ensure_ascii=False) + "\n" for m in rows)
        gms = collections.Counter(m["gm"] for m in rows)
        print(f"{cohort}: {len(rows)} moments from {len({m['episode'] for m in rows})} episodes, GMs {dict(gms.most_common())}")


if __name__ == "__main__":
    main()
