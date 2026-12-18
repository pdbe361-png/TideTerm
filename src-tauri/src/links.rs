fn checked(value: &str) -> Option<String> {
    if value.len() > 4096
        || value.contains(['\\', '"', '<', '>'])
        || value.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let url = tauri::Url::parse(value).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host().is_none()
    {
        return None;
    }
    Some(url.to_string())
}
#[tauri::command]
pub fn open_http(value: String) -> Result<(), String> {
    let target = checked(&value).ok_or("url")?;
    #[cfg(windows)]
    {
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                operation: *const u16,
                file: *const u16,
                params: *const u16,
                dir: *const u16,
                show: i32,
            ) -> isize;
        }
        let path: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
        let null = std::ptr::null();
        // Only the normalized HTTP(S) URL is passed as the file. No command line.
        if unsafe { ShellExecuteW(0, null, path.as_ptr(), null, null, 1) } > 32 {
            return Ok(());
        }
    }
    Err("browser".into())
}
#[cfg(test)]
mod tests {
    #[test]
    fn t63_web_only() {
        for bad in [
            "file:///C:/test",
            "javascript:alert(1)",
            "https://user@example.test/",
            "http://host/a\nb",
            "mailto:a@example.test",
        ] {
            assert!(super::checked(bad).is_none())
        }
        assert_eq!(
            super::checked("https://example.test/demo").unwrap(),
            "https://example.test/demo"
        );
    }
}
