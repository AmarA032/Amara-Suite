## Summary

- What does this PR change?

## Checklist

- [ ] Ran `cargo test --manifest-path v4/src-tauri/Cargo.toml` with zero failures
- [ ] Updated all 10 locale files (`locales/*.json`) with matching keys if UI text changed
- [ ] Kept offline-first behavior (no telemetry or silent background downloads)
- [ ] Checked Windows and Linux `#[cfg(...)]` compatibility where OS APIs are touched
