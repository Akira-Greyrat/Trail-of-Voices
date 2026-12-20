//! The UI identifies an app-owned audio asset, never an arbitrary file path.
mod stream;
mod tempo;
use rodio::{OutputStream, Sink, Source};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc::{self, Sender},
};
use stream::{Clock, Stream};

fn resolve(data: &Path, source: &str) -> Result<PathBuf, String> {
    let valid = |key: &str| {
        key.len() == 22
            && key.bytes().enumerate().all(|(i, c)| {
                if i == 8 || i == 15 {
                    c == b'_'
                } else {
                    c.is_ascii_digit()
                }
            })
    };
    let mut roots = Vec::new();
    let (uid, marker, name) = match source.split('/').collect::<Vec<_>>().as_slice() {
        ["tts", "audio", category @ ("voices" | "outputs"), uid] if valid(uid) => {
            roots.push(data.join(if *category == "voices" {
                "voices"
            } else {
                "generations"
            }));
            (*uid, "info.json", "sample.wav".to_owned())
        }
        ["tts", "audio", "voices", uid, index]
            if valid(uid) && matches!(index.parse::<u8>(), Ok(1..=99)) =>
        {
            roots.push(data.join("voices"));
            (*uid, "info.json", format!("sample-{index}.wav"))
        }
        ["books", "audio", uid, take] if valid(uid) && valid(take) => {
            roots.push(data.join("books"));
            let sep = std::path::MAIN_SEPARATOR;
            (
                *uid,
                "book.json",
                format!("audio{sep}{take}{sep}sample.wav"),
            )
        }
        ["books", "audio", uid, "chapter", key]
            if valid(uid) && key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            roots.push(data.join("books"));
            let sep = std::path::MAIN_SEPARATOR;
            (
                *uid,
                "book.json",
                format!("exports{sep}{key}{sep}chapter.wav"),
            )
        }
        ["training", "audio", uid, run, attempt, side @ ("a" | "b")]
            if valid(uid)
                && valid(attempt)
                && run.len() == 32
                && run.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            roots.push(data.join("training"));
            let sep = std::path::MAIN_SEPARATOR;
            (
                *uid,
                "project.json",
                format!("runs{sep}{run}{sep}auditions{sep}{attempt}{sep}{side}{sep}sample.wav"),
            )
        }
        ["training", "audio", uid, key]
            if valid(uid) && key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            roots.push(data.join("training"));
            (
                *uid,
                "project.json",
                format!("clips{}{key}.wav", std::path::MAIN_SEPARATOR),
            )
        }
        ["projects", uid, track @ ("vox" | "mix" | "music" | "sfx")] if valid(uid) => {
            let prefs: serde_json::Value = fs::read(data.join("preferences.json"))
                .ok()
                .and_then(|s| serde_json::from_slice(&s).ok())
                .unwrap_or_default();
            if let Some(p) = prefs["projects"].as_str() {
                roots.push(PathBuf::from(p))
            }
            roots.push(data.join("projects"));
            if let Some(previous) = prefs["previousRoots"].as_array() {
                roots.extend(
                    previous
                        .iter()
                        .filter_map(|s| s.as_str().map(PathBuf::from)),
                );
            }
            (*uid, "request.json", format!("{track}.wav"))
        }
        _ => return Err("无效音频编号".into()),
    };
    for root in roots {
        let folder = root.join(uid);
        if !root.is_absolute() || !folder.join(marker).is_file() {
            continue;
        }
        let base = root.canonicalize().map_err(|e| e.to_string())?;
        let target = folder
            .join(&name)
            .canonicalize()
            .map_err(|e| e.to_string())?;
        if target == base.join(uid).join(&name) && target.is_file() {
            return Ok(target);
        }
        break;
    }
    Err("找不到音频文件".into())
}

type Reply = Result<f64, String>;
enum Action {
    Load(PathBuf, f64, Option<f64>, f32),
    Play(f64),
    Volume(f64),
    Speed(f64),
    Pause,
    Position,
    Stop,
}
struct Message(String, Action, Sender<Reply>);
pub struct Engine {
    sender: Sender<Message>,
    data: PathBuf,
}

