//! What search engines and link previews read of an itinerary's link (`/?doc=c2c/route/42`), as they run no script
//! or run it without the API (robots.txt keeps them out of it): the app's page with that itinerary's title, a
//! description made of its facts and its address in the head; and the sitemaps that list every route. Facts only:
//! a route's text belongs to its authors and stays on its page, under their licence.

use crate::api::xml;
use serde_json::Value;
use std::fmt::Write;

/// The address search engines are given, whichever one the page was asked on.
pub const SITE: &str = "https://rimaye.quentinvedrenne.com";
/// Routes in one sitemap: the format holds 50,000 at most.
pub const PER_SITEMAP: i64 = 40_000;

/// The activity as the app's Lines menu names it (app.ts).
fn activity(id: &str) -> Option<&'static str> {
    Some(match id {
        "skitouring" => "Ski de rando",
        "snowshoeing" => "Raquettes",
        "hiking" => "Randonnée",
        "mountain_biking" => "VTT",
        "snow_ice_mixed" | "mountain_climbing" => "Alpinisme",
        "rock_climbing" => "Escalade",
        "ice_climbing" => "Cascade de glace",
        "via_ferrata" => "Via ferrata",
        "paragliding" => "Parapente",
        _ => return None,
    })
}

/// Metres as French writes them: 4 122 m, with a narrow no-break space.
fn metres(m: i64) -> String {
    let digits = m.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push('\u{202f}');
        }
        out.push(c);
    }
    format!("{}{out}\u{a0}m", if m < 0 { "-" } else { "" })
}

