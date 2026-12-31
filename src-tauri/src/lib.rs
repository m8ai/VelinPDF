mod chm;
mod lzx;
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub mod macos;

use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Eine Öffnen-Anfrage von Kommandozeile, Zweitinstanz oder Finder.
#[derive(Clone, Default, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct OpenRequest {
    files: Vec<String>,
    page: Option<u32>,
    zoom: Option<String>,
    view: Option<String>,
    search: Option<String>,
    fullscreen: bool,
    presentation: bool,
    /// SyncTeX-Vorwärtssuche: Quelldatei und Zeile.
    source_file: Option<String>,
    source_line: Option<u32>,
}

/// Anfragen, die eintreffen, bevor das Frontend bereit ist.
#[derive(Default)]
struct Pending(Mutex<Option<Vec<OpenRequest>>>);

fn parse_args(args: &[String], cwd: &Path) -> OpenRequest {
    let mut r = OpenRequest::default();
    let mut it = args.iter().skip(1);
    let abs = |s: &str| cwd.join(s).to_string_lossy().into_owned();
    while let Some(a) = it.next() {
        let flag = if a.starts_with('-') {
            a.trim_start_matches('-').to_ascii_lowercase()
        } else {
            String::new()
        };
        match flag.as_str() {
            "" => r.files.push(abs(a)),
            "page" => r.page = it.next().and_then(|v| v.parse().ok()),
            "zoom" => r.zoom = it.next().cloned(),
            "view" => r.view = it.next().cloned(),
            "search" => r.search = it.next().cloned(),
            "fullscreen" => r.fullscreen = true,
            "presentation" => r.presentation = true,
            "forward-search" => {
                r.source_file = it.next().map(|s| abs(s));
                r.source_line = it.next().and_then(|v| v.parse().ok());
            }
            // Unbekannte Schalter ignorieren (macOS übergibt z. B. -psn_…).
            _ => {}
        }
    }
    r
}

fn deliver(app: &AppHandle, req: OpenRequest) {
    let state = app.state::<Pending>();
    let mut q = state.0.lock().unwrap();
    match q.as_mut() {
        Some(list) => list.push(req),
        None => {
            let _ = app.emit("open-request", req);
        }
    }
}

/// Liefert aufgelaufene Anfragen; danach gehen neue direkt als Event raus.
#[tauri::command]
fn frontend_ready(pending: State<Pending>) -> Vec<OpenRequest> {
    pending.0.lock().unwrap().take().unwrap_or_default()
}

#[tauri::command(async)]
fn read_document(path: PathBuf) -> Res<Response> {
    let data = std::fs::read(&path).map_err(err)?;
    if data.starts_with(b"ITSF") {
        return Ok(Response::new(chm::to_epub(&data)?));
    }
    Ok(Response::new(data))
}

