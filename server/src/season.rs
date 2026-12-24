//! When a place to sleep is kept, read from the words its page uses ("Mi-juin à mi-septembre", "Dal 15/6 al
//! 15/9", "End of March to the end of September"): the periods, as days of the year.

/// A day of the year as month × 100 + day, so that 615 is 15 June and the numbers sort as the calendar does.
pub type Day = u16;

/// A period, from its first day to its last, both in it. One across the new year is cut in two at it.
pub type Period = [Day; 2];

const DAYS_IN: [u16; 12] = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// Not "mar", "set" or "ago": in a sentence they are as often other words.
const MONTHS: &[(&str, u8)] = &[
    ("janvier", 1),
    ("janv", 1),
    ("january", 1),
    ("jan", 1),
    ("gennaio", 1),
    ("januar", 1),
    ("fevrier", 2),
    ("fevr", 2),
    ("fev", 2),
    ("february", 2),
    ("feb", 2),
    ("febbraio", 2),
    ("februar", 2),
    ("mars", 3),
    ("march", 3),
    ("marzo", 3),
    ("marz", 3),
    ("avril", 4),
    ("avr", 4),
    ("april", 4),
    ("apr", 4),
    ("aprile", 4),
    ("mai", 5),
    ("may", 5),
    ("maggio", 5),
    ("juin", 6),
    ("june", 6),
    ("jun", 6),
    ("giugno", 6),
    ("juni", 6),
    ("juillet", 7),
    ("juil", 7),
    ("july", 7),
    ("jul", 7),
    ("luglio", 7),
    ("juli", 7),
    ("aout", 8),
    ("august", 8),
    ("aug", 8),
    ("agosto", 8),
    ("septembre", 9),
    ("sept", 9),
    ("september", 9),
    ("sep", 9),
    ("settembre", 9),
    ("octobre", 10),
    ("oct", 10),
    ("october", 10),
    ("ottobre", 10),
    ("oktober", 10),
    ("novembre", 11),
    ("november", 11),
    ("nov", 11),
    ("decembre", 12),
    ("dec", 12),
    ("december", 12),
    ("dicembre", 12),
    ("dezember", 12),
];

/// Words that place a day in its month: early, mid, late.
#[derive(Clone, Copy)]
enum Part {
    Early,
    Mid,
    Late,
}

const PARTS: &[(&str, Part)] = &[
    ("debut", Part::Early),
    ("early", Part::Early),
    ("beginning", Part::Early),
    ("inizio", Part::Early),
    ("anfang", Part::Early),
    ("mi", Part::Mid),
    ("mid", Part::Mid),
    ("middle", Part::Mid),
    ("meta", Part::Mid),
    ("mitte", Part::Mid),
    ("fin", Part::Late),
    ("end", Part::Late),
    ("late", Part::Late),
    ("fine", Part::Late),
];

/// Words that say a period runs from one date to the next.
const TO: &[&str] =
    &["au", "a", "al", "alla", "allo", "bis", "to", "till", "until", "jusqu", "fino", "through", "-"];
/// What ends a period: a list goes on, or a sentence does.
const BREAK: &[&str] =
    &[",", ";", ".", "+", "(", ")", ":", "et", "and", "e", "ed", "und", "puis", "ou", "or"];
/// What follows a day's number: 1er, 1st, 20th, 2e.
const ORDINAL: &[&str] = &["er", "st", "nd", "rd", "th", "e"];
/// Words that say the whole year.
const ALL_YEAR: &[&str] = &[
    "toute l annee",
    "tout l annee",
    "toute annee",
    "tutto l anno",
    "all year",
    "year round",
    "ganzjahrig",
    "ganze jahr",
];
/// Words in running text after which the dates are those of the warden (Skitour's notes say much else), and the
/// seasons a list of periods is told by ("hiver : ..., été : du 15 juin au 30 octobre").
const KEPT: &[&str] = &[
    "gardiennage",
    "garde",
    "gardee",
    "ouvert",
    "ouverture",
    "periode",
    "saison",
    "ete",
    "hiver",
    "printemps",
];

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Word(String),
    Num(u16),
    Mark(char),
}

