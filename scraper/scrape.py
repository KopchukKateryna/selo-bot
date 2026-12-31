"""Скрапер «Сяйва Наливайківки» (тест): графік ДТЕК для черги села -> окремий Worker (/ingest).

Запускається в GitHub Actions щохвилини: `python scrape.py` — лише графік (швидко, одразу в Worker),
`python scrape.py notice` — лише оголошення ДТЕК (через браузер, раз на 5 хв окремо, щоб не затримувати графік). Адреса — будь-який будинок черги 6.2 (задається у файлі запуску).
Ключа немає: Worker перевіряє «посвідчення» (OIDC), яке GitHub видає кожному запуску цього репозиторію.
Логіка звернення до ДТЕК — та сама, що в перевіреному скрапері «Сяйва наших вікон».
"""
import asyncio
import html as html_lib
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from dtek_client import DtekClient
from dtek_client.exceptions import DtekClientError

from backup import fetch_backup

SITE = os.getenv("DTEK_SITE", "krem")
CITY = os.environ["CITY"]
STREET = os.environ["STREET"]
HOUSE = os.environ["HOUSE"]
# одна або кілька адрес Worker-а через кому (на час переїзду — стара й нова)
WORKER_URLS = [u.strip().rstrip("/") for u in os.environ["WORKER_URL"].split(",") if u.strip()]
INGEST_TOKEN = os.getenv("INGEST_TOKEN", "")
# інші черги села (напр. "5.1,5.2,1.1"): ДТЕК віддає графіки всіх черг тим самим запитом
EXTRA_GROUPS = [g.strip() for g in os.getenv("EXTRA_GROUPS", "").split(",") if g.strip()]
TZ = ZoneInfo("Europe/Kyiv")


# cookies після браузерної перевірки зберігаємо у файл: скрипт стартує щохвилини окремим процесом,
# і без цього браузер відкривався б щоразу. Живуть лише в межах одного запуску GitHub Actions.
COOKIE_FILE = os.getenv("DTEK_COOKIE_FILE", "/tmp/selo-dtek-cookies.json")
COOKIE_MAX_AGE = 20 * 60  # сек; старіші — заново через браузер
RESERVED_COOKIES = {"expires", "path", "comment", "domain", "max-age", "secure",
                    "httponly", "version", "samesite", "partitioned"}


def _load_cookies():
    try:
        with open(COOKIE_FILE, encoding="utf-8") as f:
            d = json.load(f)
        if time.time() - d["at"] < COOKIE_MAX_AGE:
            return d["cookies"], d.get("csrf")
    except Exception:  # noqa: BLE001
        pass
    return None


def _save_cookies(cookies, csrf):
    try:
        with open(COOKIE_FILE, "w", encoding="utf-8") as f:
            json.dump({"at": time.time(), "cookies": cookies, "csrf": csrf}, f)
    except Exception as e:  # noqa: BLE001
        print("Не вдалося зберегти cookies:", e, file=sys.stderr)


def _drop_cookies():
    try:
        os.remove(COOKIE_FILE)
    except OSError:
        pass


async def _browser_client(show_browser: bool, site: str = SITE, cached=None):
    # dtek-blackout-client 0.2+ працює лише з aiohttp-сесією (curl_cffi більше не підходить)
    import aiohttp
    from dtek_client.browser_auth import DEFAULT_BROWSER_USER_AGENT, get_cleared_cookies

    base_url = f"https://www.dtek-{site}.com.ua"
    schedule_url = f"{base_url}/ua/shutdowns"
    if cached:
        cookies, csrf = cached
    else:
        cookies, csrf = await get_cleared_cookies(schedule_url, show_browser=show_browser)
        _save_cookies(cookies, csrf)
    # браузер іноді повертає cookie з назвою на кшталт «Domain» — aiohttp такі не приймає
    skipped = [k for k in cookies if k.lower() in RESERVED_COOKIES]
    if skipped:
        print(f"[browser] пропущено cookie зі службовими назвами: {skipped}", file=sys.stderr)
    cookies = {k: v for k, v in cookies.items() if k.lower() not in RESERVED_COOKIES}
    session = aiohttp.ClientSession(
        cookies=cookies,
        headers={"Accept-Language": "uk,en;q=0.9", "Origin": base_url},
        timeout=aiohttp.ClientTimeout(total=15.0),
    )
    # той самий User-Agent, що й у браузера, — інакше захист ДТЕК не прийме його cookies
    return DtekClient(
        site,
        ajax_url=f"{base_url}/ua/ajax",
        session=session,
        user_agent=DEFAULT_BROWSER_USER_AGENT,
        csrf_token=csrf or None,
    )


