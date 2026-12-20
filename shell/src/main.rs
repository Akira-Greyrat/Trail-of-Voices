#![windows_subsystem = "windows"]
#[cfg(feature = "preview")]
mod audio;
use std::{
    fs,
    io::{BufRead, BufReader},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let exe = std::env::current_exe()?;
    let dir = exe
        .ancestors()
        .find(|p| p.join("backend/server.py").is_file())
        .ok_or("请完整解压声の軌跡后再打开")?;
    std::env::set_current_dir(dir)?;
    let preview = cfg!(feature = "preview");
    let data = dir.join(if preview { "data-preview" } else { "data" });
    if preview && !dir.join("desktop/dist-067/index.html").is_file() {
        return Err("请完整解压预览版，缺少 desktop/dist-067/index.html".into());
    }
    fs::create_dir_all(&data)?;
    if tauri::webview_version().is_err() {
        let result=Command::new("powershell.exe").creation_flags(0x08000000)
            .args(["-NoProfile","-Command",r#"Add-Type -AssemblyName PresentationFramework
if ([System.Windows.MessageBox]::Show('显示声の軌跡界面需要 Microsoft Edge WebView2。是否打开微软安装程序，由它联网下载并安装 WebView2？选「否」退出，可自行安装后重新打开声の軌跡。','声の軌跡 · 准备界面','YesNo','Question') -eq 'Yes') {exit 0} else {exit 1}"#]).status()?;
        if !result.success() {
            return Ok(());
        }
        Command::new(dir.join("runtime/MicrosoftEdgeWebview2Setup.exe"))
            .args(["/install"])
            .status()?;
        if tauri::webview_version().is_err() {
            return Err("WebView2 尚未就绪，请安装后重新打开。".into());
        }
    }
    let mut server = Command::new(dir.join("runtime/python/python.exe"))
        .args(["-u", "-X", "utf8", "backend/server.py", "--desktop"])
        .env("VOICE_STUDIO_PREVIEW", if preview { "067" } else { "0" })
        .env("VOICE_STUDIO_DATA", &data)
        .env_remove("PYTHONHOME")
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONPATH", dir.join("vendor"))
        .env("PYTHONUTF8", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(fs::File::create(data.join("server.log"))?)
        .spawn()?;
    let mut url = String::new();
    BufReader::new(server.stdout.take().unwrap()).read_line(&mut url)?;
    if !url.starts_with("http://127.0.0.1:") {
        return Err(format!("请检查声の軌跡是否已打开，并查看 {}", data.join("server.log").display()).into());
    }
    let address: tauri::Url = url.trim().parse()?;
    let origin = address.origin().ascii_serialization();
    let builder = tauri::Builder::default();
    #[cfg(feature = "preview")]
    let builder = builder.manage(audio::Engine::new(data.clone())).invoke_handler(tauri::generate_handler![audio::track_open, audio::track_overview, audio::clip_control]);
    let result=builder.setup(move |app| {
        let acl=r#"{"identifier":"studio-frame","windows":["main"],"local":false,"remote":{"urls":["ORIGIN/*"]},"permissions":["core:window:allow-start-dragging","core:window:allow-toggle-maximize","core:window:allow-minimize","core:window:allow-close","core:window:allow-is-maximized"]}"#.replace("ORIGIN",&origin);
        #[cfg(feature = "preview")]
        let acl = acl.replace(r#""permissions":["#, r#""permissions":["allow-clip-playback","#);
        app.add_capability(acl)?;
        WebviewWindowBuilder::new(app,"main",WebviewUrl::External(address))
            .title(if preview { "声の軌跡 · 0.6.7 预览" } else { "声の軌跡" }).inner_size(1280.,840.).min_inner_size(930.,650.)
            .on_navigation(move |url| url.origin().ascii_serialization()==origin)
            .decorations(false).shadow(true).disable_drag_drop_handler().center().build()?;
        Ok(())
    }).run(tauri::generate_context!());
    drop(server.stdin.take());
    let _ = server.wait();
    result?;
    Ok(())
}
fn main() {
    if let Err(err) = run() {
        let _=Command::new("powershell.exe").creation_flags(0x08000000)
          .env("VOICE_ERROR", format!("{}\n请确保完整解压到有写入权限的文件夹。",err))
          .args(["-NoProfile","-Command","Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show($env:VOICE_ERROR,'声の軌跡')"]).status();
    }
}