/// The text in lower case, without accents, markup or the "er" of "1er", as words, numbers and marks.
fn tokens(text: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut in_tag = false;
    let mut last_lower = false;
    let flush = |word: &mut String, out: &mut Vec<Token>| {
        if word.is_empty() {
            return;
        }
        let w = std::mem::take(word);
        let digits = w.chars().take_while(char::is_ascii_digit).count();
        if digits > 0 {
            if let Ok(n) = w[..digits].parse() {
                out.push(Token::Num(n));
            }
            let rest = &w[digits..];
            if !rest.is_empty() && !ORDINAL.contains(&rest) {
                out.push(Token::Word(rest.to_string()));
            }
        } else {
            out.push(Token::Word(w));
        }
    };
    for c in text.chars() {
        if in_tag {
            in_tag = c != '>';
            continue;
        }
        if c == '<' {
            in_tag = true;
            flush(&mut word, &mut out);
            continue;
        }
        let folded = fold(c);
        if folded.is_alphanumeric() {
            // "septembreW.E et ponts": Skitour's notes lose their line breaks between a word and the next.
            if last_lower && c.is_uppercase() {
                flush(&mut word, &mut out);
            }
            last_lower = c.is_lowercase();
            word.extend(folded.to_lowercase());
        } else {
            flush(&mut word, &mut out);
            last_lower = false;
            if matches!(folded, '-' | '–' | '—') {
                out.push(Token::Mark('-'));
            } else if !folded.is_whitespace() && folded != '\'' && folded != '’' {
                out.push(Token::Mark(folded));
            }
        }
    }
    flush(&mut word, &mut out);
    out
}

/// A letter without its accent.
pub fn fold(c: char) -> char {
    match c {
        'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' | 'ě' | 'ę' => 'e',
        'î' | 'ï' | 'í' | 'ì' => 'i',
        'ô' | 'ö' | 'ó' | 'ò' | 'õ' | 'ø' => 'o',
        'ù' | 'û' | 'ü' | 'ú' | 'ů' => 'u',
        'ç' | 'č' | 'ć' => 'c',
        'ñ' | 'ń' => 'n',
        'š' | 'ś' => 's',
        'ž' | 'ź' | 'ż' => 'z',
        'ý' => 'y',
        'ł' => 'l',
        'ř' => 'r',
        'À' | 'Â' | 'Ä' => 'A',
        'É' | 'È' | 'Ê' => 'E',
        'Ô' | 'Ö' => 'O',
        'Ü' | 'Û' => 'U',
        _ => c,
    }
}

/// A date the text names: its month, and the day when it says one (a bare "juin" is the whole month).
#[derive(Clone, Copy)]
struct Point {
    month: u8,
    /// Whether, alone, it is the whole month: "may" alone is as often a verb, "sept" the number seven.
    alone: bool,
    day: Option<Day>,
    part: Option<Part>,
    /// Tokens it takes, from..to.
    from: usize,
    to: usize,
}

fn month(t: Option<&Token>) -> Option<u8> {
    let Some(Token::Word(w)) = t else { return None };
    MONTHS.iter().find(|(name, _)| name == w).map(|&(_, m)| m)
}

fn word(t: Option<&Token>) -> Option<&str> {
    if let Some(Token::Word(w)) = t { Some(w) } else { None }
}

/// The date that starts at token `i`, if one does.
fn point(ts: &[Token], i: usize) -> Option<Point> {
    let at = |k: usize| ts.get(k);
    let end = |m: u8, day: Option<Day>, part: Option<Part>, mut to: usize| {
        // "juil." and "sept.": an abbreviation's full stop ends nothing.
        if at(to) == Some(&Token::Mark('.')) {
            to += 1;
        }
        Some(Point { month: m, alone: !matches!(word(at(i)), Some("may" | "sept")), day, part, from: i, to })
    };
    match at(i)? {
        Token::Num(d) if (1..=31).contains(d) => {
            // 15/6, 25/12/2024, 15.06.
            if let (Some(Token::Mark('/' | '.')), Some(&Token::Num(m))) = (at(i + 1), at(i + 2))
                && (1..=12).contains(&m)
            {
                let mut to = i + 3;
                if let (Some(Token::Mark('/' | '.')), Some(Token::Num(_))) = (at(to), at(to + 1)) {
                    to += 2;
                }
                return end(u8::try_from(m).ok()?, Some(*d), None, to);
            }
            // 25 juin, 1. Juni, and 1<sup>er</sup> mai, whose "er" the markup kept apart
            let mut k = i + 1;
            if at(k) == Some(&Token::Mark('.')) || word(at(k)).is_some_and(|w| ORDINAL.contains(&w)) {
                k += 1;
            }
            month(at(k)).and_then(|m| end(m, Some(*d), None, k + 1))
        }
        Token::Word(w) => {
            if let Some(m) = month(at(i)) {
                return end(m, None, None, i + 1);
            }
            let &(_, part) = PARTS.iter().find(|(name, _)| name == w)?;
            // mi-juin, end of March, metà giugno, à la mi-septembre
            let mut k = i + 1;
            while at(k) == Some(&Token::Mark('-'))
                || word(at(k)).is_some_and(|w| ["of", "de", "di", "d"].contains(&w))
            {
                k += 1;
            }
            month(at(k)).and_then(|m| end(m, None, Some(part), k + 1))
        }
        _ => None,
    }
}