/// One sentence of an itinerary's facts, as a search result shows under its title.
pub fn describe(doc: &Value) -> String {
    let words = |k: &str| -> Vec<&str> {
        doc[k].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
    };
    let mut facts: Vec<String> = Vec::new();
    if let Some(a) = words("activities").first().and_then(|a| activity(a)) {
        facts.push(a.into());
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
    let aspects = words("orientations");
    if !aspects.is_empty() {
        facts.push(format!("face {}", aspects.join("-")));
    }
    let areas = words("areas");
    if !areas.is_empty() {
        facts.push(areas.join(", "));
    }
    let head = if facts.is_empty() { String::new() } else { format!("{}. ", facts.join(" · ")) };
    format!(
        "{head}Le tracé en 3D, l’angle des pentes, les dernières sorties, la météo et le risque d’avalanche, sur Rimaye."
    )
}

/// `html` with what is between `from` and the next `to` put in place of `with`; unchanged if `from` is missing.
fn put_between(html: &str, from: &str, to: &str, with: &str) -> String {
    let Some(start) = html.find(from).map(|i| i + from.len()) else { return html.to_owned() };
    let Some(len) = html[start..].find(to) else { return html.to_owned() };
    format!("{}{with}{}", &html[..start], &html[start + len..])
}

/// The app's page with an itinerary's title, description and address in its head, `url` its own address.
pub fn with_doc(html: &str, doc: &Value, url: &str) -> String {
    let title = xml(&format!("{} · Rimaye", doc["title"].as_str().unwrap_or("Itinéraire")));
    let description = xml(&describe(doc));
    let url = xml(url);
    let mut page = put_between(html, "<title>", "</title>", &title);
    page = put_between(&page, "<meta name=\"description\" content=\"", "\"", &description);
    page = put_between(&page, "<meta property=\"og:title\" content=\"", "\"", &title);
    page = put_between(&page, "<meta property=\"og:description\" content=\"", "\"", &description);
    page.replacen(
        "</head>",
        &format!("  <link rel=\"canonical\" href=\"{url}\">\n  <meta property=\"og:url\" content=\"{url}\">\n</head>"),
        1,
    )
}

/// An itinerary's address on the site, as its links and the sitemaps give it.
pub fn doc_url(source: &str, kind: &str, id: i64) -> String {
    format!("{SITE}/?doc={source}/{kind}/{id}")
}

/// The sitemaps' index: `count` routes, `PER_SITEMAP` to a sitemap.
pub fn sitemap_index(count: i64) -> String {
    let pages = (count + PER_SITEMAP - 1) / PER_SITEMAP;
    let mut maps = String::new();
    for p in 1..=pages.max(1) {
        let _ = write!(maps, "<sitemap><loc>{SITE}/sitemap.xml?page={p}</loc></sitemap>");
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<sitemapindex xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">{maps}</sitemapindex>\n"
    )
}

/// One sitemap: the site's home, then these routes, as (source, id).
pub fn sitemap(routes: &[(String, i64)], home: bool) -> String {
    let home = if home {
        format!("<url><loc>{SITE}/</loc></url><url><loc>{SITE}/about/</loc></url>")
    } else {
        String::new()
    };
    let mut urls = String::new();
    for (source, id) in routes {
        let _ = write!(urls, "<url><loc>{}</loc></url>", xml(&doc_url(source, "route", *id)));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">{home}{urls}</urlset>\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PAGE: &str = "<head>\n  <title>Rimaye · toutes les montagnes</title>\n  <meta name=\"description\" content=\"Une carte 3D.\">\n  <meta property=\"og:title\" content=\"Rimaye\">\n  <meta property=\"og:description\" content=\"Tous les itinéraires.\">\n</head><body></body>";

    fn couturier() -> Value {
        json!({ "title": "Aiguille Verte : Couloir Couturier", "activities": ["skitouring", "snow_ice_mixed"],
            "grade": "5.4 · ED", "height_diff_up": 1470, "elevation_max": 4122, "orientations": ["NE"],
            "areas": ["Mont-Blanc", "Haute-Savoie"] })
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
    fn an_itinerary_link_carries_its_title_description_and_address_in_the_head() {
        let page = with_doc(PAGE, &couturier(), &doc_url("c2c", "route", 54983));
        assert!(page.contains("<title>Aiguille Verte : Couloir Couturier · Rimaye</title>"));
        assert!(page.contains("<meta name=\"description\" content=\"Ski de rando · 5.4 · ED"));
        assert!(page.contains(
            "<meta property=\"og:title\" content=\"Aiguille Verte : Couloir Couturier · Rimaye\">"
        ));
        assert!(page.contains(
            "<link rel=\"canonical\" href=\"https://rimaye.quentinvedrenne.com/?doc=c2c/route/54983\">"
        ));
        assert!(!page.contains("Une carte 3D.") && !page.contains("Tous les itinéraires."));
        assert!(page.ends_with("</head><body></body>"));
    }

    #[test]
    fn a_title_cannot_break_out_of_the_head() {
        let page =
            with_doc(PAGE, &json!({ "title": "</title><script>x</script>\"" }), "https://x/?doc=c2c/route/1");
        assert!(page.contains("<title>&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;&quot; · Rimaye</title>"));
        assert!(!page.contains("<script>"));
    }

    #[test]
    fn the_routes_are_split_into_sitemaps_the_index_lists() {
        assert_eq!(sitemap_index(66_750).matches("<sitemap>").count(), 2);
        assert!(sitemap_index(0).contains("sitemap.xml?page=1"));
        let map = sitemap(&[("c2c".into(), 54983), ("skitour".into(), 7)], true);
        assert!(map.contains("<loc>https://rimaye.quentinvedrenne.com/?doc=c2c/route/54983</loc>"));
        assert!(map.contains("<loc>https://rimaye.quentinvedrenne.com/?doc=skitour/route/7</loc>"));
        assert_eq!(map.matches("<url>").count(), 4);
        assert_eq!(sitemap(&[], false).matches("<url>").count(), 0);
    }

    #[test]
    fn heights_are_written_the_french_way() {
        assert_eq!(metres(950), "950\u{a0}m");
        assert_eq!(metres(4122), "4\u{202f}122\u{a0}m");
        assert_eq!(metres(-12), "-12\u{a0}m");
    }
}
