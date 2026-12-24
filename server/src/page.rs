//! The pages search engines and link previews read, as they run no script or run it without the API (robots.txt
//! keeps them out of it). A route's page (`/itineraire/c2c-42/aiguille-verte-couloir-couturier`) is the app itself,
//! open on that route, with what the store knows of it already written in the panel: the app's script then draws the
//! full page over it. The lists that lead to every route (`/itineraires/ski-de-rando/ecrins`) are plain pages. The
//! sitemaps name both.

use crate::api::xml;
use crate::geo::Point;
use crate::season::fold;
use crate::{geo, hikefly};
use chrono::NaiveDate;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fmt::Write;

/// The address search engines are given, whichever one the page was asked on.
pub const SITE: &str = "https://rimaye.quentinvedrenne.com";
/// Routes in one sitemap: the format holds 50,000 at most.
pub const PER_SITEMAP: i64 = 40_000;
/// Routes on one page of a list.
pub const PER_LIST: i64 = 100;
/// The routes that name no area, in an activity's lists.
pub const ELSEWHERE: &str = "ailleurs";
/// A list this short says nothing its routes' own pages do not: search engines are not offered it.
const SHORT_LIST: i64 = 5;

/// An activity: Camptocamp's names for it, the app's (app.ts, the Lines menu), how addresses write it, and how a
/// sentence says a route is one of its.
pub struct Sport {
    pub ids: &'static [&'static str],
    pub label: &'static str,
    pub slug: &'static str,
    of: &'static str,
}

const fn sport(
    ids: &'static [&'static str],
    label: &'static str,
    slug: &'static str,
    of: &'static str,
) -> Sport {
    Sport { ids, label, slug, of }
}

pub const SPORTS: [Sport; 8] = [
    sport(&["skitouring"], "Ski de rando", "ski-de-rando", "de ski de rando"),
    sport(&["hiking"], "Randonnée", "randonnee", "de randonnée"),
    sport(&["snow_ice_mixed", "mountain_climbing"], "Alpinisme", "alpinisme", "d’alpinisme"),
    sport(&["rock_climbing"], "Escalade", "escalade", "d’escalade"),
    sport(&["ice_climbing"], "Cascade de glace", "cascade-de-glace", "de cascade de glace"),
    sport(&["via_ferrata"], "Via ferrata", "via-ferrata", "de via ferrata"),
    sport(&["snowshoeing"], "Raquettes", "raquettes", "en raquettes"),
    sport(&["mountain_biking"], "VTT", "vtt", "de VTT"),
];

fn sport_of(activity: &str) -> Option<&'static Sport> {
    SPORTS.iter().find(|s| s.ids.contains(&activity))
}

pub fn sport_named(slug: &str) -> Option<&'static Sport> {
    SPORTS.iter().find(|s| s.slug == slug)
}

const MONTHS: [&str; 12] = [
    "janvier",
    "février",
    "mars",
    "avril",
    "mai",
    "juin",
    "juillet",
    "août",
    "septembre",
    "octobre",
    "novembre",
    "décembre",
];

/// Text as addresses write it: its letters without accents and its digits, each run of anything else a hyphen.
/// « Pointe de l'Étendard : Couloir NE » is `pointe-de-l-etendard-couloir-ne`.
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.to_lowercase().replace('œ', "oe").replace('ß', "ss").chars().map(fold) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_owned()
}

/// Metres as French writes them: 4 122 m, with a narrow no-break space.
fn metres(m: i64) -> String {
    format!("{}{}\u{a0}m", if m < 0 { "-" } else { "" }, count(m.abs()))
}

/// A number with its thousands apart.
fn count(n: i64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push('\u{202f}');
        }
        out.push(c);
    }
    out
}

/// Kilometres, one decimal under ten: 7,8 km.
fn km(m: f64) -> String {
    let km = m / 1000.0;
    if km < 10.0 { format!("{km:.1}\u{a0}km").replace('.', ",") } else { format!("{km:.0}\u{a0}km") }
}

fn day(date: &str) -> Option<String> {
    let mut parts = date.split('-');
    let (year, month, day) =
        (parts.next()?, parts.next()?.parse::<usize>().ok()?, parts.next()?.parse::<u8>().ok()?);
    let of = MONTHS.get(month.checked_sub(1)?)?;
    Some(if day == 1 { format!("1er {of} {year}") } else { format!("{day} {of} {year}") })
}

fn words<'a>(doc: &'a Value, k: &str) -> Vec<&'a str> {
    doc[k].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

fn title(doc: &Value) -> &str {
    doc["title"].as_str().unwrap_or("Itinéraire")
}

/// A document's source, id and kind, as the app's `data-doc` and `?doc=` name it.
fn reference(doc: &Value) -> String {
    let part = |k: &str| doc[k].as_str().unwrap_or_default();
    format!("{}/{}/{}", part("source"), part("kind"), doc["id"])
}

