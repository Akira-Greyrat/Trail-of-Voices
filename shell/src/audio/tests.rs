use super::*;
use hound::{SampleFormat, WavSpec, WavWriter};
use std::time::Duration;
const UID: &str = "20260101_000000_000001";
struct Fixture(PathBuf);
impl Fixture {
    fn make(rate: u32, channels: u16, seconds: u32) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "voice-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&dir).unwrap();
        let mut writer = WavWriter::create(
            dir.join("track.wav"),
            WavSpec {
                channels,
                sample_rate: rate,
                bits_per_sample: 16,
                sample_format: SampleFormat::Int,
            },
        )
        .unwrap();
        for i in 0..rate * seconds {
            for j in 0..channels {
                writer
                    .write_sample(if i % rate == 0 {
                        16384i16 / (j as i16 + 1)
                    } else {
                        0
                    })
                    .unwrap();
            }
        }
        writer.finalize().unwrap();
        Self(dir)
    }
    fn path(&self) -> PathBuf {
        self.0.join("track.wav")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.path());
        let _ = fs::remove_dir(&self.0);
    }
}
#[test]
fn tempo_trims_before_stretching_and_keeps_both_channels() {
    let file = Fixture::make(48000, 2, 4);
    for speed in [0.5, 1.5, 2.] {
        let samples = tempo::Tempo::open(&file.path(), 1., 96000, speed)
            .unwrap()
            .map(Result::unwrap)
            .count();
        assert!((samples as f64 / 96000. * speed - 2.).abs() < 0.1);
    }
}

#[test]
fn seek_stereo_after_one_minute() {
    let file = Fixture::make(44100, 2, 65);
    let mut stream = Stream::start(&file.path(), 63., Some(63. + 2. / 44100.), 1.)
        .unwrap()
        .unwrap();
    assert_eq!(stream.next(), Some(0.5));
    assert_eq!(stream.next(), Some(0.25));
    assert_eq!(stream.next(), Some(0.));
    assert_eq!(stream.next(), Some(0.));
    std::thread::sleep(Duration::from_millis(20));
    assert_eq!(stream.next(), None);
    assert!(Stream::start(&file.path(), 67., None, 1.)
        .unwrap()
        .is_none());
}
#[test]
fn generated_mono_envelope_and_transport() {
    let file = Fixture::make(48000, 1, 1);
    let (duration, peaks) = stream::overview(&file.path()).unwrap();
    assert_eq!(duration, 1.);
    assert_eq!(peaks[0], 0.5);
    assert!(peaks.len() <= 900);
    let mut current = None;
    dispatch(
        &mut current,
        "new".into(),
        Action::Load(file.path(), 0., None, 0.),
    )
    .unwrap();
    assert!(dispatch(&mut current, "old".into(), Action::Stop).is_err());
    assert!(current.is_some());
    assert!(resolve(&file.0, &format!("projects/{UID}/../track")).is_err());
    assert!(resolve(&file.0, "tts/audio/voices/../../").is_err());
    let dir = file.0.join("voices").join(UID);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("info.json"), "{}").unwrap();
    std::fs::copy(file.path(), dir.join("sample-4.wav")).unwrap();
    assert!(resolve(&file.0, &format!("tts/audio/voices/{UID}/4")).is_ok());
    assert!(resolve(&file.0, &format!("tts/audio/voices/{UID}/../4")).is_err());
}
#[test]
#[ignore = "requires an audio device"]
fn silent_playback() {
    let file = Fixture::make(48000, 1, 2);
    let mut current = None;
    let mut run = |action| dispatch(&mut current, "test".into(), action).unwrap();
    run(Action::Load(file.path(), 0.4, Some(1.5), 0.));
    run(Action::Play(0.1));
    std::thread::sleep(Duration::from_millis(220));
    let position = run(Action::Pause);
    assert!(position > 0.1 && position < 0.8);
    run(Action::Play(position));
    run(Action::Play(0.9));
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(run(Action::Position), -1.);
    run(Action::Stop);
}
