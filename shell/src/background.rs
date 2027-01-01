use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow, WindowEvent,
};
use windows::{
    core::HSTRING,
    Data::Xml::Dom::XmlDocument,
    UI::Notifications::{ToastNotification, ToastNotificationManager},
    Win32::{
        Foundation::{LPARAM, WPARAM},
        UI::WindowsAndMessaging::{SendMessageW, ICON_BIG, ICON_SMALL, WM_GETICON, WM_SETICON},
    },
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

fn window_icon<'a>(app: &'a AppHandle, name: &str) -> Option<Image<'a>> {
    match name {
        "azure" => Some(tauri::include_image!("icons/azure.ico")),
        "endfield" => Some(tauri::include_image!("icons/endfield.ico")),
        _ => app.default_window_icon().cloned(),
    }
}

fn configure(app: &AppHandle, enabled: bool, name: &str) -> tauri::Result<()> {
    let image = window_icon(app, name);
    if let (Some(window), Some(icon)) = (app.get_webview_window("main"), image.as_ref()) {
        window.set_icon(icon.clone())?;
        // Tao updates ICON_SMALL only. Share the window-owned handle with the
        // taskbar and Alt+Tab on the same UI thread. Never destroy this handle.
        let hwnd = window.hwnd()?;
        unsafe {
            let icon = SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_SMALL as _)), None);
            if icon.0 != 0 {
                SendMessageW(hwnd, WM_SETICON, Some(WPARAM(ICON_BIG as _)), Some(LPARAM(icon.0)));
            }
        }
    }
    if let Some(tray) = app.tray_by_id("background") {
        // Windows unregisters hidden icons. Re-register before updating the image.
        let visible = app.state::<Background>().0.load(Ordering::Relaxed);
        if visible != enabled {
            tray.set_visible(enabled)?;
        }
        if enabled {
            tray.set_icon(image)?;
        }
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
        if let Some(icon) = image {
            tray = tray.icon(icon);
        }
        tray.build(app)?;
    }
    app.state::<Background>()
        .0
        .store(enabled, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn tray_mode(app: AppHandle, enabled: bool, icon: Option<String>) -> Result<(), String> {
    configure(&app, enabled, icon.as_deref().unwrap_or("default")).map_err(|e| e.to_string())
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
