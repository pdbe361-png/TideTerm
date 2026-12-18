//! Process-local interface language, persisted with the existing preferences.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

static ENGLISH: AtomicBool = AtomicBool::new(false);

fn parse(raw: Option<&str>) -> bool {
    raw.and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
        .and_then(|prefs| prefs["uiLanguage"].as_str().map(str::to_owned))
        .is_some_and(|language| language == "en-US")
}

pub fn initialize(raw: Option<&str>) {
    ENGLISH.store(parse(raw), Ordering::Release);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Acquire)
}

pub fn text<'a>(chinese: &'a str, english_text: &'a str) -> &'a str {
    if english() {
        english_text
    } else {
        chinese
    }
}

pub fn apply(app: &tauri::AppHandle, raw: &str) {
    let previous = ENGLISH.swap(parse(Some(raw)), Ordering::AcqRel);
    if previous != english() {
        if let Some(desktop) = app.try_state::<crate::desktop::DesktopIntegration>() {
            desktop.refresh_language(app);
        }
        refresh_title(app);
    }
}

pub fn refresh_title(app: &tauri::AppHandle) {
    #[cfg(debug_assertions)]
    if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        return;
    }
    let Some(scope) = app.try_state::<crate::scope::Scope>() else {
        return;
    };
    if !scope.options.isolated() {
        return;
    }
    let location = if scope.options.portable {
        text("便携", "Portable")
    } else {
        text("独立配置", "Profile")
    };
    let name = if scope.options.name.is_empty() {
        text("默认", "Default")
    } else {
        &scope.options.name
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&format!(
            "TideTerm {} · {location} · {name}",
            env!("CARGO_PKG_VERSION")
        ));
    }
}

#[tauri::command]
pub fn ui_language() -> &'static str {
    if english() {
        "en-US"
    } else {
        "zh-CN"
    }
}

#[cfg(test)]
mod tests {
    use super::parse;
    #[test]
    fn legacy_and_invalid_language_defaults_to_chinese() {
        assert!(!parse(None));
        assert!(!parse(Some("{}")));
        assert!(!parse(Some(r#"{"uiLanguage":"invalid"}"#)));
        assert!(parse(Some(r#"{"uiLanguage":"en-US"}"#)));
    }
}