/// The site a route comes from, by name.
fn site_name(source: &str) -> &str {
    match source {
        "c2c" => "Camptocamp",
        "skitour" => "Skitour",
        "swisstopo" => "swisstopo et le CAS",
        "skitourenguru" => "Skitourenguru",
        "geotrek" => "les parcs",
        "schweizmobil" => "SuisseMobile",
        "osm" => "OpenStreetMap",
        "rimaye" => "Rimaye",
        other => other,
    }
}

/// One sentence of an itinerary's facts, as a search result shows under its title.
pub fn describe(doc: &Value) -> String {
    let mut facts: Vec<String> = Vec::new();
    if let Some(s) = words(doc, "activities").first().and_then(|a| sport_of(a)) {
        facts.push(s.label.into());
    }
    if let Some(g) = doc["grade"].as_str().filter(|g| !g.is_empty()) {
        facts.push(g.into());
    }
    if let Some(h) = doc["height_diff_up"].as_i64() {
        facts.push(format!("{} de dénivelé", metres(h)));
    }
    if let Some(e) = doc["elevation_max"].as_i64() {
        facts.push(format!("point haut {}", metres(e)));
    }
    let aspects = words(doc, "orientations");
    if !aspects.is_empty() {
        facts.push(format!("face {}", aspects.join("-")));
    }
    let areas = words(doc, "areas");
    if !areas.is_empty() {
        facts.push(areas.iter().take(2).copied().collect::<Vec<_>>().join(", "));
    }
    let head = if facts.is_empty() { String::new() } else { format!("{}. ", facts.join(" · ")) };
    format!(
        "{head}Le tracé en 3D, l’angle des pentes, les dernières sorties, la météo et le risque d’avalanche, sur Rimaye."
    )
}

/// A page's title: the route's name, then what people type beside it, its activity and its massif.
fn head_title(doc: &Value) -> String {
    let sport = words(doc, "activities").first().and_then(|a| sport_of(a)).map(|s| s.label);
    let what: Vec<&str> = sport.into_iter().chain(words(doc, "areas").first().copied()).collect();
    let what = if what.is_empty() { String::new() } else { format!(" · {}", what.join(", ")) };
    format!("{}{what} · Rimaye", title(doc))
}

/// `html` with what is between `from` and the next `to` put in place of `with`; unchanged if `from` is missing.
fn put_between(html: &str, from: &str, to: &str, with: &str) -> String {
    let Some(start) = html.find(from).map(|i| i + from.len()) else { return html.to_owned() };
    let Some(len) = html[start..].find(to) else { return html.to_owned() };
    format!("{}{with}{}", &html[..start], &html[start + len..])
}

/// The app's page at its own address, the one of its two search engines are to keep.
pub fn home(html: &str) -> String {
    html.replacen("</head>", &format!("  <link rel=\"canonical\" href=\"{SITE}/\">\n</head>"), 1)
}

/// The app's page with an itinerary's title, description and address in its head, `url` its own address. `listed`:
/// search engines may show it.
pub fn with_doc(html: &str, doc: &Value, url: &str, listed: bool) -> String {
    let title = xml(&head_title(doc));
    let description = xml(&describe(doc));
    let url = xml(url);
    let mut page = put_between(html, "<title>", "</title>", &title);
    page = put_between(&page, "<meta name=\"description\" content=\"", "\"", &description);
    page = put_between(&page, "<meta property=\"og:title\" content=\"", "\"", &title);
    page = put_between(&page, "<meta property=\"og:description\" content=\"", "\"", &description);
    let robots = if listed { "" } else { "  <meta name=\"robots\" content=\"noindex\">\n" };
    page.replacen(
        "</head>",
        &format!(
            "  <link rel=\"canonical\" href=\"{url}\">\n  <meta property=\"og:url\" content=\"{url}\">\n{robots}</head>"
        ),
        1,
    )
}

// ---- A route's page ----

/// What the store knows around a route: its outings (the latest, and all of them by month) and its neighbours.
#[derive(Default)]
pub struct Around {
    pub outings: Value,
    pub months: Vec<i64>,
    pub near: Value,
}

/// A route's address on the site, without the site.
pub fn route_path(source: &str, id: i64, title: &str) -> String {
    let slug = slug(title);
    if slug.is_empty() {
        format!("/itineraire/{source}-{id}")
    } else {
        format!("/itineraire/{source}-{id}/{slug}")
    }
}

fn path_of(doc: &Value) -> String {
    route_path(doc["source"].as_str().unwrap_or_default(), doc["id"].as_i64().unwrap_or_default(), title(doc))
}

/// The source and id an address names: `c2c-42`.
pub fn parse_reference(reference: &str) -> Option<(&str, i64)> {
    let (source, id) = reference.split_once('-')?;
    Some((source, id.parse().ok().filter(|id| *id > 0)?))
}

fn hub_path(sport: &Sport, area: &str) -> String {
    format!("/itineraires/{}/{}", sport.slug, if area.is_empty() { ELSEWHERE.into() } else { slug(area) })
}

