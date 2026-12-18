// Current-user DPAPI. Separate domains prevent a blob from being read as
// another target's history or as another archive. There is no plaintext fallback.
use sqlx::{Error, Result};

pub fn seal(scope: &str, data: &[u8]) -> Result<Vec<u8>> {
    crypt(scope, data, true)
}
pub fn open(scope: &str, data: &[u8]) -> Result<Vec<u8>> {
    crypt(scope, data, false)
}
fn unavailable() -> Error {
    Error::Protocol("protected storage unavailable".into())
}

#[cfg(not(windows))]
fn crypt(_: &str, _: &[u8], _: bool) -> Result<Vec<u8>> {
    Err(unavailable())
}

#[cfg(windows)]
fn crypt(scope: &str, data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    fn blob(v: &[u8]) -> Result<CRYPT_INTEGER_BLOB> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: v.len().try_into().map_err(|_| unavailable())?,
            pbData: v.as_ptr().cast_mut(),
        })
    }
    let context = format!("TideTerm/journal/v1/{scope}");
    let input = blob(data)?;
    let entropy = blob(context.as_bytes())?;
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: DPAPI reads both slices synchronously. A successful call gives
    // ownership of a LocalAlloc buffer of exactly cbData bytes to the caller.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(unavailable());
        }
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = bytes.to_vec();
        if !encrypt {
            for b in bytes {
                std::ptr::write_volatile(b, 0);
            }
        }
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}
