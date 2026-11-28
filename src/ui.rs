//! Embedded read-only web UI.
//!
//! The whole UI is the single static file [`INDEX_HTML`], compiled into the
//! binary and served at `GET /`. It talks to the JSON API with polling and
//! never performs a write request.

/// Contents of `ui/index.html`, embedded at compile time (SPEC section 11).
pub const INDEX_HTML: &str = include_str!("../ui/index.html");

#[cfg(test)]
mod tests {
    use super::INDEX_HTML;

    #[test]
    fn embedded_ui_is_the_offline_execution_canvas() {
        assert!(INDEX_HTML.contains("data-app=\"lightflow-canvas\""));
        assert!(INDEX_HTML.contains("execution-canvas-v2"));
        for route in ["#/workflows", "#/runs", "#/tasks"] {
            assert!(INDEX_HTML.contains(route), "missing route {route}");
        }
        assert!(INDEX_HTML.contains("/api/health"));
        assert!(INDEX_HTML.contains("/api/runs/"));

        let lowered = INDEX_HTML.to_ascii_lowercase();
        assert!(!lowered.contains("mermaid"));
        assert!(!lowered.contains("cdn.jsdelivr"));
        assert!(!INDEX_HTML.contains("https://"));
        assert!(!INDEX_HTML.contains("http://"));
        assert!(!INDEX_HTML.contains("<script src"));
        assert!(!INDEX_HTML.contains("<link rel=\"stylesheet\""));

        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            assert!(
                !INDEX_HTML.contains(&format!("method: \"{method}\"")),
                "read-only UI must not issue {method} requests"
            );
        }
    }
}