/// The day a point stands for, as the start of a period or as its end.
fn day_of(p: Point, start: bool) -> Day {
    let last = DAYS_IN[usize::from(p.month - 1)];
    let day = match (p.day, p.part) {
        (Some(d), _) => d.min(last),
        (None, Some(Part::Mid)) => 15,
        (None, Some(Part::Early)) => {
            if start {
                1
            } else {
                10
            }
        }
        (None, Some(Part::Late)) => {
            if start {
                21
            } else {
                last
            }
        }
        (None, None) => {
            if start {
                1
            } else {
                last
            }
        }
    };
    Day::from(p.month) * 100 + day
}

/// Whether the tokens between two dates make them one period: a "to" word, and nothing that ends a list.
fn joins(between: &[Token]) -> bool {
    let text = |t: &Token| match t {
        Token::Word(w) => w.clone(),
        Token::Mark(c) => c.to_string(),
        Token::Num(_) => String::new(),
    };
    between.len() <= 5
        && between.iter().any(|t| TO.contains(&text(t).as_str()) || *t == Token::Mark('/'))
        && !between.iter().any(|t| BREAK.contains(&text(t).as_str()) || matches!(t, Token::Num(_)))
}

fn read(ts: &[Token]) -> Vec<Period> {
    let mut points = Vec::new();
    let mut i = 0;
    while i < ts.len() {
        if let Some(p) = point(ts, i) {
            i = p.to;
            points.push(p);
        } else {
            i += 1;
        }
    }
    let mut periods = Vec::new();
    let mut k = 0;
    while let Some(&a) = points.get(k) {
        if let Some(&b) = points.get(k + 1)
            && joins(&ts[a.to..b.from])
        {
            periods.push([day_of(a, true), day_of(b, false)]);
            k += 2;
            continue;
        }
        // "Surveillé en juillet et en août": a month alone is the whole of it. "Début avril" alone says too little.
        if a.alone && a.day.is_none() && a.part.is_none() {
            periods.push([day_of(a, true), day_of(a, false)]);
        }
        k += 1;
    }
    let text = ts.iter().filter_map(|t| word(Some(t))).collect::<Vec<_>>().join(" ");
    if ALL_YEAR.iter().any(|w| text.contains(w)) {
        periods.push([101, 1231]);
    }
    merged(periods)
}

/// The periods sorted, joined where they touch or overlap, and cut at the new year.
fn merged(periods: Vec<Period>) -> Vec<Period> {
    let ordinal = |d: Day| -> u16 { DAYS_IN[..usize::from(d / 100 - 1)].iter().sum::<u16>() + d % 100 };
    let mut cut: Vec<Period> = periods
        .into_iter()
        .flat_map(|[a, b]| if a <= b { vec![[a, b]] } else { vec![[a, 1231], [101, b]] })
        .collect();
    cut.sort_unstable();
    let mut out: Vec<Period> = Vec::new();
    for [a, b] in cut {
        match out.last_mut() {
            Some(last) if ordinal(a) <= ordinal(last[1]) + 1 => last[1] = last[1].max(b),
            _ => out.push([a, b]),
        }
    }
    out
}

/// The periods a field given to opening dates names (Camptocamp's `access_period`). Empty when it names none
/// it can read: "en été", "à vérifier".
pub fn periods(text: &str) -> Vec<Period> {
    read(&tokens(text))
}

