//! Answers kept in memory for a while by what was asked. Those who ask the same thing at the same moment wait for one
//! answer: a crowd arriving on one page costs what one visitor does.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::OnceCell;

/// When a question was first asked, and its answer once there is one.
type Kept<T> = (Instant, Arc<OnceCell<T>>);

pub struct Answers<T> {
    kept: Mutex<HashMap<String, Kept<T>>>,
    good_for: Duration,
    most: usize,
}

impl<T: Clone> Answers<T> {
    /// At most `most` answers, each good for `good_for`: past that many, the oldest goes.
    pub fn new(good_for: Duration, most: usize) -> Self {
        Self { kept: Mutex::default(), good_for, most }
    }

    /// The answer kept for `question`, or the one `ask` gives, which is then kept. A failure is not.
    pub async fn get<E, F>(&self, question: &str, ask: impl FnOnce() -> F) -> Result<T, E>
    where
        F: Future<Output = Result<T, E>>,
    {
        let answer = self.place(question);
        answer.get_or_try_init(ask).await.cloned()
    }

    /// Drops every answer: what they were made from has changed.
    pub fn forget(&self) {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }

    fn place(&self, question: &str) -> Arc<OnceCell<T>> {
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, answer)) = kept.get(question).filter(|(asked, _)| asked.elapsed() < self.good_for) {
            return answer.clone();
        }
        if kept.len() >= self.most {
            let oldest = kept.iter().min_by_key(|(_, (asked, _))| *asked).map(|(q, _)| q.clone());
            oldest.and_then(|q| kept.remove(&q));
        }
        let answer = Arc::default();
        kept.insert(question.to_owned(), (Instant::now(), Arc::clone(&answer)));
        answer
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    #[tokio::test]
    async fn those_who_ask_the_same_at_once_share_one_answer() {
        let (answers, asked) = (Answers::new(Duration::from_mins(1), 2), AtomicU32::new(0));
        let ask = || async {
            tokio::task::yield_now().await;
            Ok::<_, ()>(asked.fetch_add(1, Ordering::SeqCst))
        };
        let same = tokio::join!(answers.get("a", ask), answers.get("a", ask), answers.get("a", ask));
        assert_eq!(same, (Ok(0), Ok(0), Ok(0)));
        assert_eq!(answers.get("b", ask).await, Ok(1));
        assert_eq!(answers.get("c", ask).await, Ok(2), "the third question takes the place of the first");
        assert_eq!(answers.get("b", ask).await, Ok(1));
        assert_eq!(answers.get("a", ask).await, Ok(3));
    }

    #[tokio::test]
    async fn a_failure_or_an_old_answer_is_asked_again() {
        let answers = Answers::new(Duration::from_mins(1), 9);
        assert_eq!(answers.get("a", || async { Err("down") }).await, Err("down"));
        assert_eq!(answers.get("a", || async { Ok::<_, &str>(1) }).await, Ok(1));
        let answers = Answers::new(Duration::ZERO, 9);
        assert_eq!(answers.get("a", || async { Ok::<_, ()>(1) }).await, Ok(1));
        assert_eq!(answers.get("a", || async { Ok::<_, ()>(2) }).await, Ok(2));
    }
}
