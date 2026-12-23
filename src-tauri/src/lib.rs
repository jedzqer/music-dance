mod library;
#[cfg(windows)]
mod monitor;
mod presets;

use std::{path::PathBuf, sync::Mutex};
use tauri::Manager;

struct DataPaths {
    settings: PathBuf,
    visualizers: PathBuf,
    preset_asset_url: String,
    settings_lock: Mutex<()>,
    visualizers_lock: Mutex<()>,
}

#[tauri::command]
fn open_external(url: tauri::Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("只支持打开网页链接".into());
    }
    open::that_detached(url.as_str()).map_err(|err| err.to_string())
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.manage(monitor::Capture::default());

    builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            library::scan_folder,
            library::read_audio,
            library::read_audio_header,
            library::read_lrc,
            library::get_settings,
            library::save_settings,
            presets::list_presets,
            presets::read_preset,
            presets::import_preset,
            presets::delete_preset,
            presets::open_presets_folder,
            open_external,
            #[cfg(windows)]
            monitor::start_monitor,
            #[cfg(windows)]
            monitor::stop_monitor,
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Electron derived userData from package.json's "name" ("music-dance");
            // keep that exact directory name so existing settings and presets carry over.
            let data_dir = app.path().config_dir()?.join("music-dance");
            let visualizers = data_dir.join("visualizers");
            let preset_asset_url = presets::start_asset_server(visualizers.clone())?;
            let paths = DataPaths {
                settings: data_dir.join("settings.json"),
                visualizers,
                preset_asset_url,
                settings_lock: Mutex::default(),
                visualizers_lock: Mutex::default(),
            };
            if let Err(err) = presets::seed_templates(app.handle(), &paths.visualizers) {
                log::warn!("释放预设开发文件失败：{err}");
            }
            app.manage(paths);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MusicDance");
}
