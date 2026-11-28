//! Daemon lifecycle test through the library: spawn the real binary with a
//! temporary data dir and `--port 0`, verify the runtime file and health, then
//! shut it down and verify cleanup.

use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use tempfile::TempDir;

use lightflow::client::{DaemonOptions, LightflowClient};
use lightflow::config::RuntimeFile;

/// Best-effort cleanup so a panicking test does not leave the daemon running.
struct DaemonGuard {
    pid: i32,
}

impl DaemonGuard {
    fn new(pid: u32) -> Self {
        Self {
            pid: i32::try_from(pid).unwrap_or(0),
        }
    }

    fn disarm(&mut self) {
        self.pid = 0;
    }
}

impl Drop for DaemonGuard {
    fn drop(&mut self) {
        if self.pid > 0 {
            // SAFETY: `kill` with SIGTERM is a best-effort cleanup of the
            // daemon this test started; the daemon handles SIGTERM gracefully.
            unsafe {
                libc::kill(self.pid, libc::SIGTERM);
            }
        }
    }
}

async fn wait_for<F, Fut>(timeout: Duration, mut check: F, label: &str)
where
    F: FnMut() -> Fut,
    Fut: Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if check().await {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {label}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
async fn daemon_lifecycle_through_lib() {
    let dir = TempDir::new().expect("temp dir");
    let data_dir = dir.path().to_path_buf();
    let runtime_path = data_dir.join("daemon.json");
    let log_path = data_dir.join("daemon.log");
    let binary = PathBuf::from(env!("CARGO_BIN_EXE_lightflow"));
    let options = DaemonOptions {
        data_dir: Some(data_dir.clone()),
        port: Some(0),
        binary: Some(binary),
        start_timeout: Some(Duration::from_secs(20)),
    };

    let client = LightflowClient::ensure_daemon(options.clone())
        .await
        .expect("ensure_daemon starts the daemon");

    let health = client.daemon_status().await.expect("health");
    assert_eq!(health.status, "ok");
    assert_ne!(health.pid, std::process::id());
    assert!(health.port > 0);
    assert_eq!(health.host, "127.0.0.1");
    assert_eq!(health.data_dir, data_dir.display().to_string());
    assert_eq!(health.version, env!("CARGO_PKG_VERSION"));

    #[cfg(unix)]
    {
        let pid = i32::try_from(health.pid).expect("pid fits i32");
        // `ensure_daemon` starts the child in its own process group.
        let pgid = unsafe { libc::getpgid(pid) };
        assert_eq!(pgid, pid, "daemon should lead its own process group");
    }

    let runtime = RuntimeFile::read(&runtime_path)
        .expect("read runtime file")
        .expect("runtime file exists while running");
    assert_eq!(runtime.pid, health.pid);
    assert_eq!(runtime.port, health.port);
    assert_eq!(runtime.data_dir, health.data_dir);

    let log = std::fs::read_to_string(&log_path).expect("daemon log exists");
    assert!(
        log.contains("lightflow daemon listening"),
        "log should show the daemon listening:\n{log}"
    );

    let mut guard = DaemonGuard::new(health.pid);

    // A second ensure_daemon for the same data dir reuses the running daemon.
    let reused = LightflowClient::ensure_daemon(options)
        .await
        .expect("ensure_daemon reuses the daemon");
    let reused_health = reused.daemon_status().await.expect("reused health");
    assert_eq!(reused_health.pid, health.pid);

    let defined = client
        .define_workflow(
            "name: lifecycle\nnodes:\n  - id: start\n    type: noop\n    title: Start\n",
        )
        .await
        .expect("define workflow over HTTP");
    assert_eq!(defined.version, 1);

    client.shutdown_daemon().await.expect("shutdown accepted");

    wait_for(
        Duration::from_secs(10),
        || async { client.daemon_status().await.is_err() },
        "daemon to stop serving health",
    )
    .await;

    wait_for(
        Duration::from_secs(10),
        || async {
            RuntimeFile::read(&runtime_path)
                .map(|runtime| runtime.is_none())
                .unwrap_or(false)
        },
        "runtime file removal",
    )
    .await;

    wait_for(
        Duration::from_secs(10),
        || async {
            std::fs::read_to_string(&log_path)
                .map(|log| log.contains("lightflow daemon stopped"))
                .unwrap_or(false)
        },
        "daemon shutdown log line",
    )
    .await;

    guard.disarm();
}

/// A binary that exits during startup must surface its log tail, and the
/// failed child must not be left running.
#[cfg(unix)]
#[tokio::test]
async fn ensure_daemon_reports_log_tail_on_early_exit() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().expect("temp dir");
    let binary = dir.path().join("failing-lightflow");
    std::fs::write(
        &binary,
        "#!/bin/sh\necho 'boom: cannot start' >&2\nexit 7\n",
    )
    .expect("write fake binary");
    let mut permissions = std::fs::metadata(&binary)
        .expect("fake binary metadata")
        .permissions();
    permissions.set_mode(0o755);
    std::fs::set_permissions(&binary, permissions).expect("make fake binary executable");

    let error = LightflowClient::ensure_daemon(DaemonOptions {
        data_dir: Some(dir.path().join("data")),
        port: Some(0),
        binary: Some(binary),
        start_timeout: Some(Duration::from_secs(5)),
    })
    .await
    .expect_err("failing binary must not produce a client");

    match error {
        lightflow::client::ClientError::DaemonStart { message, log_tail } => {
            assert!(message.contains("exited"), "unexpected message: {message}");
            assert!(
                log_tail.contains("boom: cannot start"),
                "log tail should contain the child's stderr:\n{log_tail}"
            );
        }
        other => panic!("expected daemon start error, got {other:?}"),
    }
}
