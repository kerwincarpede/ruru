use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, watch},
    time::Instant,
};

pub struct Places {
    slots: Arc<Semaphore>,
    most_strangers: usize,
    strangers: Mutex<VecDeque<(u64, Until)>>,
    next: AtomicU64,
}

type Until = Arc<watch::Sender<Option<Instant>>>;

pub struct Place {
    key: u64,
    until: Until,
    places: Arc<Places>,
}

impl Places {
    pub fn new(connections: usize, most_strangers: usize) -> Arc<Self> {
        Arc::new(Self {
            slots: Arc::new(Semaphore::new(connections)),
            most_strangers,
            strangers: Mutex::default(),
            next: AtomicU64::new(0),
        })
    }

    pub fn arrive(self: &Arc<Self>, time: Duration) -> Place {
        let place = Place {
            key: self.next.fetch_add(1, Ordering::Relaxed),
            until: Arc::new(watch::channel(None).0),
            places: self.clone(),
        };
        place.stranger(time);
        place
    }

    fn strangers(&self) -> MutexGuard<'_, VecDeque<(u64, Until)>> {
        self.strangers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

impl Place {
    pub fn stranger(&self, time: Duration) {
        let mut strangers = self.places.strangers();
        strangers.retain(|(key, _)| *key != self.key);
        self.until.send_replace(Some(Instant::now() + time));
        strangers.push_back((self.key, self.until.clone()));
        if strangers.len() > self.places.most_strangers
            && let Some((_, oldest)) = strangers.pop_front()
        {
            oldest.send_replace(Some(Instant::now()));
        }
    }

    pub fn known(&self) {
        let mut strangers = self.places.strangers();
        strangers.retain(|(key, _)| *key != self.key);
        self.until.send_replace(None);
    }

    pub async fn slot(&self, patience: Duration) -> Option<OwnedSemaphorePermit> {
        let slot = self.places.slots.clone().acquire_owned();
        tokio::time::timeout(patience, slot).await.ok()?.ok()
    }

    pub async fn over(&self) {
        let mut until = self.until.subscribe();
        loop {
            let end = *until.borrow_and_update();
            let changed = until.changed();
            match end {
                None => {
                    let _ = changed.await;
                }
                Some(end) => tokio::select! {
                    () = tokio::time::sleep_until(end) => return,
                    _ = changed => {}
                },
            }
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut strangers = self.places.strangers();
        strangers.retain(|(key, _)| *key != self.key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(60);
    const SOON: Duration = Duration::from_millis(20);

    async fn is_over(place: &Place) -> bool {
        tokio::time::timeout(SOON, place.over()).await.is_ok()
    }

    #[tokio::test]
    async fn the_stranger_who_was_quiet_longest_makes_way() {
        let places = Places::new(4, 2);
        let [signed_in, asks, quiet] = [(); 3].map(|()| {
            let place = places.arrive(LONG);
            if place.key == 0 {
                place.known();
            }
            place
        });
        asks.stranger(LONG);
        let newest = places.arrive(LONG);
        assert!(is_over(&quiet).await);
        for place in [&signed_in, &asks, &newest] {
            assert!(!is_over(place).await, "{}", place.key);
        }
        drop(newest);
        let _next = places.arrive(LONG);
        assert!(!is_over(&asks).await, "one had left");
    }

    #[tokio::test]
    async fn a_stranger_s_time_ends_unless_it_signs_in() {
        let places = Places::new(4, 4);
        let (stays, goes) = (places.arrive(SOON / 2), places.arrive(SOON / 2));
        stays.known();
        assert!(is_over(&goes).await);
        assert!(!is_over(&stays).await);
    }

    #[tokio::test]
    async fn a_full_house_is_waited_for_but_not_for_ever() {
        let places = Places::new(1, 4);
        let (first, second) = (places.arrive(LONG), places.arrive(LONG));
        let slot = first.slot(SOON).await;
        assert!(slot.is_some());
        assert!(second.slot(SOON).await.is_none());
        let (found, ()) = tokio::join!(second.slot(LONG), async { drop(slot) });
        assert!(found.is_some());
    }
}