async def _fetch_with(client, city=CITY, street=STREET, house=HOUSE):
    """Один запит getHomeNum: графік на сьогодні/завтра + поточне відключення будинку."""
    try:
        async with client as c:
            resp = await c.get_home_num(city, street)
    finally:
        # підставлену (браузерну) сесію бібліотека сама не закриває
        sess = getattr(client, "_session", None)
        if sess is not None and not getattr(sess, "closed", True):
            await sess.close()
    entry = resp.houses.get(house)
    today = tomorrow = None
    extra = {}
    if entry is not None and entry.primary_group and resp.fact is not None:
        today = resp.fact.get_group_today(entry.primary_group)
        tomorrow = resp.fact.get_group_day(resp.fact.today_ts + 86400, entry.primary_group)
        # назва черги в ДТЕК — з префіксом (напр. "GPV6.2"): беремо той самий префікс для інших черг
        m = re.match(r"^(.*?)(\d+\.\d+)$", str(entry.primary_group))
        prefix = m.group(1) if m else ""
        for g in EXTRA_GROUPS:
            try:
                t = resp.fact.get_group_today(prefix + g)
                if t:
                    extra[g] = (t, resp.fact.get_group_day(resp.fact.today_ts + 86400, prefix + g))
            except Exception as e:  # noqa: BLE001  (інші черги — бонус, основна важливіша)
                print(f"Черга {g}: не вдалося взяти графік:", type(e).__name__, e, file=sys.stderr)
    return today, tomorrow, entry, extra


async def fetch_raw(site=SITE, city=CITY, street=STREET, house=HOUSE):
    """Спершу звичайний запит, потім браузер (headless), потім браузер із вікном (під xvfb)."""
    errors = []
    try:
        return await _fetch_with(DtekClient(site), city, street, house)
    except Exception as e:  # noqa: BLE001
        errors.append(f"plain: {type(e).__name__}")
    cached = _load_cookies()
    if cached:
        try:
            return await _fetch_with(await _browser_client(False, site, cached), city, street, house)
        except Exception as e:  # noqa: BLE001
            _drop_cookies()  # cookies застаріли — далі повна спроба з браузером
            errors.append(f"cached: {type(e).__name__}")
    for show in (False, True):
        try:
            return await _fetch_with(await _browser_client(show, site), city, street, house)
        except Exception as e:  # noqa: BLE001
            errors.append(f"browser(show={show}): {type(e).__name__}: {e}")
    raise DtekClientError("; ".join(errors))


def to_intervals(slots):
    """{'1': 'yes'|'no'|'first'|'second'|..., ...} -> [[start_min, end_min, 'off'|'maybe'], ...].

    Слот N = година (N-1):00–N:00; 'no' = відключення, 'first'/'second' = перша/друга
    половина години, 'maybe'/'mfirst'/'msecond' = можливе відключення.
    """
    parts = {
        "no": (0, 60, "off"), "first": (0, 30, "off"), "second": (30, 60, "off"),
        "maybe": (0, 60, "maybe"), "mfirst": (0, 30, "maybe"), "msecond": (30, 60, "maybe"),
    }
    segs = []
    for key, status in slots.items():
        try:
            hour = int(key) - 1
        except (TypeError, ValueError):
            continue
        name = str(getattr(status, "value", status)).lower()
        if name in parts:
            a, b, state = parts[name]
            segs.append([hour * 60 + a, hour * 60 + b, state])
    segs.sort()
    result = []
    for seg in segs:
        if result and result[-1][1] == seg[0] and result[-1][2] == seg[2]:
            result[-1][1] = seg[1]
        else:
            result.append(seg)
    return result


