//! Round-trip Unicode encodings. A UTF-16 BOM is required so binary files
//! cannot be misidentified as text. The original encoding is retained on save.
use crate::session::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Encoding {
    #[default]
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}
impl Encoding {
    pub fn detect(bytes: &[u8]) -> Self {
        if bytes.starts_with(&[0xff, 0xfe]) {
            Self::Utf16Le
        } else if bytes.starts_with(&[0xfe, 0xff]) {
            Self::Utf16Be
        } else if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
            Self::Utf8Bom
        } else {
            Self::Utf8
        }
    }
    pub fn bom(self) -> &'static [u8] {
        match self {
            Self::Utf8 => &[],
            Self::Utf8Bom => &[0xef, 0xbb, 0xbf],
            Self::Utf16Le => &[0xff, 0xfe],
            Self::Utf16Be => &[0xfe, 0xff],
        }
    }
    pub fn utf16(self) -> bool {
        matches!(self, Self::Utf16Le | Self::Utf16Be)
    }
    pub fn unit(self, bytes: [u8; 2]) -> u16 {
        if self == Self::Utf16Be {
            u16::from_be_bytes(bytes)
        } else {
            u16::from_le_bytes(bytes)
        }
    }
    pub fn tag(self) -> &'static str {
        match self {
            Self::Utf8 => "",
            Self::Utf8Bom => ":utf8bom",
            Self::Utf16Le => ":utf16le",
            Self::Utf16Be => ":utf16be",
        }
    }
    pub fn from_stamp(stamp: &str) -> Self {
        if stamp.ends_with(":utf16le") {
            Self::Utf16Le
        } else if stamp.ends_with(":utf16be") {
            Self::Utf16Be
        } else if stamp.ends_with(":utf8bom") {
            Self::Utf8Bom
        } else {
            Self::Utf8
        }
    }
    pub fn decode(self, bytes: &[u8], first: bool) -> Result<String> {
        let bytes = if first && !self.bom().is_empty() {
            bytes.strip_prefix(self.bom()).ok_or("binary")?
        } else {
            bytes
        };
        let text = if self.utf16() {
            if bytes.len() % 2 != 0 {
                return Err("binary".into());
            }
            let units = bytes
                .chunks_exact(2)
                .map(|b| self.unit([b[0], b[1]]))
                .collect::<Vec<_>>();
            String::from_utf16(&units).map_err(|_| "binary")?
        } else {
            std::str::from_utf8(bytes).map_err(|_| "binary")?.to_owned()
        };
        if text.contains('\0') {
            return Err("binary".into());
        }
        Ok(text)
    }
    pub fn encode(self, text: &str, first: bool, limit: usize) -> Result<Vec<u8>> {
        if text.contains('\0') || text.len() > limit.saturating_mul(2) {
            return Err("large".into());
        }
        let mut bytes = Vec::new();
        if first {
            bytes.extend_from_slice(self.bom());
        }
        if self.utf16() {
            for unit in text.encode_utf16() {
                let pair = if self == Self::Utf16Be {
                    unit.to_be_bytes()
                } else {
                    unit.to_le_bytes()
                };
                bytes.extend_from_slice(&pair);
                if bytes.len() > limit {
                    return Err("large".into());
                }
            }
        } else {
            bytes.extend_from_slice(text.as_bytes());
        }
        if bytes.len() > limit {
            return Err("large".into());
        }
        Ok(bytes)
    }
    pub fn truncate_partial(self, bytes: &mut Vec<u8>, first: bool) -> Result {
        let start = if first { self.bom().len() } else { 0 };
        if bytes.len() < start {
            return Err("binary".into());
        }
        if self.utf16() {
            if (bytes.len() - start) % 2 != 0 {
                bytes.pop();
            }
            if bytes.len() >= start + 2 {
                let unit = self.unit([bytes[bytes.len() - 2], bytes[bytes.len() - 1]]);
                if (0xd800..=0xdbff).contains(&unit) || unit == 13 {
                    bytes.truncate(bytes.len() - 2);
                }
            }
        } else {
            if let Err(err) = std::str::from_utf8(&bytes[start..]) {
                if err.error_len().is_some() {
                    return Err("binary".into());
                }
                bytes.truncate(start + err.valid_up_to());
            }
            if bytes.len() > start && bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
        }
        Ok(())
    }
}
pub fn decode(bytes: &[u8]) -> Result<(String, Encoding)> {
    let encoding = Encoding::detect(bytes);
    Ok((encoding.decode(bytes, true)?, encoding))
}
pub fn hash_for_stamp(stamp: &str, text: &str, limit: usize) -> Result<String> {
    let bytes = Encoding::from_stamp(stamp).encode(text, true, limit)?;
    Ok(format!("{:x}:", Sha256::digest(bytes)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_round_trip_and_split() {
        for encoding in [
            Encoding::Utf8,
            Encoding::Utf8Bom,
            Encoding::Utf16Le,
            Encoding::Utf16Be,
        ] {
            let text = "中文😀\r\nedit";
            let raw = encoding.encode(text, true, 1024).unwrap();
            assert_eq!(decode(&raw).unwrap(), (text.to_string(), encoding));
            let mut fragment = encoding.encode("hello\r", true, 1024).unwrap();
            encoding.truncate_partial(&mut fragment, true).unwrap();
            assert_eq!(encoding.decode(&fragment, true).unwrap(), "hello");
        }
        assert!(decode(&[0, 1, 2, 3]).is_err());
        assert!(decode(&[0xff, 0xfe, 0, 0xd8]).is_err());
    }
}
