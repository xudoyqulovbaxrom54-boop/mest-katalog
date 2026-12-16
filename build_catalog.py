"""mest.uz dan e'lon qilingan tovarlarni olib, Mini App uchun catalog.json yozadi.

Daraxt mest-agents dagi ishchi/guruh bilan bir xil: turkum → model → brend.
Faqat standart kutubxona. GitHub Actions har soatda ishga tushiradi.
"""
import html
import json
import re
import sys
import urllib.request

BASE = "https://mest.uz"
TOPICS = [
    ("Запчасти для рохлей и техники", None),
    ("Гидравлические тележки (рохли)", r"тележк|рохл"),
    ("Штабелеры и подъёмные столы", r"штабелер|подъёмный стол|подъемный стол"),
    ("Крановые весы", r"весы"),
    ("Лебёдки и тельферы", r"лебёдк|лебедк|тельфер|таль"),
    ("Станки для гибки арматуры и хомутов", r"гибк|хомут"),
    ("Станки для резки арматуры", r"резк"),
    ("Правильно-отрезные станки", r"правильно"),
    ("Дизельные генераторы", r"дизельн\w* (сварочный )?генератор"),
    ("Бензиновые генераторы", r"генератор"),
    ("Мотопомпы", r"мотопомп"),
    ("Виброплиты и вибротрамбовки", r"виброплит|вибротрамбов"),
    ("Виброрейки", r"виброрейк"),
    ("Другое оборудование", r"."),
]
OTHER = "Boshqa modellar"


def topic(p):
    if p.get("category") == "parts":
        return TOPICS[0][0]
    t = (p.get("title") or "").lower()
    for name, rx in TOPICS[1:]:
        if re.search(rx, t):
            return name
    return TOPICS[-1][0]


def family(title):
    for m in re.finditer(r"\b([A-Z]{1,4})[- ]?(\d{2,5})", title or ""):
        if m.group(1) not in ("MEST", "KW", "HP"):
            return f"{m.group(1)}{m.group(2)}"
    return "Boshqa"


def brand(p):
    return (p.get("brand") or "").strip() or "Brendsiz"


_TR = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
    ["a","b","v","g","d","e","yo","zh","z","i","y","k","l","m","n","o","p","r","s","t",
     "u","f","kh","ts","ch","sh","shch","","y","","e","yu","ya"]))


def product_url(p):
    s = "".join(_TR.get(ch, ch) for ch in (p.get("title") or "").lower())
    return f"{BASE}/product/{re.sub(r'[^a-z0-9]+', '-', s).strip('-')}-{str(p.get('id', ''))[:8]}"


def _esc(s):
    return html.escape(str(s or "").strip())


def _visible(h):
    return len(html.unescape(re.sub(r"<[^>]+>", "", h)))


def caption(p, limit=990):
    """mest-agents guruh.caption_for bilan bir xil, lekin narxsiz: bot narx qatorini o'zi qo'shadi."""
    head = f"<b>{_esc(p.get('title'))}</b>"
    desc = (p.get("description") or "").strip()
    sents = re.split(r"(?<=[.!?])\s+", desc) if desc else []
    specs = [f"• {_esc(k)}: {_esc(v)}" for k, v in (p.get("specs") or {}).items() if str(v).strip()]
    link = f'<a href="{_esc(product_url(p))}">Смотреть на MEST.UZ</a>'

    def build(ns, nspec):
        parts = [head]
        if ns:
            d = " ".join(sents[:ns]) + (" …" if ns < len(sents) else "")
            parts.append(_esc(d))
        if nspec:
            parts.append("\n".join(["<b>Характеристики:</b>"] + specs[:nspec]))
        parts.append(link)
        return "\n\n".join(parts)

    ns, nspec = len(sents), len(specs)
    text = build(ns, nspec)
    while _visible(text) > limit and ns > 1:
        ns -= 1; text = build(ns, nspec)
    while _visible(text) > limit and nspec > 0:
        nspec -= 1; text = build(ns, nspec)
    while _visible(text) > limit and ns > 0:
        ns -= 1; text = build(ns, nspec)
    return text


SKIP = re.compile(r"артикул|модель|бренд|производител|страна|цвет|упаковк|сертификат", re.I)
LOW = re.compile(r"комплектац|по каталогу|гарантия|тип\b", re.I)
PRIO = [r"грузоподъ[её]мн", r"мощност", r"напряжени", r"диаметр|арматур|ø", r"высот[аы] подъ[её]м", r"производительн|подач",
        r"объ[её]м|ёмкост|емкост", r"скорост", r"длин|ширин|габарит|размер", r"вес|масс"]


def top_specs(p, n=4):
    """4 ta eng muhim xarakteristika: yuk ko'tarish, quvvat, kuchlanish, diametr... (artikul, model, kafolat emas)."""
    rows = [(k, str(v).strip()) for k, v in (p.get("specs") or {}).items() if str(v).strip() and not SKIP.search(k)]
    def rank(kv):
        if LOW.search(kv[0]):
            return len(PRIO) + 1
        for i, rx in enumerate(PRIO):
            if re.search(rx, kv[0], re.I):
                return i
        return len(PRIO)
    rows.sort(key=rank)  # barqaror saralash: bir xil darajada kartochkadagi tartib saqlanadi
    return [f"{k}: {v}" for k, v in rows[:n]]


def posts(items):
    out = {}
    for p in items:
        if (p.get("status") or "published") != "published":
            continue
        imgs = [(i if i.startswith("http") else BASE + i) for i in (p.get("images") or [])[:10]]
        top = top_specs(p)
        out[p["id"][:8]] = {"id": p["id"], "t": p.get("title") or "", "top": top, "cap": caption(p), "imgs": imgs}
    return out


def catalog(items):
    pub = [p for p in items if (p.get("status") or "published") == "published"]
    out = []
    for p in pub:
        tp = topic(p)
        same = [x for x in pub if topic(x) == tp]
        fam = family(p.get("title"))
        if fam == "Boshqa" or sum(1 for x in same if family(x.get("title")) == fam) < 2:
            fam = OTHER
        imgs = p.get("images") or []
        img = imgs[0] if imgs else ""
        if img and not img.startswith("http"):
            img = BASE + img
        out.append({"id": p["id"], "t": p.get("title") or "", "p": [tp, fam, brand(p)],
                    "narx": p.get("price") or 0, "img": img})
    order = {name: i for i, (name, _) in enumerate(TOPICS)}
    out.sort(key=lambda x: (order.get(x["p"][0], 99), x["p"][1] == OTHER, x["p"][1], x["p"][2], x["t"]))
    return out


def main(src=None):
    if src:
        data = json.load(open(src, encoding="utf-8"))
    else:
        req = urllib.request.Request(BASE + "/api/market", headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36",
            "Accept": "application/json"})
        data = json.load(urllib.request.urlopen(req, timeout=60))
    items = data["products"] if isinstance(data, dict) else data
    cat = catalog(items)
    if not cat:
        sys.exit("Katalog bo'sh chiqdi, eski catalog.json saqlanadi.")
    with open("catalog.json", "w", encoding="utf-8") as f:
        json.dump(cat, f, ensure_ascii=False, separators=(",", ":"))
    with open("posts.json", "w", encoding="utf-8") as f:
        json.dump(posts(items), f, ensure_ascii=False, separators=(",", ":"))
    print(len(cat), "ta tovar yozildi")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