/// Schreibt erst in eine Nachbardatei und ersetzt dann das Ziel, damit ein
/// Abbruch nie ein halbes Dokument hinterlässt.
fn write_atomic(path: &Path, data: &[u8]) -> Res<()> {
    // Symlinks folgen, sonst würde der Link statt der Datei ersetzt.
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let name = path.file_name().ok_or("Ungültiger Dateiname")?;
    let mut tmp_name = std::ffi::OsString::from(".");
    tmp_name.push(name);
    tmp_name.push(format!(".{}.tmp", std::process::id()));
    let tmp = path.with_file_name(tmp_name);
    let result = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        if let Ok(meta) = std::fs::metadata(&path) {
            std::fs::set_permissions(&tmp, meta.permissions())?;
        }
        std::fs::rename(&tmp, &path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(err)
}

/// Header dürfen nur ASCII enthalten, Texte kommen darin deshalb als JSON.
fn header(request: &Request<'_>, name: &str) -> Option<String> {
    let v = request.headers().get(name)?.to_str().ok()?;
    serde_json::from_str(v).ok()
}

/// Der Dokumentinhalt kommt als Rohdaten; der Pfad steckt JSON-kodiert im Header.
#[tauri::command(async)]
fn write_document(request: Request<'_>) -> Res<()> {
    let path = header(&request, "x-path").ok_or("Zielpfad fehlt")?;
    match request.body() {
        InvokeBody::Raw(data) => write_atomic(Path::new(&path), data),
        InvokeBody::Json(v) => {
            let data: Vec<u8> = serde_json::from_value(v.clone()).map_err(err)?;
            write_atomic(Path::new(&path), &data)
        }
    }
}

#[derive(Serialize)]
struct FileStat {
    size: u64,
    mtime: u64,
}

#[tauri::command(async)]
fn stat_file(path: PathBuf) -> Option<FileStat> {
    let m = std::fs::metadata(path).ok()?;
    if !m.is_file() {
        return None;
    }
    let mtime = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(FileStat {
        size: m.len(),
        mtime: mtime.as_millis() as u64,
    })
}

#[tauri::command(async)]
fn list_dir(path: PathBuf) -> Res<Vec<String>> {
    Ok(std::fs::read_dir(path)
        .map_err(err)?
        .flatten()
        .filter(|e| e.path().is_file())
        .map(|e| e.path().to_string_lossy().into_owned())
        .collect())
}

#[tauri::command(async)]
fn rename_file(from: PathBuf, to: PathBuf) -> Res<()> {
    // Nur Groß-/Kleinschreibung zu ändern, muss auf Win/macOS erlaubt bleiben.
    let same = match (std::fs::canonicalize(&from), std::fs::canonicalize(&to)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    if to.exists() && !same {
        return Err("Eine Datei mit diesem Namen existiert bereits.".into());
    }
    std::fs::rename(from, to).map_err(err)
}

#[tauri::command(async)]
fn trash_file(path: PathBuf) -> Res<()> {
    trash::delete(path).map_err(err)
}

/// Portabler Modus: Liegt „velinpdf-portable“ neben der EXE, landen dort alle Daten.
fn data_dir(app: &AppHandle) -> Res<PathBuf> {
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.join("velinpdf-portable")))
    {
        if dir.is_dir() {
            return Ok(dir);
        }
    }
    let dir = app.path().app_config_dir().map_err(err)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

fn store_path(app: &AppHandle, name: &str) -> Res<PathBuf> {
    match name {
        "settings" | "state" => Ok(data_dir(app)?.join(format!("{name}.json"))),
        _ => Err("Unbekannter Speicher".into()),
    }
}

#[tauri::command(async)]
fn load_store(app: AppHandle, name: String) -> Res<Option<String>> {
    match std::fs::read_to_string(store_path(&app, &name)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command(async)]
fn save_store(app: AppHandle, name: String, json: String) -> Res<String> {
    let p = store_path(&app, &name)?;
    write_atomic(&p, json.as_bytes())?;
    Ok(p.to_string_lossy().into_owned())
}

/// Zerlegt eine Befehlszeile an Leerzeichen; Anführungszeichen halten zusammen.
fn split_command(cmd: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted, mut any) = (Vec::new(), String::new(), false, false);
    for c in cmd.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            c => {
                cur.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}

/// SyncTeX-Rückwärtssuche. Startet den Editor ohne Shell; %f und %l werden erst
/// nach dem Zerlegen ersetzt, damit Dateinamen keine Argumente einschleusen.
#[tauri::command(async)]
fn open_in_editor(command: String, file: String, line: u32) -> Res<()> {
    let parts: Vec<String> = split_command(&command)
        .into_iter()
        .map(|p| p.replace("%l", &line.to_string()).replace("%f", &file))
        .collect();
    let (prog, args) = parts.split_first().ok_or("Kein Editor eingestellt")?;
    std::process::Command::new(prog)
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(err)
}

/// Natives Drucken: `window.print()` ist in WKWebView wirkungslos.
#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Res<()> {
    window.print().map_err(err)
}

/// Druckt ein fertiges PDF über PDFKit (nur macOS). Die Web-Ansicht würde die
/// Seiten dort verkleinern und nur Bilder drucken.
#[tauri::command(async)]
fn print_pdf(window: tauri::WebviewWindow, request: Request<'_>) -> Res<()> {
    #[cfg(target_os = "macos")]
    {
        let InvokeBody::Raw(data) = request.body() else {
            return Err("PDF fehlt".into());
        };
        let data = data.clone();
        let title = header(&request, "x-title").unwrap_or_default();
        let fit = header(&request, "x-scaling").as_deref() != Some("actual");
        let (tx, rx) = std::sync::mpsc::channel();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                let r = w.ns_window().map_err(err).and_then(|ptr| {
                    let ns = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                    macos::print(ns, &data, &title, fit)
                });
                let _ = tx.send(r);
            })
            .map_err(err)?;
        rx.recv().map_err(err)?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, request);
        Err("Nur unter macOS verfügbar".into())
    }
}