/// The app's page open on a route: its head, and in the panel what the store knows of it.
pub fn route_page(html: &str, doc: &Value, around: &Around, listed: bool) -> String {
    let url = format!("{SITE}{}", path_of(doc));
    let trail = trail(doc);
    let page = with_doc(html, doc, &url, listed)
        // The app's own files are written relative to the site's root, where it usually is.
        .replacen("<meta charset=\"utf-8\">", "<meta charset=\"utf-8\">\n  <base href=\"/\">", 1)
        .replacen("</head>", &format!("  {}\n</head>", breadcrumbs(&trail, title(doc), &url)), 1)
        .replacen(BODY, "<body data-view=\"detail\" data-season=\"summer\">", 1)
        .replacen(EXPLORE, "<section class=\"view\" data-view=\"explore\" hidden>", 1)
        .replacen(DETAIL, "<section class=\"view\" data-view=\"detail\">", 1);
    page.replacen(ARTICLE, &format!("{}{}", article(doc, around), beside(doc, around, &trail)), 1)
}

// What of web/index.html a route's page changes: a test reads that they are still there.
const BODY: &str = "<body data-view=\"explore\" data-season=\"summer\" class=\"sheet-collapsed\">";
const EXPLORE: &str = "<section class=\"view\" data-view=\"explore\">";
const DETAIL: &str = "<section class=\"view\" data-view=\"detail\" hidden>";
const ARTICLE: &str = "<article id=\"detail\" class=\"detail\"></article>";

/// The lists a route is in, from the widest: (name, path).
fn trail(doc: &Value) -> Vec<(String, String)> {
    let mut trail = vec![("Itinéraires".to_owned(), "/itineraires".to_owned())];
    if let Some(s) = words(doc, "activities").iter().find_map(|a| sport_of(a)) {
        trail.push((s.label.into(), format!("/itineraires/{}", s.slug)));
        let area = words(doc, "areas").first().copied().unwrap_or_default();
        trail.push((if area.is_empty() { "Ailleurs".into() } else { area.into() }, hub_path(s, area)));
    }
    trail
}