def _parse_dt(text):
    """'26.03.2026 09:00' або '14:21 30.10.2026' -> ISO-рядок з київським часом (або None)."""
    text = " ".join(str(text or "").split())
    for fmt in ("%d.%m.%Y %H:%M", "%H:%M %d.%m.%Y", "%d.%m.%Y %H:%M:%S", "%H:%M:%S %d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=TZ).isoformat()
        except ValueError:
            continue
    return None


def to_outage(entry):
    """Поточне відключення будинку з відповіді ДТЕК -> dict або None."""
    if entry is None:
        return None
    reason = (entry.sub_type or "").strip()
    start_raw = (entry.start_date or "").strip()
    end_raw = (entry.end_date or "").strip()
    if not reason and not start_raw:
        return None
    kind_raw = str(entry.outage_type or "").strip()
    low = reason.lower()
    if "авар" in low or "екстр" in low:
        kind = "emergency"
    elif kind_raw == "1" or "план" in low:
        kind = "planned"
    else:
        kind = "other"
    return {
        "kind": kind,
        "reason": reason[:200],
        "start": _parse_dt(start_raw),
        "end": _parse_dt(end_raw),
        "start_raw": start_raw[:40],
        "end_raw": end_raw[:40],
        "type_raw": kind_raw[:10],
    }


NOTICE_START = "шановні клієнти"
NOTICE_END = ("дякуємо",)
# далі йде довідка сторінки, а не оголошення («…аварійні або планові відключення…»)
NOTICE_HELP = ("перевірка поточних", "бажаєте дізнатис", "про графіки", "відсутнє світло", "поширені запитання")


def page_ready(text):
    """Справжня сторінка ДТЕК, а не перевірка захисту.

    Під час екстрених відключень ДТЕК прибирає графік і пошук адреси — сторінка стає короткою,
    тому крім довжини впізнаємо її за власними заголовками.
    """
    low = str(text or "").lower()
    return "графік" in low and (len(low) > 2000 or "відсутнє світло" in low or NOTICE_START in low)


def parse_notice(page_text):
    """Текст сторінки відключень -> оголошення ДТЕК (вікно «Шановні клієнти!») або «немає».

    Шукаємо саме це вікно, а не будь-які згадки на сторінці (у довідці теж пишуть про
    екстрені відключення). Повертає {active, noSchedule, text}.
    """
    lines = [" ".join(l.split()) for l in str(page_text or "").splitlines()]
    lines = [l for l in lines if l]
    # оголошень може бути кілька (напр. «технічні роботи» й «екстрені») — беремо найважливіше
    starts = [i for i, l in enumerate(lines) if l.lower().startswith(NOTICE_START)]
    found = [_parse_block(lines, i) for i in starts]
    if not found:
        return {"active": False, "noSchedule": False, "text": ""}
    return max(found, key=lambda n: (n["noSchedule"], n["active"]))


def _parse_block(lines, start):
    body = []
    for l in lines[start + 1:start + 20]:
        if l.lower().startswith(NOTICE_END + NOTICE_HELP + (NOTICE_START,)):
            break
        body.append(l)
    text = " ".join(body)[:600]
    low = text.lower()
    # лише справжні екстрені («введені / діють екстрені відключення»), а не «щоб уникнути екстрених»
    emergency = re.search(r"(введен\w*|запроваджен\w*|застосован\w*|діють)\s+(\S+\s+)?екстрен", low) is not None
    no_schedule = emergency and ("не діють" in low or "не діє" in low)
    # показуємо лише важливе: екстрені відключення або аварія (звичайні оголошення — ні)
    active = emergency or "авар" in low
    return {"active": active, "noSchedule": no_schedule, "text": text if active else ""}


NOTICE_JS = """() => {
  const leaf = [...document.querySelectorAll('body *')]
    .filter(e => e.children.length === 0 && /шановні\\s+клієнти/i.test(e.textContent || ''))[0];
  if (!leaf) return null;
  let box = leaf;
  while (box.parentElement && box.parentElement !== document.body && !/дякуємо/i.test(box.textContent || '')
         && (box.textContent || '').length < 5000) box = box.parentElement;
  for (let n = box; n && n !== document.body; n = n.parentElement) {
    if (getComputedStyle(n).display === 'none') n.style.setProperty('display', 'block', 'important');
    n.style.setProperty('visibility', 'visible', 'important');
  }
  return box.innerText || box.textContent || null;
}"""


async def fetch_notice(site=SITE):
    """Відкриває сторінку відключень у браузері (сайт захищений) і читає оголошення ДТЕК.

    None — сторінку прочитати не вдалося (тоді Сяйво лишає попередній стан).
    """
    from playwright.async_api import async_playwright

    url = f"https://www.dtek-{site}.com.ua/ua/shutdowns"
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False)
        try:
            page = await browser.new_page(locale="uk-UA")
            await page.goto(url, wait_until="domcontentloaded", timeout=45000)
            text = ""
            for _ in range(20):  # захист сайту спершу показує перевірку — чекаємо справжню сторінку
                await page.wait_for_timeout(1500)
                text = await page.evaluate("document.body ? document.body.innerText : ''")
                if page_ready(text):
                    break
            else:
                print(f"[{site}] сторінка не схожа на справжню: {len(text)} символів,", repr(text[:150]))
                return None
            await page.wait_for_timeout(2500)  # оголошення з'являється вікном трохи пізніше
            for _ in range(6):  # …інколи аж за кілька секунд — чекаємо ще до 9 с, поки його стане видно
                if NOTICE_START in (await page.evaluate("document.body.innerText")).lower():
                    break
                await page.wait_for_timeout(1500)
            # вікно «Шановні клієнти!» може бути приховане (показується пізніше) — знаходимо його в коді
            # сторінки, тимчасово робимо видимим і беремо текст із розбивкою на рядки
            box = await page.evaluate(NOTICE_JS)
            html = await page.content()
            print(f"[{site}] вікно «Шановні клієнти!»:", "знайдено" if box else "не знайдено",
                  "| у коді сторінки:", "є" if NOTICE_START in html.lower() else "немає")
            return parse_notice(box or text)
        finally:
            await browser.close()


