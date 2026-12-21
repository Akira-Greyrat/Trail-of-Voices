use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow, WindowEvent,
};
use windows::{
    core::HSTRING,
    Data::Xml::Dom::XmlDocument,
    UI::Notifications::{ToastNotification, ToastNotificationManager},
};

#[derive(Default)]
pub struct Background(AtomicBool);

fn restore(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

pub fn observe(win: &WebviewWindow) {
    let window = win.clone();
    win.on_window_event(move |event| {
        if !window.state::<Background>().0.load(Ordering::Relaxed) {
            return;
        }
        match event {
            WindowEvent::Resized(_) if window.is_minimized().unwrap_or(false) => {
                let _ = window.hide();
            }
            WindowEvent::CloseRequested { api, .. } => {
                if window.hide().is_ok() {
                    api.prevent_close();
                }
            }
            _ => {}
        }
    });
}

fn configure(app: &AppHandle, enabled: bool) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id("background") {
        tray.set_visible(enabled)?;
    } else if enabled {
        let open = MenuItem::with_id(app, "restore", "显示主窗口", true, None::<&str>)?;
        let exit = MenuItem::with_id(app, "exit", "退出声の軌跡", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &exit])?;
        let mut tray = TrayIconBuilder::with_id("background")
            .tooltip("声の軌跡")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|icon, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                ) {
                    restore(icon.app_handle());
                }
            })
            .on_menu_event(|app, event| {
                restore(app);
                if event.id().as_ref() == "exit" {
                    if let Some(window) = app.get_webview_window("main") {
                        // Run the same dirty-editor and active-task checks as the title bar.
                        let _ = window.eval("window.dispatchEvent(new Event('studio-exit'))");
                    }
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        tray.build(app)?;
    }
    app.state::<Background>()
        .0
        .store(enabled, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn tray_mode(app: AppHandle, enabled: bool) -> Result<(), String> {
    configure(&app, enabled).map_err(|e| e.to_string())
}

fn toast(done: u32, failed: u32) -> windows::core::Result<()> {
    let content = XmlDocument::new()?;
    let message = match (done, failed) {
        (_, 0) => format!("已完成 {done} 项任务"),
        (0, _) => format!("{failed} 项任务失败，请查看任务队列"),
        _ => format!("已完成 {done} 项任务，{failed} 项失败"),
    };
    content.LoadXml(&HSTRING::from(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>声の軌跡</text><text>{message}</text></binding></visual></toast>"#
    )))?;
    let notification = ToastNotification::CreateToastNotification(&content)?;
    notification.SetTag(&HSTRING::from("queue"))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        "local.audiobook.voicestudio",
    ))?
    .Show(&notification)
}

#[tauri::command]
pub fn queue_notice(done: u32, failed: u32) -> Result<(), String> {
    // A portable installation has no packaged application identity.
    let user = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let (key, _) = user
        .create_subkey(r"Software\Classes\AppUserModelId\local.audiobook.voicestudio")
        .map_err(|e| e.to_string())?;
    key.set_value("DisplayName", &"声の軌跡")
        .map_err(|e| e.to_string())?;
    toast(done, failed).map_err(|e| e.to_string())
}
