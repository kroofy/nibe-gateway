//! Length-prefixed local protocol; filesystem permissions are the privilege boundary.
use crate::{artifact::MAX_ARTIFACT, fail, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    os::unix::net::UnixStream,
    path::Path,
    time::Duration,
};
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Status,
    Upload,
    UploadDowngrade,
    Activate,
    Rollback,
    Restart,
    OsStage { version: String, size: u64 },
    OsActivate { version: String },
    ActivateRelease { version: String },
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Reply {
    pub ok: bool,
    pub status: serde_json::Value,
}
fn send(stream: &mut UnixStream, bytes: &[u8]) -> Result<()> {
    stream.write_all(&(bytes.len() as u32).to_be_bytes())?;
    stream.write_all(bytes)?;
    Ok(())
}
fn receive(stream: &mut UnixStream, max: usize) -> Result<Vec<u8>> {
    let mut len = [0; 4];
    stream.read_exact(&mut len)?;
    let len = u32::from_be_bytes(len) as usize;
    if len > max {
        return Err(fail("RPC size limit"));
    }
    let mut bytes = vec![0; len];
    stream.read_exact(&mut bytes)?;
    Ok(bytes)
}
pub fn request(path: &Path, action: Action, bytes: &[u8]) -> Result<Reply> {
    let mut stream = UnixStream::connect(path)?;
    stream.set_read_timeout(Some(Duration::from_secs(
        if matches!(action, Action::OsActivate { .. }) {
            600
        } else {
            120
        },
    )))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    send(&mut stream, &serde_json::to_vec(&action)?)?;
    if matches!(action, Action::Upload | Action::UploadDowngrade) {
        send(&mut stream, bytes)?;
    }
    Ok(serde_json::from_slice(&receive(&mut stream, 65536)?)?)
}
/// Keep the OS bundle off the gateway heap. The final marker is sent only after curl exits successfully.
pub fn stage_os(
    path: &Path,
    version: String,
    size: u64,
    write: impl FnOnce(&mut dyn Write) -> Result<()>,
) -> Result<Reply> {
    let mut stream = UnixStream::connect(path)?;
    stream.set_read_timeout(Some(Duration::from_secs(300)))?;
    stream.set_write_timeout(Some(Duration::from_secs(60)))?;
    send(
        &mut stream,
        &serde_json::to_vec(&Action::OsStage { version, size })?,
    )?;
    let ready: Reply = serde_json::from_slice(&receive(&mut stream, 65536)?)?;
    if !ready.ok {
        return Ok(ready);
    }
    write(&mut stream)?;
    stream.write_all(&[1])?;
    Ok(serde_json::from_slice(&receive(&mut stream, 65536)?)?)
}
/// Called under the daemon's mutation lock. No boot changes are made until an explicit activation.
pub fn receive_os(
    stream: &mut UnixStream,
    os: &crate::os::OsUpdater,
    size: u64,
    current: &str,
    version: &str,
) -> Result<crate::os::StagedOs> {
    reply(stream, true, serde_json::json!({"outcome":"ready"}))?;
    stream.set_read_timeout(Some(Duration::from_secs(60)))?;
    let staged = os.stage(stream, size, current, version)?;
    finish_os_upload(stream)?;
    Ok(staged)
}
pub fn finish_os_upload(stream: &mut UnixStream) -> Result<()> {
    let mut marker = [0];
    stream.read_exact(&mut marker)?;
    if marker != [1] {
        return Err(fail("incomplete OS transfer"));
    }
    Ok(())
}
pub fn read_action(stream: &mut UnixStream) -> Result<Action> {
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    Ok(serde_json::from_slice(&receive(stream, 256)?)?)
}
pub fn read_upload(stream: &mut UnixStream) -> Result<Vec<u8>> {
    receive(stream, MAX_ARTIFACT)
}
pub fn reply(stream: &mut UnixStream, ok: bool, status: serde_json::Value) -> Result<()> {
    send(stream, &serde_json::to_vec(&Reply { ok, status })?)
}
