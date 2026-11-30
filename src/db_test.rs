use sqlx::migrate::Migrator;
use sqlx::Row;

use crate::db::{open, open_migrated, DaemonLock};
use crate::error::AppError;

#[tokio::test]
async fn database_is_configured_for_durability_and_foreign_keys() {
    let dir = tempfile::tempdir().expect("temp dir");
    let pool = open_migrated(dir.path().join("lightflow.db"))
        .await
        .expect("open database");

    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(&pool)
        .await
        .expect("journal mode");
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

    let synchronous: i64 = sqlx::query_scalar("PRAGMA synchronous")
        .fetch_one(&pool)
        .await
        .expect("synchronous");
    assert_eq!(synchronous, 2, "FULL synchronous");

    let foreign_keys: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&pool)
        .await
        .expect("foreign keys");
    assert_eq!(foreign_keys, 1);

    let busy_timeout: i64 = sqlx::query_scalar("PRAGMA busy_timeout")
        .fetch_one(&pool)
        .await
        .expect("busy timeout");
    assert_eq!(busy_timeout, 5_000);

    let tables = sqlx::query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .fetch_all(&pool)
        .await
        .expect("tables");
    let names: Vec<String> = tables
        .iter()
        .map(|row| row.try_get("name").expect("table name"))
        .collect();
    for expected in [
        "run_events",
        "run_nodes",
        "runs",
        "_sqlx_migrations",
        "workflow_versions",
        "workflows",
    ] {
        assert!(names.iter().any(|name| name == expected), "{names:?}");
    }

    let node_columns = sqlx::query("PRAGMA table_info(run_nodes)")
        .fetch_all(&pool)
        .await
        .expect("run_nodes columns");
    let node_column_names: Vec<String> = node_columns
        .iter()
        .map(|row| row.try_get("name").expect("column name"))
        .collect();
    assert!(
        node_column_names.iter().any(|name| name == "content"),
        "{node_column_names:?}"
    );

    pool.close().await;
}

#[tokio::test]
async fn migrations_can_run_twice_on_the_same_database() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("lightflow.db");
    let pool = open_migrated(&path).await.expect("first open");
    pool.close().await;
    let pool = open_migrated(&path).await.expect("second open");
    let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .expect("migration count");
    assert_eq!(applied, 2);
    pool.close().await;
}

#[tokio::test]
async fn old_database_gains_content_column_on_open() {
    let dir = tempfile::tempdir().expect("temp dir");
    let old_migrations = dir.path().join("migrations");
    std::fs::create_dir_all(&old_migrations).expect("create old migrations dir");
    std::fs::write(
        old_migrations.join("0001_init.sql"),
        include_str!("../migrations/0001_init.sql"),
    )
    .expect("write 0001 migration");

    let path = dir.path().join("lightflow.db");
    let pool = open(&path).await.expect("open old database");
    Migrator::new(old_migrations.clone())
        .await
        .expect("load old migrations")
        .run(&pool)
        .await
        .expect("apply 0001 only");
    let applied_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .expect("old migration count");
    assert_eq!(applied_before, 1);
    pool.close().await;

    // Opening with the current binary applies 0002 in place.
    let pool = open_migrated(&path).await.expect("upgrade database");
    let applied_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .expect("upgraded migration count");
    assert_eq!(applied_after, 2);
    let has_content: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('run_nodes') WHERE name = ?")
            .bind("content")
            .fetch_one(&pool)
            .await
            .expect("content column present");
    assert_eq!(has_content, 1);
    pool.close().await;
}

#[test]
fn daemon_lock_is_exclusive_and_released_on_drop() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("daemon.lock");

    let lock = DaemonLock::acquire(&path).expect("first lock");
    assert_eq!(lock.path(), path.as_path());
    match DaemonLock::acquire(&path) {
        Err(AppError::DaemonLocked { .. }) => {}
        Err(other) => panic!("expected DaemonLocked, got {other}"),
        Ok(_) => panic!("second lock unexpectedly succeeded"),
    }
    drop(lock);

    let lock = DaemonLock::acquire(&path).expect("lock after drop");
    drop(lock);
}
