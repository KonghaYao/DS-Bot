//! Periodic advance loop. Ticks every 250 ms and also wakes immediately when
//! engine writes notify it.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{interval_at, Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;
use tracing::{debug, error, info};

use crate::error::Result;

use super::Engine;

pub const TICK_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub struct Scheduler {
    engine: Engine,
    wake: Arc<Notify>,
    shutdown: CancellationToken,
}

impl Scheduler {
    pub fn new(engine: Engine) -> Self {
        let wake = engine.notifier();
        Self {
            engine,
            wake,
            shutdown: CancellationToken::new(),
        }
    }

    pub fn with_shutdown(engine: Engine, shutdown: CancellationToken) -> Self {
        let wake = engine.notifier();
        Self {
            engine,
            wake,
            shutdown,
        }
    }

    pub fn cancel_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    /// Run the scheduler. The first tick happens immediately so that restart
    /// recovery catches up on pending and overdue delay nodes.
    pub async fn run(self) -> Result<()> {
        info!("scheduler started");
        self.tick_once().await;

        let start = Instant::now() + TICK_INTERVAL;
        let mut interval = interval_at(start, TICK_INTERVAL);
        interval.set_missed_tick_behavior(MissedTickBehavior::Delay);

        loop {
            tokio::select! {
                biased;
                _ = self.shutdown.cancelled() => {
                    debug!("scheduler stopping");
                    break;
                }
                _ = interval.tick() => {}
                _ = self.wake.notified() => {}
            }
            self.tick_once().await;
        }

        info!("scheduler stopped");
        Ok(())
    }

    async fn tick_once(&self) {
        match self.engine.tick().await {
            Ok(advanced) if advanced > 0 => {
                debug!(advanced, "scheduler advanced runs");
            }
            Ok(_) => {}
            Err(error) => {
                error!(%error, "scheduler tick failed");
            }
        }
    }
}
