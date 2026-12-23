use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::DataPaths;

pub fn seed_templates(app: &AppHandle, target: &Path) -> io::Result<()> {
    fs::create_dir_all(target)?;
    let source = if cfg!(debug_assertions) {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/presets")
    } else {
        app.path()
            .resource_dir()
            .map_err(io::Error::other)?
            .join("presets")
    };
    copy_missing(&source, target)
}

fn copy_missing(source: &Path, target: &Path) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let destination = target.join(entry.file_name());
        let entry_type = entry.file_type()?;
        if entry_type.is_dir() {
            match fs::create_dir(&destination) {
                Ok(()) => {}
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                    if !fs::symlink_metadata(&destination)?.is_dir() {
                        continue;
                    }
                }
                Err(err) => return Err(err),
            }
            copy_missing(&entry.path(), &destination)?;
        } else if entry_type.is_file() && destination.symlink_metadata().is_err() {
            let mut staged = tempfile::NamedTempFile::new_in(target)?;
            io::copy(&mut File::open(entry.path())?, &mut staged)?;
            match staged.persist_noclobber(destination) {
                Ok(_) => {}
                Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => return Err(err.error),
            }
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    id: String,
    name: String,
    author: String,
    description: String,
    icon: String,
    native_ui: Option<Value>,
    entry_path: String,
}

fn name_component(name: &str) -> bool {
    !name.contains(['/', '\\', ':', '\0'])
        && matches!(
            Path::new(name).components().collect::<Vec<_>>().as_slice(),
            [Component::Normal(_)]
        )
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
}

fn inside_root(root: &Path, path: &Path) -> io::Result<PathBuf> {
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(name) if name.to_str().is_some_and(name_component)))
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "预设路径无效"));
    }
    let root = root.canonicalize()?;
    let path = root.join(path).canonicalize()?;
    if path.starts_with(&root) && path.is_file() {
        Ok(path)
    } else {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "预设文件不可访问",
        ))
    }
}

fn list(root: &Path) -> io::Result<Vec<Preset>> {
    fs::create_dir_all(root)?;
    let mut entries = fs::read_dir(root)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| {
        (
            !entry.file_type().is_ok_and(|kind| kind.is_dir()),
            entry.file_name(),
        )
    });
    let mut seen = HashSet::new();
    let mut presets = Vec::new();
    for entry in entries {
        let Ok(filename) = entry.file_name().into_string() else {
            continue;
        };
        let kind = entry.file_type()?;
        let (id, entry_path, manifest) = if kind.is_dir() {
            let entry_path = format!("{filename}/index.html");
            let manifest = inside_root(root, Path::new(&format!("{filename}/manifest.json")))
                .and_then(fs::read)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            (filename, entry_path, manifest)
        } else if kind.is_file()
            && matches!(extension(&entry.path()).as_deref(), Some("html" | "htm"))
        {
            let id = Path::new(&filename)
                .file_stem()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            (id, filename, None)
        } else {
            continue;
        };
        if !name_component(&id)
            || inside_root(root, Path::new(&entry_path)).is_err()
            || !seen.insert(id.to_lowercase())
        {
            continue;
        }
        let field = |key: &str, default: &str| {
            manifest
                .as_ref()
                .and_then(|data| data[key].as_str())
                .unwrap_or(default)
                .to_owned()
        };
        presets.push(Preset {
            name: field("name", &id),
            author: field("author", "Custom"),
            description: field("description", ""),
            icon: field("icon", "📄"),
            native_ui: manifest.and_then(|data| data.get("nativeUI").cloned()),
            id,
            entry_path,
        });
    }
    Ok(presets)
}