/// Die Menüleiste folgt der Sprache der Oberfläche.
#[tauri::command]
fn set_menu_language(app: AppHandle, german: bool) -> Res<()> {
    #[cfg(target_os = "macos")]
    macos::install_menu(&app, german).map_err(err)?;
    let _ = (app, german);
    Ok(())
}

pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let first = parse_args(&std::env::args().collect::<Vec<_>>(), &cwd);
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::home_dir() {
        let settings = home
            .join("Library/Application Support")
            .join(&context.config().identifier)
            .join("settings.json");
        macos::apply_language(std::fs::read_to_string(settings).ok().as_deref());
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            deliver(app, parse_args(&args, Path::new(&cwd)));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Pending(Mutex::new(Some(vec![first]))))
        .invoke_handler(tauri::generate_handler![
            frontend_ready,
            read_document,
            write_document,
            stat_file,
            list_dir,
            rename_file,
            trash_file,
            load_store,
            save_store,
            open_in_editor,
            print_window,
            print_pdf,
            set_menu_language
        ])
        .setup(|_app| {
            #[cfg(target_os = "macos")]
            macos::install_menu(_app.handle(), macos::system_is_german())?;
            Ok(())
        })
        .build(context)
        .expect("VelinPDF konnte nicht gestartet werden")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let files = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                deliver(
                    _app,
                    OpenRequest {
                        files,
                        ..Default::default()
                    },
                );
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn cli_flags() {
        let r = parse_args(
            &args(&["velinpdf", "-page", "7", "-view", "facing", "-fullscreen", "a.pdf"]),
            Path::new("/tmp"),
        );
        assert_eq!(r.page, Some(7));
        assert_eq!(r.view.as_deref(), Some("facing"));
        assert!(r.fullscreen);
        assert_eq!(r.files, vec![Path::new("/tmp").join("a.pdf").to_string_lossy()]);
    }

    #[test]
    fn cli_forward_search() {
        let r = parse_args(
            &args(&["velinpdf", "-forward-search", "m.tex", "12", "m.pdf"]),
            Path::new("/w"),
        );
        assert_eq!(r.source_line, Some(12));
        assert!(r.source_file.unwrap().ends_with("m.tex"));
        assert_eq!(r.files.len(), 1);
    }

    #[test]
    fn command_splitting() {
        assert_eq!(
            split_command(r#""C:\Program Files\e.exe" -g "%f:%l""#),
            vec![r"C:\Program Files\e.exe", "-g", "%f:%l"]
        );
    }

    #[test]
    fn atomic_write_replaces_and_cleans_up() {
        let dir = std::env::temp_dir().join(format!("velinpdf-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("x.pdf");
        write_atomic(&f, b"alt").unwrap();
        write_atomic(&f, b"neu").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"neu");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
