//! A fair share of the server for each visitor. The site runs on one small machine with a few database connections,
//! and an itinerary's page asks Camptocamp live: nobody, a script least of all, may take all of either. A visitor's
//! requests past `AT_ONCE` wait for their turn; past a minute's allowance they are refused. The allowances are wide,
//! since a hut's wifi or a phone operator puts many people behind one address.

use crate::api::ApiError;
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

/// Requests of one visitor answered at once: under the pool's connections, so others always find one.
const AT_ONCE: usize = 5;
const MINUTE: Duration = Duration::from_mins(1);
/// Visitors remembered before those of the minutes past are forgotten.
const REMEMBERED: usize = 5_000;

/// What a request costs, and how many of its like a visitor may send in a minute.
#[derive(Clone, Copy)]
enum Cost {
    Read = 0,
    /// Asks Camptocamp while the visitor waits.
    Live = 1,
    /// Writes what the visitor sends: feedback, a line, a try at a code.
    Write = 2,
}
const A_MINUTE: [u32; 3] = [900, 180, 30];

fn cost(method: &Method, path: &str) -> Option<Cost> {
    let live = ["/api/doc/", "/api/place/", "/api/photos", "/api/covers"];
    match path {
        _ if method != Method::GET && path.starts_with("/api/") => Some(Cost::Write),
        _ if live.iter().any(|p| path.starts_with(p)) => Some(Cost::Live),
        _ if ["/api/", "/itineraire", "/sitemap"].iter().any(|p| path.starts_with(p)) => Some(Cost::Read),
        _ => None,
    }
}

struct Share {
    turns: Arc<Semaphore>,
    since: Instant,
    asked: [u32; 3],
}

#[derive(Clone, Default)]
pub struct Visitors(Arc<Mutex<HashMap<IpAddr, Share>>>);

impl Visitors {
    /// Counts a request at `now`; gives what its turn is taken from, or None past the minute's allowance.
    fn ask(&self, who: IpAddr, cost: Cost, now: Instant) -> Option<Arc<Semaphore>> {
        let mut all = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if all.len() >= REMEMBERED {
            all.retain(|_, s| now.duration_since(s.since) < MINUTE);
        }
        let share = all.entry(who).or_insert_with(|| Share {
            turns: Arc::new(Semaphore::new(AT_ONCE)),
            since: now,
            asked: [0; 3],
        });
        if now.duration_since(share.since) >= MINUTE {
            (share.since, share.asked) = (now, [0; 3]);
        }
        let asked = &mut share.asked[cost as usize];
        *asked += 1;
        (*asked <= A_MINUTE[cost as usize]).then(|| share.turns.clone())
    }
}

/// Who sends a request, as Cloudflare names them: a home's whole network for IPv6, where one machine has as many
/// addresses as it likes. None without Cloudflare in front: a local server counts nobody.
// shortcut: takes the header at its word; counts on the machine answering Cloudflare alone (deploy/README.md).
fn who(req: &Request) -> Option<IpAddr> {
    let ip: IpAddr = req.headers().get("cf-connecting-ip")?.to_str().ok()?.parse().ok()?;
    Some(match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => {
            let s = v6.segments();
            IpAddr::from([s[0], s[1], s[2], s[3], 0, 0, 0, 0])
        }
    })
}

pub async fn fair_share(State(visitors): State<Visitors>, req: Request, next: Next) -> Response {
    let (Some(who), Some(cost)) = (who(&req), cost(req.method(), req.uri().path())) else {
        return next.run(req).await;
    };
    let Some(turns) = visitors.ask(who, cost, Instant::now()) else {
        let wait = [("retry-after", "60")];
        let slow =
            ApiError(StatusCode::TOO_MANY_REQUESTS, "trop de demandes, réessaie dans une minute".into());
        return (wait, slow).into_response();
    };
    let _turn = turns.acquire_owned().await;
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_visitor_past_the_minutes_allowance_waits_for_the_next_and_holds_back_nobody_else() {
        let visitors = Visitors::default();
        let (a, b) = (IpAddr::from([192, 0, 2, 1]), IpAddr::from([192, 0, 2, 2]));
        let start = Instant::now();
        for _ in 0..A_MINUTE[Cost::Live as usize] {
            assert!(visitors.ask(a, Cost::Live, start).is_some());
        }
        assert!(visitors.ask(a, Cost::Live, start).is_none());
        assert!(visitors.ask(a, Cost::Read, start).is_some(), "the map still answers them");
        assert!(visitors.ask(b, Cost::Live, start).is_some());
        assert!(visitors.ask(a, Cost::Live, start + MINUTE).is_some());
    }

    #[test]
    fn a_request_is_told_by_what_it_costs() {
        let of = |m: Method, p: &str| cost(&m, p).map(|c| c as usize);
        assert_eq!(of(Method::GET, "/api/doc/c2c/route/1"), Some(Cost::Live as usize));
        assert_eq!(of(Method::GET, "/api/map"), Some(Cost::Read as usize));
        assert_eq!(of(Method::GET, "/itineraires/vtt"), Some(Cost::Read as usize));
        assert_eq!(of(Method::POST, "/api/feedback"), Some(Cost::Write as usize));
        assert_eq!(of(Method::GET, "/assets/app.js"), None);
        assert_eq!(of(Method::GET, "/"), None);
    }

    #[test]
    fn an_ipv6_visitor_is_their_whole_network() {
        let from =
            |ip: &str| who(&Request::builder().header("cf-connecting-ip", ip).body(().into()).unwrap());
        assert_eq!(from("2001:db8:1:2:aaaa::1"), from("2001:db8:1:2:bbbb::9"));
        assert_ne!(from("2001:db8:1:2::1"), from("2001:db8:1:3::1"));
        assert_eq!(from("192.0.2.7"), Some(IpAddr::from([192, 0, 2, 7])));
        assert_eq!(from("nobody"), None);
    }
}