#[tauri::command]
pub async fn list_presets(paths: State<'_, DataPaths>) -> Result<Vec<Preset>, String> {
    list(&paths.visualizers).map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn read_preset(
    paths: State<'_, DataPaths>,
    entry_path: String,
) -> Result<PresetDocument, String> {
    let path = Path::new(&entry_path);
    if !matches!(extension(path).as_deref(), Some("html" | "htm")) {
        return Err("预设入口必须是 HTML 文件".into());
    }
    let html = inside_root(&paths.visualizers, path)
        .and_then(fs::read_to_string)
        .map_err(|err| err.to_string())?;
    Ok(PresetDocument {
        html,
        asset_url: paths.preset_asset_url.clone(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetDocument {
    html: String,
    asset_url: String,
}

// A real loopback origin gives sandboxed frames standard module/fetch requests in WebView2.
// The per-launch URL prefix keeps the file server private to this app instance.
pub fn start_asset_server(root: PathBuf) -> Result<String, Box<dyn std::error::Error>> {
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(io::Error::other)?;
    let address = server.server_addr().to_ip().expect("loopback TCP address");
    let prefix = format!("/{}/", uuid::Uuid::new_v4());
    let url = format!("http://{address}{prefix}");
    std::thread::Builder::new()
        .name("preset-assets".into())
        .spawn(move || {
            for request in server.incoming_requests() {
                let response = serve_asset(&root, &prefix, &request);
                let _ = request.respond(response);
            }
        })?;
    Ok(url)
}

fn serve_asset(root: &Path, prefix: &str, request: &tiny_http::Request) -> tiny_http::ResponseBox {
    use tiny_http::{Method, Response};
    let relative = request
        .url()
        .split('?')
        .next()
        .and_then(|url| url.strip_prefix(prefix));
    let asset = relative
        .and_then(|url| percent_encoding::percent_decode_str(url).decode_utf8().ok())
        .and_then(|path| inside_root(root, Path::new(path.as_ref())).ok());
    let mut response = match (request.method(), asset) {
        (Method::Options, Some(_)) => Response::empty(204).boxed(),
        (Method::Get | Method::Head, Some(path)) => match File::open(&path) {
            Ok(file) => Response::from_file(file)
                .with_header(header(
                    "Content-Type",
                    mime_guess::from_path(path).first_or_octet_stream().as_ref(),
                ))
                .boxed(),
            Err(_) => Response::empty(404).boxed(),
        },
        _ => Response::empty(404).boxed(),
    };
    for (key, value) in [
        ("Access-Control-Allow-Origin", "null"),
        ("Access-Control-Allow-Private-Network", "true"),
        ("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS"),
        ("Content-Security-Policy", "sandbox"),
        ("X-Content-Type-Options", "nosniff"),
        ("Cache-Control", "no-store"),
    ] {
        response.add_header(header(key, value));
    }
    response
}

fn header(name: &str, value: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(name, value).expect("valid preset response header")
}

fn unpack_zip(source: &Path, target: &Path) -> Result<(), Box<dyn std::error::Error>> {
    const MAX_SIZE: u64 = 128 * 1024 * 1024;
    let mut archive = zip::ZipArchive::new(File::open(source)?)?;
    if archive.len() > 4096 {
        return Err("可视化包包含过多文件".into());
    }
    let mut remaining = MAX_SIZE;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let path = entry.enclosed_name().ok_or("可视化包包含无效路径")?;
        if entry.is_symlink() || path.components().any(|part| {
            !matches!(part, Component::Normal(name) if name.to_str().is_some_and(name_component))
        }) {
            return Err("可视化包包含无效路径或符号链接".into());
        }
        let destination = target.join(path);
        if entry.is_dir() {
            fs::create_dir_all(destination)?;
        } else {
            fs::create_dir_all(destination.parent().unwrap())?;
            let mut output = File::create_new(destination)?;
            let copied = io::copy(&mut entry.by_ref().take(remaining + 1), &mut output)?;
            remaining = remaining
                .checked_sub(copied)
                .ok_or("可视化包解压后超过 128 MB")?;
        }
    }
    Ok(())
}

fn import(root: &Path, source: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let id = source
        .file_stem()
        .and_then(|name| name.to_str())
        .filter(|name| name_component(name))
        .ok_or("可视化文件名无效")?;
    if ["radial", "wave", "boilerplate"]
        .iter()
        .any(|name| name.eq_ignore_ascii_case(id))
        || list(root)?
            .iter()
            .any(|preset| preset.id.to_lowercase() == id.to_lowercase())
    {
        return Err("同名可视化已存在，请更换文件名或删除旧版本".into());
    }

    match extension(source).as_deref() {
        Some("zip") => {
            let staged = tempfile::tempdir_in(root.parent().unwrap())?;
            unpack_zip(source, staged.path())?;
            let entries = fs::read_dir(staged.path())?.collect::<io::Result<Vec<_>>>()?;
            let package = match entries.as_slice() {
                [entry] if entry.file_type()?.is_dir() => entry.path(),
                _ => staged.path().to_owned(),
            };
            if !package.join("index.html").is_file() {
                return Err("可视化包缺少根目录 index.html".into());
            }
            let destination = root.join(id);
            if destination.symlink_metadata().is_ok() {
                return Err("同名目录已存在，请更换文件名".into());
            }
            fs::rename(package, destination)?;
        }
        Some("html" | "htm") => {
            let mut staged = tempfile::NamedTempFile::new_in(root)?;
            io::copy(&mut File::open(source)?, &mut staged)?;
            staged.persist_noclobber(root.join(source.file_name().unwrap()))?;
        }
        _ => return Err("请选择 ZIP 或 HTML 文件".into()),
    }
    Ok(id.to_owned())
}

#[tauri::command]
pub async fn import_preset(
    paths: State<'_, DataPaths>,
    file_path: PathBuf,
) -> Result<String, String> {
    let _guard = paths
        .visualizers_lock
        .lock()
        .map_err(|err| err.to_string())?;
    import(&paths.visualizers, &file_path).map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn delete_preset(paths: State<'_, DataPaths>, id: String) -> Result<(), String> {
    if ["radial", "wave", "boilerplate"]
        .iter()
        .any(|name| name.eq_ignore_ascii_case(&id))
    {
        return Err("不能删除内置预设".into());
    }
    let _guard = paths
        .visualizers_lock
        .lock()
        .map_err(|err| err.to_string())?;
    let root = &paths.visualizers;
    let preset = list(root)
        .map_err(|err| err.to_string())?
        .into_iter()
        .find(|preset| preset.id == id)
        .ok_or("预设不存在")?;
    let entry = Path::new(&preset.entry_path);
    let result = match entry.parent().filter(|path| !path.as_os_str().is_empty()) {
        Some(dir) => fs::remove_dir_all(root.join(dir)),
        None => fs::remove_file(root.join(entry)),
    };
    result.map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn open_presets_folder(paths: State<'_, DataPaths>) -> Result<(), String> {
    fs::create_dir_all(&paths.visualizers).map_err(|err| err.to_string())?;
    open::that_detached(&paths.visualizers).map_err(|err| err.to_string())
}
