//! Foreground daemon lifecycle: data dir, single-instance lock, database,
//! HTTP bind, atomic runtime file, scheduler, signal handling, and cleanup.

use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tracing::{error, info};

use crate::config::{Config, RuntimeFile};
use crate::db::{self, DaemonLock};
use crate::engine::{Engine, Scheduler};
use crate::error::{AppError, Result};
use crate::http::{router, AppState};

/// Run the daemon in the foreground until `/api/shutdown` or a SIGINT/SIGTERM
/// request stops it.
///
/// Order matters: the data dir and lock come first so a second daemon fails
/// without touching the database, and the runtime file is written only after a
/// successful bind so clients never see an address that is not serving yet.
pub async fn serve(config: Config) -> Result<()> {
    config.create_data_dir()?;
    let _lock = DaemonLock::acquire(config.lock_path())?;
    let pool = db::open_migrated(config.db_path()).await?;

    let listener = match TcpListener::bind((config.host(), config.port())).await {
        Ok(listener) => listener,
        Err(error) => {
            pool.close().await;
            return Err(error.into());
        }
    };
    let address = match listener.local_addr() {
        Ok(address) => address,
        Err(error) => {
            pool.close().await;
            return Err(error.into());
        }
    };

    let runtime = RuntimeFile::new(&config, address.port());
    if let Err(error) = runtime.write_atomic(&config.runtime_path()) {
        pool.close().await;
        return Err(error);
    }

    let engine = Engine::new(pool.clone());
    let shutdown = CancellationToken::new();
    let scheduler = Scheduler::with_shutdown(engine.clone(), shutdown.clone());
    let state = AppState::new(
        engine,
        config.clone(),
        runtime,
        scheduler.clone(),
        shutdown.clone(),
    );
    let scheduler_task = tokio::spawn(async move {
        if let Err(error) = scheduler.run().await {
            error!(%error, "scheduler stopped with an error");
        }
    });

    info!(
        host = %address.ip(),
        port = address.port(),
        data_dir = %config.data_dir().display(),
        "lightflow daemon listening"
    );

    let app = router(state);
    let serve_result = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(shutdown.clone()))
        .await;

    shutdown.cancel();
    if let Err(error) = scheduler_task.await {
        error!(%error, "scheduler task failed");
    }
    pool.close().await;

    if let Err(error) = RuntimeFile::remove_if_pid(&config.runtime_path(), std::process::id()) {
        error!(
            path = %config.runtime_path().display(),
            %error,
            "failed to remove runtime file"
        );
    }

    info!("lightflow daemon stopped");
    serve_result.map_err(AppError::from)
}

/// Wait until the shutdown token is cancelled or the process receives
/// SIGINT/SIGTERM, then cancel the token so the HTTP server and scheduler stop.
async fn shutdown_signal(shutdown: CancellationToken) {
    let ctrl_c = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            error!(%error, "failed to listen for ctrl-c");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(error) => {
                error!(%error, "failed to install SIGTERM handler");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = shutdown.cancelled() => {}
        _ = ctrl_c => {}
        _ = terminate => {}
    }
    shutdown.cancel();
}