/// The same from running text that says much else (Skitour's notes: prices, history): only the dates within a
/// few words after one that speaks of the warden or the opening.
pub fn kept_periods(text: &str) -> Vec<Period> {
    const WINDOW: usize = 24;
    let ts = tokens(text);
    let mut near = vec![false; ts.len()];
    for (i, t) in ts.iter().enumerate() {
        if word(Some(t)).is_some_and(|w| KEPT.contains(&w)) {
            for n in near.iter_mut().skip(i).take(WINDOW) {
                *n = true;
            }
        }
    }
    let kept: Vec<Token> =
        ts.into_iter().zip(near).map(|(t, near)| if near { t } else { Token::Mark('.') }).collect();
    read(&kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rstest::rstest;

    #[rstest]
    #[case("Mi-juin à mi-septembre", &[[615, 915]])]
    #[case("De la mi-juin à la mi-septembre", &[[615, 915]])]
    #[case("Du 18 mars au 1<sup>er</sup> mai et du 26 mai au 24 septembre ", &[[318, 501], [526, 924]])]
    #[case("Fin juin à mi-septembre", &[[621, 915]])]
    #[case("Mitte Juli bis Mitte September", &[[715, 915]])]
    #[case("End of March to the end of September", &[[321, 930]])]
    #[case("Juin à octobre", &[[601, 1031]])]
    #[case("Mars - mai      juil. - sept.", &[[301, 531], [701, 930]])]
    #[case("Dal 15/6 al 15/9 continuato altri periodi su prenotazioone", &[[615, 915]])]
    #[case("Da metà novembre a inizio maggio, e da metà giugno a metà settembre", &[[101, 510], [615, 915], [1115, 1231]])]
    #[case("Surveillé en juillet et en août", &[[701, 831]])]
    #[case("21 juin- 6 octobre en 2024", &[[621, 1006]])]
    #[case("Fin juin / 15 septembre", &[[621, 915]])]
    #[case("Dal 20 Giugno alla prima Domenica di ottobre", &[[620, 1031]])]
    #[case(
        "The season lasts from Spiterstulen at about 1 March to about 1 May and from about 20 May to about 15 October.",
        &[[301, 501], [520, 1015]]
    )]
    #[case("De mi-juin à mi-septembre.\nHiver : début février à début mai.\nRéveillon du Jour de l'an.", &[[201, 510], [615, 915]])]
    #[case("De juin à septembre + partiellement février-mars + sur réservation", &[[201, 331], [601, 930]])]
    #[case("Toute l'année (appelez l'agence)", &[[101, 1231]])]
    #[case("Tutto l'anno (mer, gio, sab, dom) e luglio-agosto (tutti i giorni)", &[[101, 1231]])]
    #[case("May - November", &[[501, 1130]])]
    fn reads_the_periods_a_hut_page_gives(#[case] text: &str, #[case] want: &[Period]) {
        assert_eq!(periods(text), want, "{text}");
    }

    #[rstest]
    #[case("Période estivale")]
    #[case("Gardienné en été.")]
    #[case("Ouverture hors gardiennage à vérifier.")]
    #[case("Début avril et fin septembre")]
    fn words_without_a_date_give_no_period(#[case] text: &str) {
        assert_eq!(periods(text), [] as [Period; 0], "{text}");
    }

    #[test]
    fn running_text_gives_only_the_dates_of_the_warden() {
        let notes = "Refuge CAF gardé.Gardiens : CAMILLE et LUDMILLADates de gardiennage : mi juin à mi  \
            septembreW.E et ponts : début avril et fin septembre et sur réservations. Construit en 1907, \
            rénové de mai à juillet 1998.";
        assert_eq!(kept_periods(notes), [[615, 915]]);
        let evettes = "DATES DE GARDIENNAGE 2026 :\n\n-Printemps :\n\n-Vendredi 27 Février au dimanche 3 Mai.\n\n\
            Pour la période estivale:\n\n-Vendredi 19 Juin au dimanche 6 Septembre.";
        assert_eq!(kept_periods(evettes), [[227, 503], [619, 906]]);
        assert_eq!(kept_periods("période gardée du 25/12 au 15/04"), [[101, 415], [1225, 1231]]);
        let drayeres = "Période de gardiennage : hiver : vacances de fin d'année, puis de début février à fin avril. \
            été : du 15 juin au 30 octobre. Gardé sept mois par an.";
        assert_eq!(kept_periods(drayeres), [[201, 430], [615, 1030]]);
    }
}
