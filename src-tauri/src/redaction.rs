use regex::Regex;
use std::sync::LazyLock;

const REDACTED: &str = "[redacted: sensitive content]";
static SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:\b[\w.-]*(?:pass(?:word|wd|phrase)|secret|token|api[_ .-]?key|access[_ .-]?key|client[_ .-]?secret|authorization|cookie|credential|otp|totp|verification[_ -]?code|private[_ -]?key)[\w.-]*["']?\s*[:=]\s*\S+|\b(?:bearer|basic)\s+[A-Za-z0-9+/=_-]{6,}|://[^/\s]+:[^/\s]+@|(?:^|\s)(?:--password|--token|--api-key|sshpass|docker\s+login|podman\s+login)\b|(?:^|\s)(?:mysql|redis-cli)\b.*\s-[pa]\S*|\b(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|密码\s*[:=]|口令\s*[:=]|令牌\s*[:=]|私钥\s*[:=])"#).expect("fixed secret regex")
});
static ANSI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
        .expect("fixed terminal control regex")
});
static OPAQUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:[A-Za-z0-9+/=_-]{48,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)")
        .expect("fixed opaque regex")
});

#[derive(Default)]
pub struct Redactor {
    private_key: bool,
}
impl Redactor {
    pub fn line(&mut self, value: &str) -> (String, bool) {
        let upper = value.to_ascii_uppercase();
        if upper.contains("-----BEGIN") && upper.contains("PRIVATE KEY-----") {
            self.private_key = true;
        }
        if self.private_key {
            if upper.contains("-----END") && upper.contains("PRIVATE KEY-----") {
                self.private_key = false;
            }
            return (REDACTED.into(), true);
        }
        if SENSITIVE.is_match(value) || OPAQUE.is_match(value) {
            return (REDACTED.into(), true);
        }
        (value.to_owned(), false)
    }
}
pub fn text(input: &str) -> (String, usize) {
    let mut redactor = Redactor::default();
    let mut count = 0;
    let mut lines = Vec::new();
    for line in input.split('\n') {
        // Remove terminal controls before inspecting the text.
        let line = ANSI.replace_all(line, "");
        let clean: String = line
            .chars()
            .filter(|c| !c.is_control() || *c == '\t')
            .collect();
        let (line, masked) = redactor.line(&clean);
        count += usize::from(masked);
        lines.push(line);
    }
    (lines.join("\n"), count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multiline_key_and_structured_credentials() {
        // Synthetic examples only.
        let input = "normal output\nDB_PASSWORD=fixture-hidden\n-----BEGIN OPENSSH PRIVATE KEY-----\nfixture material\n-----END OPENSSH PRIVATE KEY-----\n{\"password\":\"test-only\"}\nAuthorization: Bearer fixture-only\nservice ready";
        let (safe, count) = text(input);
        assert_eq!(count, 6);
        assert!(!safe.contains("fixture-hidden"));
        assert!(!safe.contains("fixture material") && !safe.contains("test-only"));
        assert!(safe.starts_with("normal output") && safe.ends_with("service ready"));
    }
}
