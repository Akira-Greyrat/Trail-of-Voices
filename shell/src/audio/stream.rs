//! Seek once per transport change. Only the producer touches the filesystem.
use hound::{SampleFormat, WavReader, WavSpec};
use rodio::Source;
use std::{
    fs::File,
    io::BufReader,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, TryRecvError},
        Arc,
    },
    time::Duration,
};

const FRAMES: usize = 4096;
type Reader = WavReader<BufReader<File>>;

fn open(path: &Path) -> Result<Reader, String> {
    let reader = WavReader::open(path).map_err(|e| e.to_string())?;
    let s = reader.spec();
    if !(1..=2).contains(&s.channels)
        || !(8000..=192000).contains(&s.sample_rate)
        || reader.duration() == 0
        || !matches!(
            (s.sample_format, s.bits_per_sample),
            (SampleFormat::Int, 16 | 24 | 32) | (SampleFormat::Float, 32)
        )
    {
        return Err("不支持的 WAV 音频格式".into());
    }
    Ok(reader)
}

fn samples(reader: Reader) -> Box<dyn Iterator<Item = hound::Result<f32>> + Send> {
    let spec = reader.spec();
    if spec.sample_format == SampleFormat::Float {
        Box::new(
            reader
                .into_samples::<f32>()
                .map(|s| s.map(|x| if x.is_finite() { x.clamp(-1., 1.) } else { 0. })),
        )
    } else {
        let scale = 1. / (1u32 << (spec.bits_per_sample - 1)) as f32;
        Box::new(
            reader
                .into_samples::<i32>()
                .map(move |s| s.map(|x| x as f32 * scale)),
        )
    }
}

// The UI needs the duration and a compact envelope, never the decoded sound.
pub fn overview(path: &Path) -> Result<(f64, Vec<f32>), String> {
    let reader = open(path)?;
    let spec = reader.spec();
    let duration = reader.duration() as f64 / spec.sample_rate as f64;
    let width = (reader.duration() as usize).div_ceil(900) * spec.channels as usize;
    let mut peaks = vec![0f32; (reader.len() as usize).div_ceil(width)];
    for (i, value) in samples(reader).enumerate() {
        let peak = &mut peaks[i / width];
        *peak = peak.max(value.map_err(|e| e.to_string())?.abs());
    }
    Ok((duration, peaks))
}

#[derive(Clone, Default)]
pub struct Clock {
    frames: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
}
impl Clock {
    pub fn read(&self, rate: u32) -> Result<f64, String> {
        if self.failed.load(Ordering::Relaxed) {
            return Err("音轨读取中断".into());
        }
        Ok(self.frames.load(Ordering::Relaxed) as f64 / rate as f64)
    }
}

pub struct Stream {
    spec: WavSpec,
    blocks: Receiver<Vec<f32>>,
    block: std::vec::IntoIter<f32>,
    clock: Clock,
    frames: u64,
    channel: u16,
    silence: u16,
}
impl Stream {
    pub fn start(
        path: &Path,
        at: f64,
        end: Option<f64>,
        speed: f64,
    ) -> Result<Option<Self>, String> {
        let mut reader = open(path)?;
        let spec = reader.spec();
        let frame = |seconds: f64| (seconds * spec.sample_rate as f64).round() as u32;
        let first = frame(at);
        let last = end
            .map(frame)
            .unwrap_or(reader.duration())
            .min(reader.duration());
        if first >= last {
            return Ok(None);
        }
        let mut input: Box<dyn Iterator<Item = std::io::Result<f32>> + Send> = if speed == 1. {
            reader.seek(first).map_err(|e| e.to_string())?;
            Box::new(
                samples(reader)
                    .take((last - first) as usize * spec.channels as usize)
                    .map(|s| s.map_err(std::io::Error::other)),
            )
        } else {
            Box::new(super::tempo::Tempo::open(
                path,
                first as f64 / spec.sample_rate as f64,
                last - first,
                speed,
            )?)
        };
        let size = FRAMES * spec.channels as usize;
        let first_block = input
            .by_ref()
            .take(size)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if first_block.is_empty() {
            return Err("无法读取音频".into());
        }
        let (output, blocks) = mpsc::sync_channel(3);
        let clock = Clock::default();
        let failed = clock.failed.clone();
        std::thread::Builder::new()
            .name("wav-reader".into())
            .spawn(move || loop {
                let block = input.by_ref().take(size).collect::<Result<Vec<_>, _>>();
                match block {
                    Ok(data) => {
                        if data.is_empty() || output.send(data).is_err() {
                            break;
                        }
                    }
                    Err(_) => {
                        failed.store(true, Ordering::Relaxed);
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Some(Self {
            spec,
            blocks,
            block: first_block.into_iter(),
            clock,
            frames: 0,
            channel: 0,
            silence: 0,
        }))
    }

    pub fn clock(&self) -> Clock {
        self.clock.clone()
    }
}
impl Iterator for Stream {
    type Item = f32;
    fn next(&mut self) -> Option<Self::Item> {
        if self.silence > 0 {
            self.silence -= 1;
            return Some(0.);
        }
        if self.block.len() == 0 {
            match self.blocks.try_recv() {
                Ok(data) => self.block = data.into_iter(),
                Err(TryRecvError::Disconnected) => return None,
                // Never wait on disk in the device callback. Pad a whole frame
                // without advancing the displayed source position.
                Err(TryRecvError::Empty) => {
                    self.silence = self.spec.channels - 1;
                    return Some(0.);
                }
            }
        }
        let sample = self.block.next()?;
        self.channel += 1;
        if self.channel == self.spec.channels {
            self.channel = 0;
            self.frames += 1;
            if self.frames % 64 == 0 {
                self.clock.frames.store(self.frames, Ordering::Relaxed)
            }
        }
        Some(sample)
    }
}
impl Source for Stream {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        self.spec.channels
    }
    fn sample_rate(&self) -> u32 {
        self.spec.sample_rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}