# ---------- запасне джерело оголошень: офіційний Telegram-канал ДТЕК (веб-версія, без входу) ----------
TG_URL = "https://t.me/s/dtek_ua"
TG_MAX_AGE_H = 24  # старішим новинам не віримо: про скасування канал пише не завжди
TG_REGION = ("київщин", "київська област", "київській област", "київської област", "київську област")
TG_OURS = "бучанськ"
TG_OTHERS = ("білоцерківськ", "бориспільськ", "броварськ", "вишгородськ", "обухівськ", "фастівськ")
TG_CANCEL = re.compile(r"екстрен\w+ відключен\w+[^.!?]{0,40}скасован|скасован\w*[^.!?]{0,40}екстрен|поверта\w+ до (стабілізаційн\w+ )?графік")
TG_ON = re.compile(r"екстрен\w+ відключен")


def _tg_kind(text):
    """Один допис -> 'on' (екстрені діють у нас), 'off' (скасовано) або None (не про нас)."""
    low = " ".join(text.lower().split())
    if not any(x in low for x in TG_REGION):
        return None
    # новина лише про інші райони області нас не стосується
    if TG_OURS not in low and "всій області" not in low and any(x in low for x in TG_OTHERS):
        return None
    if TG_CANCEL.search(low.rsplit("upd", 1)[-1]):  # канал дописує «UPD: … скасовано» у той самий допис
        return "off"
    return "on" if TG_ON.search(low) else None


def parse_channel(page, now=None):
    """HTML веб-версії каналу -> оголошення. Діє найновіша новина про нашу область за останню добу."""
    now = now or datetime.now(TZ)
    posts = []
    for block in page.split("tgme_widget_message_wrap")[1:]:
        t = re.search(r'<time[^>]*datetime="([^"]+)"', block)
        m = re.search(r'<div class="tgme_widget_message_text[^>]*>(.*?)</div>', block, re.S)
        if t and m:
            txt = html_lib.unescape(re.sub(r"<[^>]+>", "", re.sub(r"<br\s*/?>", "\n", m.group(1))))
            posts.append((datetime.fromisoformat(t.group(1)), txt))
    if not posts:
        return None  # канал не прочитано — лишаємо попередній стан
    posts.sort(key=lambda x: x[0], reverse=True)
    for at, txt in posts:
        if now - at > timedelta(hours=TG_MAX_AGE_H):
            break
        kind = _tg_kind(txt)
        if kind:
            on = kind == "on"
            return {"active": on, "noSchedule": on, "text": "Діють екстрені відключення. " + " ".join(txt.split())[:300] if on else "",
                    "src": "telegram", "at": at.isoformat()}
    return {"active": False, "noSchedule": False, "text": "", "src": "telegram"}