/// The way to a page as search results show it, in schema.org's words.
fn breadcrumbs(trail: &[(String, String)], here: &str, url: &str) -> String {
    let mut items: Vec<Value> = trail
        .iter()
        .enumerate()
        .map(|(i, (name, path))| {
            json!({ "@type": "ListItem", "position": i + 1, "name": name, "item": format!("{SITE}{path}") })
        })
        .collect();
    items.push(json!({ "@type": "ListItem", "position": trail.len() + 1, "name": here, "item": url }));
    let list =
        json!({ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": items });
    // `<` could close the script from inside a title.
    let list = list.to_string().replace('<', "\\u003c");
    format!("<script type=\"application/ld+json\">{list}</script>")
}

fn article(doc: &Value, around: &Around) -> String {
    let sport = words(doc, "activities").first().and_then(|a| sport_of(a));
    let areas = words(doc, "areas");
    let source = doc["source"].as_str().unwrap_or_default();
    let mut out = format!(
        "<article id=\"detail\" class=\"detail served\" data-served=\"{}\"><header class=\"detail-head\">\
         <p class=\"eyebrow\">{}</p><h1>{}</h1><p class=\"sub\">{}</p></header>",
        xml(&reference(doc)),
        sport.map_or("Itinéraire", |s| s.label),
        xml(title(doc)),
        xml(&areas.join(" · "))
    );
    let line = geo::parts(&doc["line"]).unwrap_or_default();
    let length: f64 = line.iter().map(|part| hikefly::length(part)).sum();
    let facts = [
        ("Difficulté", doc["grade"].as_str().filter(|g| !g.is_empty()).map(str::to_owned)),
        ("Dénivelé", doc["height_diff_up"].as_i64().map(metres)),
        ("Point haut", doc["elevation_max"].as_i64().map(metres)),
        ("Distance", (length > 0.0).then(|| km(length))),
        ("Orientation", Some(words(doc, "orientations").join(" ")).filter(|o| !o.is_empty())),
        ("Exposition", doc["ratings"]["ski_exposition"].as_str().map(str::to_owned)),
    ];
    out += "<dl class=\"stat-grid\">";
    for (name, value) in facts {
        if let Some(value) = value {
            let _ = write!(out, "<div><dt>{name}</dt><dd>{}</dd></div>", xml(&value));
        }
    }
    out += "</dl>";
    if let Some(text) = doc["summary"].as_str().map(plain).filter(|t| !t.is_empty()) {
        let _ = write!(out, "<div class=\"text lead\"><p>{}</p></div>", xml(&text));
    }
    if let Some(when) = usual_months(&around.months) {
        let told: i64 = around.months.iter().sum();
        let _ = write!(
            out,
            "<section><h2>Quand y aller</h2><p>Le plus souvent {when}, d’après {} sorties sur {}.</p></section>",
            count(told),
            site_name(source)
        );
    }
    let mut outings = String::new();
    for o in around.outings.as_array().into_iter().flatten() {
        let when =
            o["date"].as_str().and_then(day).map(|d| format!(" <small>{d}</small>")).unwrap_or_default();
        let _ = write!(outings, "<li>{}{when}</li>", xml(title(o)));
    }
    if !outings.is_empty() {
        let _ = write!(out, "<section><h2>Dernières sorties</h2><ul>{outings}</ul></section>");
    }
    let by = doc["author"].as_str().map(|a| format!("{a} · ")).unwrap_or_default();
    let _ = write!(
        out,
        "<p class=\"credit\">{}<a href=\"{}\" rel=\"noopener\">{}</a> · {}. Vérifie toujours les conditions et le \
         bulletin d’avalanche avant de partir.</p></article>",
        xml(&by),
        xml(doc["url"].as_str().unwrap_or_default()),
        xml(site_name(source)),
        xml(&doc["license"].as_str().unwrap_or_default().replace('-', " "))
    );
    out
}

/// Under a route's page, the ways on: its neighbours, and the lists it is in. The app leaves it there while that
/// route is open.
fn beside(doc: &Value, around: &Around, trail: &[(String, String)]) -> String {
    let mut out =
        format!("<nav class=\"served-more\" data-served=\"{}\" aria-label=\"À côté\">", xml(&reference(doc)));
    let here = (doc["lon"].as_f64().unwrap_or_default(), doc["lat"].as_f64().unwrap_or_default());
    let near: String = around.near.as_array().into_iter().flatten().map(|d| card(d, Some(here))).collect();
    if !near.is_empty() {
        let _ = write!(out, "<h2>Itinéraires à côté</h2><div class=\"list\">{near}</div>");
    }
    out += "<p>";
    for (i, (name, path)) in trail.iter().enumerate() {
        let sep = if i > 0 { " › " } else { "" };
        let _ = write!(out, "{sep}<a href=\"{}\">{}</a>", xml(path), xml(name));
    }
    out + "</p></nav>"
}

/// A route in a list, as the app's cards look: its name, its facts, and from `from`, how far.
fn card(doc: &Value, from: Option<Point>) -> String {
    let here = (doc["lon"].as_f64().unwrap_or_default(), doc["lat"].as_f64().unwrap_or_default());
    let facts = [
        doc["grade"].as_str().filter(|g| !g.is_empty()).map(str::to_owned),
        doc["height_diff_up"].as_i64().map(|h| format!("↑ {}", metres(h))),
        doc["elevation_max"].as_i64().map(metres),
        Some(words(doc, "orientations").join(" ")).filter(|o| !o.is_empty()),
        from.map(|from| format!("à {}", km(hikefly::length(&[from, here])))),
    ];
    let facts: Vec<String> = facts.into_iter().flatten().collect();
    format!(
        "<a class=\"card\" href=\"{}\" data-doc=\"{}\"><span class=\"card-body\"><b>{}</b><small>{}</small></span></a>",
        xml(&path_of(doc)),
        xml(&reference(doc)),
        xml(title(doc)),
        xml(&facts.join(" · "))
    )
}

/// The months a route is usually done, as the app words them (season.ts `usualMonths`): from the busiest month, the
/// run grows towards its busier side until it holds two thirds of the outings. None under five, too few to say.
fn usual_months(counts: &[i64]) -> Option<String> {
    let all: i64 = counts.iter().sum();
    if counts.len() != 12 || all < 5 {
        return None;
    }
    let at = |m: i32| usize::try_from(m.rem_euclid(12)).map_or(0, |m| counts[m]);
    let busiest = (0..12).rev().max_by_key(|&m| at(m))?;
    let (mut first, mut last, mut held) = (busiest, busiest, at(busiest));
    while held * 3 < all * 2 && last - first < 11 {
        if at(first - 1) > at(last + 1) {
            first -= 1;
            held += at(first);
        } else {
            last += 1;
            held += at(last);
        }
    }
    let name = |m: i32| usize::try_from(m.rem_euclid(12)).map_or("", |m| MONTHS[m]);
    let of = if name(first).starts_with(['a', 'o']) { "d’" } else { "de " };
    Some(match last - first {
        11 => "toute l’année".into(),
        0 => format!("en {}", name(first)),
        _ => format!("{of}{} à {}", name(first), name(last)),
    })
}

/// A summary without its markup: Camptocamp's links (`[[routes/42|name]]`) keep their name, emphasis its words.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, link)) = rest.split_once("[[") {
        out += before;
        let Some((link, after)) = link.split_once("]]") else {
            rest = link;
            break;
        };
        out += link.rsplit('|').next().unwrap_or_default();
        rest = after;
    }
    out += rest;
    let words = out.replace("**", "").replace("!!!", "").replace(['*', '_', '#', '>'], " ");
    words.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---- The lists ----

/// How many routes each activity has in each area, as the store counts them (`store::hubs`).
pub type Hubs = [(String, String, i64)];

/// The areas of an activity, the ones with the most routes first: how the sources write each (« Écrins » and
/// « Ecrins » are one), its name being the most used, and how many routes. '' is the routes that name none.
pub fn areas_of(hubs: &Hubs, sport: &Sport) -> Vec<(String, Vec<String>, i64)> {
    // By how addresses write them: the names, each with its count.
    let mut by_slug: HashMap<String, HashMap<&str, i64>> = HashMap::new();
    for (_, area, n) in hubs.iter().filter(|(act, ..)| sport.ids.contains(&act.as_str())) {
        *by_slug.entry(slug(area)).or_default().entry(area).or_default() += n;
    }
    let mut areas: Vec<_> = by_slug
        .into_values()
        .filter_map(|names| {
            let (name, _) = names.iter().max_by_key(|(name, n)| (**n, **name))?;
            let mut all: Vec<String> = names.keys().map(|n| (*n).to_owned()).collect();
            all.sort();
            Some(((*name).to_owned(), all, names.values().sum::<i64>()))
        })
        .collect();
    areas.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    areas
}

/// A plain page of the site: `body` between its header and its footer.
fn plain_page(title: &str, description: &str, path: Option<&str>, head: &str, body: &str) -> String {
    let canonical =
        path.map(|p| format!("<link rel=\"canonical\" href=\"{SITE}{}\">", xml(p))).unwrap_or_default();
    let (title, description) = (xml(title), xml(description));
    format!(
        "<!doctype html>\n<html lang=\"fr\">\n<head>\n  <meta charset=\"utf-8\">\n  \
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n  \
         <title>{title}</title>\n  <meta name=\"description\" content=\"{description}\">\n  \
         <meta name=\"theme-color\" content=\"#0c0e13\">\n  {canonical}\n  \
         <meta property=\"og:site_name\" content=\"Rimaye\">\n  <meta property=\"og:title\" content=\"{title}\">\n  \
         <meta property=\"og:description\" content=\"{description}\">\n  \
         <meta property=\"og:image\" content=\"{SITE}/og.png?v=letter\">\n  \
         <link rel=\"icon\" href=\"/favicon.ico?v=letter\" sizes=\"32x32\">\n  \
         <link rel=\"icon\" href=\"/favicon.svg?v=letter\" type=\"image/svg+xml\">\n  \
         <link rel=\"stylesheet\" href=\"/pages.css\">\n  {head}\n</head>\n<body>\n\
         <header><a class=\"brand\" href=\"/\"><img src=\"/favicon.svg?v=letter\" alt=\"\" width=\"28\" height=\"28\">Rimaye</a>\
         <a class=\"open\" href=\"/\">Ouvrir la carte 3D</a></header>\n<main>\n{body}\n</main>\n\
         <footer><a href=\"/\">La carte</a> <a href=\"/itineraires\">Tous les itinéraires</a> \
         <a href=\"/about/fr/\">À propos</a> <a href=\"/about/fr/#data\">Données et crédits</a> \
         <a href=\"/about/fr/#legal\">Mentions légales et vie privée</a></footer>\n</body>\n</html>\n"
    )
}

/// The way back up, above a list.
fn up(trail: &[(&str, String)]) -> String {
    let links: Vec<String> =
        trail.iter().map(|(name, path)| format!("<a href=\"{}\">{}</a>", xml(path), xml(name))).collect();
    format!("<nav class=\"crumbs\" aria-label=\"Fil d’Ariane\">{}</nav>", links.join(" › "))
}

/// Links to an activity's lists, with how many routes each holds.
fn area_links(sport: &Sport, areas: &[(String, Vec<String>, i64)]) -> String {
    let mut out = String::from("<ul class=\"areas\">");
    for (name, _, n) in areas {
        let label = if name.is_empty() { "Ailleurs" } else { name };
        let path = hub_path(sport, name);
        let _ = write!(
            out,
            "<li><a href=\"{}\">{}</a> <small>{}</small></li>",
            xml(&path),
            xml(label),
            count(*n)
        );
    }
    out + "</ul>"
}

/// `/itineraires`: every activity, with its first areas.
pub fn all_lists(hubs: &Hubs) -> String {
    let mut body = String::from(
        "<h1>Tous les itinéraires</h1><p>Ski de rando, randonnée, alpinisme, escalade&nbsp;: choisis une activité, \
         puis un massif. Chaque itinéraire s’ouvre sur la carte 3D, avec sa ligne, ses pentes et ses dernières \
         sorties.</p>",
    );
    for s in &SPORTS {
        let areas = areas_of(hubs, s);
        if areas.is_empty() {
            continue;
        }
        let first = &areas[..areas.len().min(12)];
        let _ = write!(
            body,
            "<section><h2><a href=\"/itineraires/{0}\">{1}</a></h2>{2}<p><a href=\"/itineraires/{0}\">Tous les \
             itinéraires {3}</a></p></section>",
            s.slug,
            s.label,
            area_links(s, first),
            s.of
        );
    }
    plain_page(
        "Itinéraires de montagne par activité et par massif · Rimaye",
        "Ski de rando, randonnée, alpinisme, escalade, cascade de glace, via ferrata, raquettes et VTT : tous les \
         itinéraires de Rimaye, massif par massif, sur une carte 3D gratuite.",
        Some("/itineraires"),
        "",
        &body,
    )
}

/// `/itineraires/ski-de-rando`: every area with routes for an activity.
pub fn sport_lists(sport: &Sport, areas: &[(String, Vec<String>, i64)]) -> String {
    let path = format!("/itineraires/{}", sport.slug);
    let body = format!(
        "{}<h1>{}&nbsp;: les itinéraires par massif</h1>{}",
        up(&[("Itinéraires", "/itineraires".into())]),
        sport.label,
        area_links(sport, areas)
    );
    plain_page(
        &format!("{} : tous les itinéraires par massif · Rimaye", sport.label),
        &format!(
            "Les itinéraires {} massif par massif : dénivelé, cotation, orientation, ligne en 3D et dernières \
             sorties. Gratuit.",
            sport.of
        ),
        Some(&path),
        "",
        &body,
    )
}

/// One page (from 1) of an activity's routes in an area ('' for those that name none): `cards` of `total`.
/// `others`: that activity's other areas.
pub fn route_list(
    sport: &Sport,
    area: &str,
    (page, total, cards): (i64, i64, &Value),
    others: &[(String, Vec<String>, i64)],
) -> String {
    let first = hub_path(sport, area);
    let at = |p: i64| if p > 1 { format!("{first}?page={p}") } else { first.clone() };
    let place = if area.is_empty() { "Ailleurs" } else { area };
    let last = pages(total);
    let nth = if page > 1 { format!(", page {page}") } else { String::new() };
    let routes: String = cards.as_array().into_iter().flatten().map(|d| card(d, None)).collect();
    let mut links = String::new();
    for p in 1..=last {
        let _ = if p == page {
            write!(links, "<b aria-current=\"page\">{p}</b> ")
        } else {
            write!(links, "<a href=\"{}\">{p}</a> ", xml(&at(p)))
        };
    }
    let pager = if last > 1 {
        format!("<nav class=\"pager\" aria-label=\"Pages\">{links}</nav>")
    } else {
        String::new()
    };
    let more: Vec<_> = others.iter().filter(|(name, ..)| name != area).take(24).cloned().collect();
    let body = format!(
        "{}<h1>{} · {}</h1><p>{} itinéraire{} {}. Touche un itinéraire pour l’ouvrir sur la carte 3D, avec sa ligne, \
         ses pentes et ses dernières sorties.</p><div class=\"list\">{routes}</div>{pager}<section><h2>{} dans d’autres \
         massifs</h2>{}</section>",
        up(&[("Itinéraires", "/itineraires".into()), (sport.label, format!("/itineraires/{}", sport.slug))]),
        sport.label,
        xml(place),
        count(total),
        if total > 1 { "s" } else { "" },
        sport.of,
        sport.label,
        area_links(sport, &more)
    );
    let trail = [
        ("Itinéraires".into(), "/itineraires".into()),
        (sport.label.into(), format!("/itineraires/{}", sport.slug)),
    ];
    let robots = if total < SHORT_LIST { "<meta name=\"robots\" content=\"noindex\">" } else { "" };
    plain_page(
        &format!("{} {place} : {} itinéraires{nth} · Rimaye", sport.label, count(total)),
        &format!(
            "{} itinéraires {} ({place}) : dénivelé, cotation, orientation, ligne en 3D, dernières sorties et \
             risque d’avalanche. Gratuit, sur Rimaye.",
            count(total),
            sport.of
        ),
        Some(&at(page)),
        &format!("{}{robots}", breadcrumbs(&trail, place, &format!("{SITE}{}", at(page)))),
        &body,
    )
}

/// How many pages a list of `total` routes takes.
pub const fn pages(total: i64) -> i64 {
    (total + PER_LIST - 1) / PER_LIST
}

/// What an address that leads nowhere shows.
pub fn missing() -> String {
    plain_page(
        "Page introuvable · Rimaye",
        "Cette adresse ne mène à aucune page.",
        None,
        "<meta name=\"robots\" content=\"noindex\">",
        "<h1>Cette page n’existe pas</h1><p>L’adresse est peut-être incomplète, ou l’itinéraire a été retiré par son \
         site d’origine.</p><p><a href=\"/\">Ouvre la carte</a> pour le chercher par son nom, ou parcours \
         <a href=\"/itineraires\">tous les itinéraires</a>.</p>",
    )
}

// ---- The sitemaps ----

/// The sitemaps' index: the pages and lists, then `count` routes, `PER_SITEMAP` to a sitemap.
pub fn sitemap_index(count: i64) -> String {
    let pages = (count + PER_SITEMAP - 1) / PER_SITEMAP;
    let mut maps = String::new();
    for p in 0..=pages.max(1) {
        let _ = write!(maps, "<sitemap><loc>{SITE}/sitemap.xml?page={p}</loc></sitemap>");
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<sitemapindex xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">{maps}</sitemapindex>\n"
    )
}

/// One sitemap: each path with the day its page last changed, when it is known.
pub fn sitemap(paths: &[(String, Option<NaiveDate>)]) -> String {
    let mut urls = String::new();
    for (path, changed) in paths {
        let changed = changed.map(|d| format!("<lastmod>{d}</lastmod>")).unwrap_or_default();
        let _ = write!(urls, "<url><loc>{SITE}{}</loc>{changed}</url>", xml(path));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">{urls}</urlset>\n"
    )
}

/// The site's pages and lists, but the short ones: what the first sitemap holds.
pub fn list_paths(hubs: &Hubs) -> Vec<(String, Option<NaiveDate>)> {
    let mut paths: Vec<String> = ["/", "/about/", "/about/fr/", "/itineraires"].map(str::to_owned).into();
    for s in &SPORTS {
        let areas = areas_of(hubs, s);
        if areas.is_empty() {
            continue;
        }
        paths.push(format!("/itineraires/{}", s.slug));
        paths.extend(areas.iter().filter(|(.., n)| *n >= SHORT_LIST).map(|(name, ..)| hub_path(s, name)));
    }
    paths.into_iter().map(|p| (p, None)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app() -> String {
        std::fs::read_to_string("../web/index.html").unwrap()
    }

    fn couturier() -> Value {
        json!({ "source": "c2c", "kind": "route", "id": 54983, "title": "Aiguille Verte : Couloir Couturier",
            "activities": ["skitouring", "snow_ice_mixed"], "grade": "5.4 · ED", "height_diff_up": 1470,
            "elevation_max": 4122, "orientations": ["NE"], "areas": ["Mont-Blanc", "Haute-Savoie", "France"],
            "lon": 6.97, "lat": 45.93, "author": "Zoé", "license": "CC-BY-SA-3.0",
            "url": "https://www.camptocamp.org/routes/54983",
            "summary": "Au-dessus du [[waypoints/37788/fr|bassin d'Argentière]], un **grand** couloir <.",
            "line": { "type": "LineString", "coordinates": [[6.97, 45.93], [6.98, 45.93]] } })
    }

    fn around() -> Around {
        Around {
            outings: json!([{ "title": "Verte & co", "date": "2026-05-01" }]),
            months: vec![0, 0, 1, 3, 6, 2, 0, 0, 0, 0, 0, 0],
            near: json!([{ "source": "skitour", "kind": "route", "id": 7, "title": "Les Droites", "lon": 6.99,
                "lat": 45.93, "activities": ["skitouring"], "height_diff_up": 1400 }]),
        }
    }

    #[test]
    fn an_address_is_written_without_accents_or_signs() {
        assert_eq!(slug("Pointe de l'Étendard : Couloir NE"), "pointe-de-l-etendard-couloir-ne");
        assert_eq!(slug("  Grande Sœur – (3 802 m) "), "grande-soeur-3-802-m");
        assert_eq!(route_path("c2c", 7, "Čertova stěna"), "/itineraire/c2c-7/certova-stena");
        assert_eq!(route_path("osm", 7, "Όλυμπος"), "/itineraire/osm-7");
    }

    #[test]
    fn an_address_names_its_source_and_id() {
        assert_eq!(parse_reference("c2c-45679"), Some(("c2c", 45679)));
        for bad in ["c2c", "c2c-", "c2c-x", "c2c-0", "c2c--4", ""] {
            assert_eq!(parse_reference(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_route_is_described_by_its_facts_and_not_its_text() {
        assert_eq!(
            describe(&couturier()),
            "Ski de rando · 5.4 · ED · 1\u{202f}470\u{a0}m de dénivelé · point haut 4\u{202f}122\u{a0}m · face NE · \
             Mont-Blanc, Haute-Savoie. Le tracé en 3D, l’angle des pentes, les dernières sorties, la météo et le risque \
             d’avalanche, sur Rimaye."
        );
        assert!(describe(&json!({ "title": "x" })).starts_with("Le tracé en 3D"));
    }

    #[test]
    fn a_routes_page_is_the_app_open_on_it_with_what_is_known_written_in() {
        let page = route_page(&app(), &couturier(), &around(), true);
        let url = "https://rimaye.quentinvedrenne.com/itineraire/c2c-54983/aiguille-verte-couloir-couturier";
        for part in [
            "<title>Aiguille Verte : Couloir Couturier · Ski de rando, Mont-Blanc · Rimaye</title>",
            &format!("<link rel=\"canonical\" href=\"{url}\">"),
            "<base href=\"/\">",
            "<body data-view=\"detail\" data-season=\"summer\">",
            EXPLORE.replace('>', " hidden>").as_str(),
            DETAIL.replace(" hidden", "").as_str(),
            "data-served=\"c2c/route/54983\"",
            "<h1>Aiguille Verte : Couloir Couturier</h1>",
            "<dt>Dénivelé</dt><dd>1\u{202f}470\u{a0}m</dd>",
            "<dt>Distance</dt><dd>0,8\u{a0}km</dd>",
            "<p>Au-dessus du bassin d'Argentière, un grand couloir &lt;.</p>",
            "Le plus souvent d’avril à mai, d’après 12 sorties sur Camptocamp.",
            "<li>Verte &amp; co <small>1er mai 2026</small></li>",
            "href=\"/itineraire/skitour-7/les-droites\" data-doc=\"skitour/route/7\"",
            "à 1,5\u{a0}km",
            "<a href=\"/itineraires/ski-de-rando/mont-blanc\">Mont-Blanc</a>",
            "Zoé · <a href=\"https://www.camptocamp.org/routes/54983\"",
            "\"@type\":\"BreadcrumbList\"",
        ] {
            assert!(page.contains(part), "the page has no {part}");
        }
        assert!(!page.contains("noindex"));
        assert!(route_page(&app(), &couturier(), &around(), false).contains("content=\"noindex\""));
    }

    #[test]
    fn a_title_cannot_break_out_of_the_page() {
        let mut doc = couturier();
        doc["title"] = "</title><script>x</script>\"".into();
        let page = route_page(
            "<head><title></title></head><article id=\"detail\" class=\"detail\"></article>",
            &doc,
            &Around::default(),
            true,
        );
        assert_eq!(page.matches("<script").count(), 1, "the breadcrumbs' own");
        assert!(page.contains("<h1>&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;&quot;</h1>"));
    }

    #[test]
    fn a_route_is_done_in_the_months_the_app_says() {
        let done = |counts: [i64; 12]| usual_months(&counts);
        assert_eq!(done([0, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0]), None, "four outings are too few");
        assert_eq!(done([0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]).as_deref(), Some("en mai"));
        assert_eq!(done([5, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]).as_deref(), Some("de décembre à janvier"));
        assert_eq!(done([0, 0, 0, 0, 0, 0, 0, 4, 4, 0, 0, 0]).as_deref(), Some("d’août à septembre"));
        assert_eq!(usual_months(&[]), None);
    }

    fn hubs() -> Vec<(String, String, i64)> {
        [
            ("skitouring", "Écrins", 3018),
            ("skitouring", "Ecrins", 762),
            ("skitouring", "Vanoise", 1102),
            ("skitouring", "", 40),
            ("mountain_climbing", "Vanoise", 3),
            ("snow_ice_mixed", "Vanoise", 1),
        ]
        .map(|(act, area, n)| (act.into(), area.into(), n))
        .into()
    }

    #[test]
    fn an_area_the_sources_write_two_ways_is_one_list() {
        let areas = areas_of(&hubs(), sport_named("ski-de-rando").unwrap());
        assert_eq!(areas[0], ("Écrins".into(), vec!["Ecrins".into(), "Écrins".into()], 3780));
        assert_eq!(areas[2], (String::new(), vec![String::new()], 40));
        assert_eq!(areas_of(&hubs(), sport_named("alpinisme").unwrap())[0].2, 4);
    }

    #[test]
    fn a_list_links_every_route_and_every_page_of_it() {
        let ski = sport_named("ski-de-rando").unwrap();
        let areas = areas_of(&hubs(), ski);
        let page = route_list(ski, "Écrins", (2, 250, &json!([couturier()])), &areas);
        assert!(page.contains("<title>Ski de rando Écrins : 250 itinéraires, page 2 · Rimaye</title>"));
        assert!(page.contains("rimaye.quentinvedrenne.com/itineraires/ski-de-rando/ecrins?page=2\">"));
        assert!(
            page.contains(
                "<a href=\"/itineraires/ski-de-rando/ecrins\">1</a> <b aria-current=\"page\">2</b>"
            )
        );
        assert!(page.contains("href=\"/itineraires/ski-de-rando/ecrins?page=3\""));
        assert!(page.contains("/itineraire/c2c-54983/aiguille-verte-couloir-couturier"));
        assert!(page.contains("/itineraires/ski-de-rando/ailleurs") && !page.contains("noindex"));
        assert!(route_list(ski, "", (1, 4, &json!([])), &areas).contains("noindex"), "a short list");
    }

    #[test]
    fn the_sitemaps_hold_the_lists_then_the_routes() {
        assert_eq!(sitemap_index(66_750).matches("<sitemap>").count(), 3);
        assert!(sitemap_index(0).contains("sitemap.xml?page=1"));
        let lists: Vec<String> = list_paths(&hubs()).into_iter().map(|(p, _)| p).collect();
        assert!(
            lists.contains(&"/itineraires/ski-de-rando/ecrins".into())
                && lists.contains(&"/about/fr/".into())
        );
        assert!(!lists.contains(&"/itineraires/alpinisme/vanoise".into()), "four routes are a short list");
        let day = NaiveDate::from_ymd_opt(2026, 5, 1);
        let map = sitemap(&[(route_path("c2c", 7, "Mont & Col"), day), ("/about/".into(), None)]);
        assert!(map.contains(
            "<url><loc>https://rimaye.quentinvedrenne.com/itineraire/c2c-7/mont-col</loc><lastmod>2026-05-01</lastmod></url>"
        ));
        assert!(map.contains("<url><loc>https://rimaye.quentinvedrenne.com/about/</loc></url>"));
    }

    #[test]
    fn numbers_are_written_the_french_way() {
        assert_eq!(metres(950), "950\u{a0}m");
        assert_eq!(metres(4122), "4\u{202f}122\u{a0}m");
        assert_eq!(metres(-12), "-12\u{a0}m");
        assert_eq!((km(7_800.0), km(24_300.0)), ("7,8\u{a0}km".into(), "24\u{a0}km".into()));
        assert_eq!(day("2026-12-07").as_deref(), Some("7 décembre 2026"));
        assert_eq!(day("2026-13-07"), None);
    }
}
