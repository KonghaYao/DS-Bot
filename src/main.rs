//! `lightflow` binary entry point: tracing setup, argument parsing, dispatch,
//! and exit-code/error-reporting policy.

use std::io::IsTerminal;
use std::process::ExitCode;

use clap::Parser;
use tracing_subscriber::EnvFilter;

use lightflow::cli::{self, Cli, Command};

fn init_tracing(default_level: &str) {
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(default_level));
    let stderr = std::io::stderr();
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(stderr.is_terminal())
        .with_writer(std::io::stderr)
        .init();
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    // Foreground `serve` is the only command whose diagnostics are useful by
    // default; keep other commands quiet on stderr so JSON error output stays
    // machine-readable. RUST_LOG still overrides both.
    let default_level = if matches!(&cli.command, Command::Serve) {
        "info"
    } else {
        "warn"
    };
    init_tracing(default_level);
    let mode = cli.output_mode();
    match cli::run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            cli::report_error(&error, mode);
            ExitCode::FAILURE
        }
    }
}
