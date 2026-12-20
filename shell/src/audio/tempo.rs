//! Pitch-preserving, bounded-memory playback for the reader. The decoder
//! only receives app-owned WAV paths already validated by the track loader.
use std::{
    io::{BufRead, BufReader, Read},
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
};

pub(super) struct Tempo {
    child: Child,
    samples: BufReader<ChildStdout>,
}

impl Tempo {
    pub fn open(path: &Path, start: f64, frames: u32, speed: f64) -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let ffmpeg = exe
            .ancestors()
            .map(|dir| dir.join("runtime/ffmpeg/ffmpeg.exe"))
            .find(|p| p.is_file())
            .ok_or("缺少倍速播放组件")?;
        let mut child = Command::new(ffmpeg)
            .creation_flags(0x08000000)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-ss",
                &format!("{start:.8}"),
                "-i",
            ])
            .arg(path)
            .args([
                "-af",
                &format!("atrim=end_sample={frames},atempo={speed}"),
                "-f",
                "f32le",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let samples = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, samples })
    }
}

impl Iterator for Tempo {
    type Item = std::io::Result<f32>;
    fn next(&mut self) -> Option<Self::Item> {
        match self.samples.fill_buf() {
            Ok([]) => match self.child.wait() {
                Ok(status) if status.success() => None,
                _ => Some(Err(std::io::Error::other("倍速播放失败"))),
            },
            Err(e) => Some(Err(e)),
            Ok(_) => {
                let mut bytes = [0; 4];
                Some(
                    self.samples
                        .read_exact(&mut bytes)
                        .map(|_| f32::from_le_bytes(bytes)),
                )
            }
        }
    }
}

impl Drop for Tempo {
    fn drop(&mut self) {
        // A seek, pause or track change drops the producer before EOF.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