def fetch_channel():
    req = urllib.request.Request(TG_URL, headers={"User-Agent": "selo-scraper/1.0", "Accept-Language": "uk"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return parse_channel(r.read().decode("utf-8", "replace"))


def auth_token() -> str:
    """Ключ (якщо заданий) або «посвідчення» GitHub Actions для аудиторії selo-bot."""
    if INGEST_TOKEN:
        return INGEST_TOKEN
    url, tok = os.getenv("ACTIONS_ID_TOKEN_REQUEST_URL"), os.getenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
    if not url or not tok:
        raise RuntimeError("немає посвідчення GitHub (потрібен permissions: id-token: write)")
    req = urllib.request.Request(url + "&audience=selo-bot", headers={"Authorization": f"Bearer {tok}"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())["value"]


def post(payload: dict) -> None:
    """Шле дані на кожну адресу по черзі; збій однієї не заважає іншим."""
    data = json.dumps(payload).encode()
    token = auth_token()
    errors = []
    for base in WORKER_URLS:
        req = urllib.request.Request(
            f"{base}/ingest",
            data=data,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "selo-scraper/1.0"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                print("Worker", base, ":", r.status, r.read().decode()[:200])
        except Exception as e:  # noqa: BLE001
            print("Worker", base, ": помилка", type(e).__name__, e, file=sys.stderr)
            errors.append(base)
    if errors and len(errors) == len(WORKER_URLS):
        raise RuntimeError("жодна адреса Worker-а не прийняла дані")


BACKUP_FILE = os.getenv("BACKUP_FILE", "/tmp/selo-backup.json")
BACKUP_EVERY = 5 * 60  # сек: сайт сам оновлюється раз на 5 хв, частіше не турбуємо


def get_backup(group):
    """Запасний графік для черг села; між запитами — щонайменше 5 хв (скрипт стартує щохвилини)."""
    try:
        with open(BACKUP_FILE, encoding="utf-8") as f:
            d = json.load(f)
        if time.time() - d["at"] < BACKUP_EVERY:
            return d["v"] if (d["v"] or {}).get("day") == datetime.now(TZ).date().isoformat() else None
    except Exception:  # noqa: BLE001
        pass
    v = fetch_backup([group] + [g for g in EXTRA_GROUPS if g != group])
    with open(BACKUP_FILE, "w", encoding="utf-8") as f:
        json.dump({"at": time.time(), "v": v}, f)
    return v


async def main() -> None:
    try:
        # весь запуск обривається на 100-й секунді: коли ДТЕК блокує, лишаємо час на запасне джерело й відправку
        today_slots, tomorrow_slots, entry, extra = await asyncio.wait_for(fetch_raw(), timeout=80)
        today = datetime.now(TZ).date()
        # сайт відповів, але графіка на сьогодні немає — це не помилка (див. "none" нижче)
        days = {today.isoformat(): to_intervals(today_slots)} if today_slots else {}
        if tomorrow_slots and days:
            days[(today + timedelta(days=1)).isoformat()] = to_intervals(tomorrow_slots)
        outage = None
        try:
            outage = to_outage(entry)
        except Exception as e:  # noqa: BLE001
            print("Не вдалося розібрати поточне відключення:", type(e).__name__, e, file=sys.stderr)
        group = getattr(entry, "primary_group", None) or ""
        payload = {"ok": True, "days": days, "outage": outage, "group": str(group)}
        if not days:
            payload["none"] = True
        groups = {}
        for g, (t_slots, tm_slots) in extra.items():
            try:
                gd = {today.isoformat(): to_intervals(t_slots)}
                if tm_slots:
                    gd[(today + timedelta(days=1)).isoformat()] = to_intervals(tm_slots)
                groups[g] = gd
            except Exception as e:  # noqa: BLE001
                print(f"Черга {g}: не вдалося розібрати графік:", type(e).__name__, e, file=sys.stderr)
        if EXTRA_GROUPS and days:
            payload["groups"] = groups
        print("Графік отримано, днів:", len(days), "| черга:", group, "| інші черги:", ", ".join(sorted(groups)) or "немає",
              "| відключення:", json.dumps(outage, ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        payload = {"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}
        print("Помилка:", payload["error"], file=sys.stderr)
    if not payload.get("days"):
        try:
            payload["backup"] = await asyncio.to_thread(get_backup, os.getenv("GROUP", "6.2"))
            print("Резервний графік:", json.dumps(payload["backup"], ensure_ascii=False))
        except Exception as e:  # noqa: BLE001
            print("Резервний графік не прочитано:", type(e).__name__, e, file=sys.stderr)
    post(payload)


async def main_notice() -> None:
    """Лише оголошення ДТЕК — окремим запуском, щоб графік не чекав браузера.

    Спершу сайт ДТЕК («Шановні клієнти!»), а якщо він не пускає — офіційний Telegram-канал.
    """
    notice = None
    try:
        notice = await asyncio.wait_for(fetch_notice(), timeout=90)
    except Exception as e:  # noqa: BLE001
        print("Сайт ДТЕК: оголошення не прочитано:", type(e).__name__, e, file=sys.stderr)
    if notice is None:
        try:
            notice = await asyncio.to_thread(fetch_channel)
        except Exception as e:  # noqa: BLE001
            print("Telegram ДТЕК не прочитано:", type(e).__name__, e, file=sys.stderr)
    print("Оголошення ДТЕК:", json.dumps(notice, ensure_ascii=False)[:300])
    if notice is not None:
        post({"notice_only": True, "notice": notice})


if __name__ == "__main__":
    asyncio.run(main_notice() if sys.argv[1:] == ["notice"] else main())
