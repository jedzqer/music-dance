use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Map, Value};
use tauri::{State, ipc::Response};

use crate::DataPaths;

fn is_audio(path: &Path) -> bool {
    let extension = path.extension().and_then(|value| value.to_str());
    matches!(
        extension.map(str::to_ascii_lowercase).as_deref(),
        Some("mp3" | "wav" | "ogg" | "flac" | "aac" | "m4a" | "wma" | "webm" | "opus")
    )
}

#[derive(Serialize)]
pub struct Track {
    name: String,
    path: PathBuf,
    size: u64,
}

#[tauri::command]
pub async fn scan_folder(folder_path: PathBuf) -> Result<Vec<Track>, String> {
    let entries = fs::read_dir(folder_path).map_err(|err| err.to_string())?;
    let mut tracks = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_audio(&path) {
            continue;
        }
        if let Ok(metadata) = entry.metadata()
            && metadata.is_file()
        {
            tracks.push(Track {
                name: entry.file_name().to_string_lossy().into_owned(),
                path,
                size: metadata.len(),
            });
        }
    }
    Ok(tracks)
}

fn open_audio(path: &Path) -> Result<File, String> {
    if !is_audio(path) || !path.is_file() {
        return Err("找不到该音频文件".into());
    }
    File::open(path).map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn read_audio(file_path: PathBuf) -> Result<Response, String> {
    let mut file = open_audio(&file_path)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|err| err.to_string())?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn read_audio_header(file_path: PathBuf) -> Result<Response, String> {
    let mut bytes = Vec::new();
    open_audio(&file_path)?
        .take(2 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|err| err.to_string())?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn read_lrc(file_path: PathBuf) -> Result<Option<String>, String> {
    if !is_audio(&file_path) {
        return Ok(None);
    }
    match fs::read_to_string(file_path.with_extension("lrc")) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

fn load_settings(path: &Path) -> io::Result<Map<String, Value>> {
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Map::new()),
        Err(err) => Err(err),
    }
}

#[tauri::command]
pub async fn get_settings(paths: State<'_, DataPaths>) -> Result<Map<String, Value>, String> {
    load_settings(&paths.settings).map_err(|err| err.to_string())
}

fn merge_settings(path: &Path, patch: Map<String, Value>) -> io::Result<()> {
    let mut settings = load_settings(path)?;
    settings.extend(patch);
    let dir = path.parent().expect("settings path has a parent directory");
    fs::create_dir_all(dir)?;
    let mut staged = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut staged, &settings)?;
    staged.flush()?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}

#[tauri::command]
pub async fn save_settings(
    paths: State<'_, DataPaths>,
    settings: Map<String, Value>,
) -> Result<(), String> {
    let _guard = paths.settings_lock.lock().map_err(|err| err.to_string())?;
    merge_settings(&paths.settings, settings).map_err(|err| err.to_string())
}
