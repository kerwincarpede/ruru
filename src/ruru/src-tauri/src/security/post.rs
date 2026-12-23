use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Delivery {
    Waiting,
    Sending,
    Sent,
    Dropped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Send {
    pub state: Delivery,
    pub attempts: u32,
    pub retry_at: u64,
}

impl Send {
    pub fn new() -> Self {
        Self {
            state: Delivery::Waiting,
            attempts: 0,
            retry_at: 0,
        }
    }

    pub fn is_settled(&self) -> bool {
        matches!(self.state, Delivery::Sent | Delivery::Dropped)
    }

    pub fn is_ready(&self, now: u64) -> bool {
        self.state == Delivery::Waiting && now >= self.retry_at
    }

    pub fn done(&mut self, delivered: bool, now: u64, longest: u64) {
        if delivered {
            self.state = Delivery::Sent;
        } else {
            self.attempts += 1;
            self.state = Delivery::Waiting;
            self.retry_at = now + 2u64.saturating_pow(self.attempts).min(longest);
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Post(BTreeMap<String, Send>);

impl Post {
    pub fn to(people: &[String]) -> Self {
        Self(people.iter().map(|id| (id.clone(), Send::new())).collect())
    }

    pub fn resume(&mut self) -> bool {
        self.change(|_, send| send.state == Delivery::Sending, Delivery::Sent)
    }

    pub fn keep(&mut self, people: &[String]) -> bool {
        self.change(
            |id, send| send.state == Delivery::Waiting && !people.contains(id),
            Delivery::Dropped,
        )
    }

    fn change(&mut self, which: impl Fn(&String, &Send) -> bool, to: Delivery) -> bool {
        let mut changed = false;
        for (id, send) in &mut self.0 {
            if which(id, send) {
                send.state = to;
                changed = true;
            }
        }
        changed
    }

    pub fn get(&self, person: &str) -> Option<&Send> {
        self.0.get(person)
    }

    pub fn waits_for(&self, person: &str) -> bool {
        self.get(person).is_some_and(|send| !send.is_settled())
    }

    pub fn begin(&mut self, person: &str) {
        if let Some(send) = self.0.get_mut(person) {
            send.state = Delivery::Sending;
        }
    }

    pub fn done(&mut self, person: &str, delivered: bool, now: u64, longest: u64) {
        if let Some(send) = self.0.get_mut(person) {
            send.done(delivered, now, longest);
        }
    }

    pub fn is_sending(&self) -> bool {
        self.0.values().any(|send| send.state == Delivery::Sending)
    }

    pub fn is_out(&self) -> bool {
        let mut sends = self.0.values();
        sends.any(|send| matches!(send.state, Delivery::Sending | Delivery::Sent))
    }

    pub fn reached_someone(&self) -> bool {
        self.0.values().any(|send| send.state == Delivery::Sent)
    }

    pub fn outcome(&self) -> Delivery {
        if !self.0.values().all(Send::is_settled) {
            Delivery::Waiting
        } else if self.reached_someone() {
            Delivery::Sent
        } else {
            Delivery::Dropped
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_person_has_their_own_retries_and_the_whole_waits_for_all() {
        let people = ["kim", "sam"].map(String::from);
        let mut post = Post::to(&people);
        post.begin("kim");
        post.begin("sam");
        assert!(post.is_out() && !post.reached_someone());
        post.done("kim", true, 10, 60);
        post.done("sam", false, 10, 60);
        assert!(!post.waits_for("kim") && post.waits_for("sam"));
        assert!(!post.get("sam").unwrap().is_ready(11));
        assert!(post.get("sam").unwrap().is_ready(12));
        assert_eq!(post.outcome(), Delivery::Waiting);
        assert!(!post.keep(&people));
        assert!(post.keep(&people[..1]), "sam was removed");
        assert_eq!(post.outcome(), Delivery::Sent);
        assert_eq!(Post::to(&[]).outcome(), Delivery::Dropped);
    }

    #[test]
    fn what_was_on_its_way_at_a_crash_is_not_sent_again() {
        let mut post = Post::to(&["kim", "sam"].map(String::from));
        post.begin("kim");
        assert!(post.resume());
        assert!(!post.waits_for("kim") && post.waits_for("sam"));
    }
}