struct Player {
    id: String,
    path: PathBuf,
    origin: f64,
    end: Option<f64>,
    output: Option<(OutputStream, rodio::OutputStreamHandle)>,
    sink: Option<Sink>,
    clock: Clock,
    rate: u32,
    speed: f64,
    start: f64,
    volume: f32,
}
impl Player {
    fn play(&mut self, at: f64) -> Reply {
        self.sink.take();
        let Some(stream) = Stream::start(&self.path, self.origin + at, self.end, self.speed)?
        else {
            return Ok(-1.);
        };
        if self.output.is_none() {
            self.output = Some(OutputStream::try_default().map_err(|e| e.to_string())?);
        }
        let sink = Sink::try_new(&self.output.as_ref().unwrap().1).map_err(|e| e.to_string())?;
        self.clock = stream.clock();
        self.rate = stream.sample_rate();
        sink.set_volume(self.volume);
        sink.append(stream);
        self.sink = Some(sink);
        self.start = at;
        Ok(at)
    }
    fn position(&self) -> Reply {
        let position = self.clock.read(self.rate)?;
        Ok(if self.sink.as_ref().is_some_and(|s| !s.empty()) {
            self.start + position * self.speed
        } else {
            -1.
        })
    }
}

fn dispatch(current: &mut Option<Player>, id: String, action: Action) -> Reply {
    if let Action::Load(path, origin, end, volume) = action {
        *current = Some(Player {
            id,
            path,
            origin,
            end,
            output: None,
            sink: None,
            clock: Clock::default(),
            rate: 1,
            speed: 1.,
            start: 0.,
            volume,
        });
        return Ok(0.);
    }
    let Some(player) = current.as_mut().filter(|p| p.id == id) else {
        return Err("试听已切换".into());
    };
    match action {
        Action::Play(at) => return player.play(at),
        Action::Volume(value) => {
            player.volume = value.clamp(0., 1.) as f32;
            if let Some(sink) = &player.sink {
                sink.set_volume(player.volume);
            }
        }
        Action::Speed(speed) => {
            if player.speed != speed {
                let at = player.position()?;
                player.speed = speed;
                if at >= 0. {
                    return player.play(at);
                }
            }
        }
        Action::Pause => {
            let at = player.position();
            player.sink.take();
            return at;
        }
        Action::Position => return player.position(),
        Action::Stop => *current = None,
        Action::Load(..) => unreachable!(),
    }
    Ok(0.)
}

impl Engine {
    pub fn new(data: PathBuf) -> Self {
        let (sender, rx) = mpsc::channel::<Message>();
        std::thread::spawn(move || {
            let mut player = None;
            for Message(id, action, answer) in rx {
                let _ = answer.send(dispatch(&mut player, id, action));
            }
        });
        Self { sender, data }
    }
    async fn request(&self, id: String, action: Action) -> Reply {
        let (tx, rx) = mpsc::channel();
        self.sender
            .send(Message(id, action, tx))
            .map_err(|_| "音频线程已关闭")?;
        tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(4))
                .map_err(|_| "音频设备未响应".to_string())?
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub async fn track_overview(
    source: String,
    engine: tauri::State<'_, Engine>,
) -> Result<(f64, Vec<f32>), String> {
    if !source.starts_with("tts/audio/")
        && !source.starts_with("training/audio/")
        && !source.starts_with("books/audio/")
    {
        return Err("音轨请使用项目波形".into());
    }
    let data = engine.data.clone();
    tauri::async_runtime::spawn_blocking(move || stream::overview(&resolve(&data, &source)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn track_open(
    id: String,
    source: String,
    start: f64,
    end: Option<f64>,
    volume: f32,
    engine: tauri::State<'_, Engine>,
) -> Reply {
    if start < 0. || end.is_some_and(|limit| limit <= start) {
        return Err("音轨范围无效".into());
    }
    let path = resolve(&engine.data, &source)?;
    engine
        .request(id, Action::Load(path, start, end, volume.clamp(0., 1.)))
        .await
}

#[tauri::command]
pub async fn clip_control(
    id: String,
    action: String,
    value: f64,
    engine: tauri::State<'_, Engine>,
) -> Reply {
    let op = match action.as_str() {
        "play" => Action::Play(value.max(0.)),
        "volume" => Action::Volume(value),
        "speed" if (0.5..=2.).contains(&value) => Action::Speed(value),
        "pause" => Action::Pause,
        "position" => Action::Position,
        "stop" => Action::Stop,
        _ => return Err("未知播放操作".into()),
    };
    engine.request(id, op).await
}

#[cfg(test)]
mod tests;
