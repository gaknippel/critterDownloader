mod photos;
mod update;

use tauri::command;
use tauri::Manager;
use tauri::Emitter;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::collections::{HashMap, HashSet};

struct AudioState {
    sink: Mutex<Option<rodio::Sink>>,
    stream_handle: Option<rodio::OutputStreamHandle>,
}

// running yt-dlp processes by queue id, so they can be cancelled
#[derive(Default)]
struct Downloads {
    pids: Mutex<HashMap<String, u32>>,
    cancelled: Mutex<HashSet<String>>,
}

fn kill_process_tree(pid: u32) {
    // yt-dlp spawns ffmpeg, so kill children too
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("pkill").args(["-TERM", "-P", &pid.to_string()]).output();
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).output();
    }
}

#[command]
fn cancel_download(id: String, downloads: tauri::State<'_, Downloads>) {
    let pid = downloads.pids.lock().ok().and_then(|p| p.get(&id).copied());
    if let Some(pid) = pid {
        if let Ok(mut c) = downloads.cancelled.lock() {
            c.insert(id);
        }
        kill_process_tree(pid);
    }
}

#[derive(Clone, serde::Serialize)]
struct ProgressPayload {
    id: String,
    progress: f32,
    eta: String,
    speed: String,
}


fn find_yt_dlp(app_handle: &tauri::AppHandle) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    let binary_name = "yt-dlp.exe";
    
    #[cfg(not(target_os = "windows"))]
    let binary_name = "yt-dlp";

    // 1. try updated yt-dlp in app data directory first
    if let Ok(app_data_path) = app_handle.path().app_data_dir() {
        let updated_path = app_data_path.join("binaries").join(binary_name);
        if updated_path.exists() {
            if let Some(path_str) = updated_path.to_str() {
                return Ok(path_str.to_string());
            }
        }
    }

    // 2. try bundled yt-dlp
    if let Ok(resource_path) = app_handle.path().resource_dir() {
        let bundled_path = resource_path.join("binaries").join(binary_name);
        if bundled_path.exists() {
            if let Some(path_str) = bundled_path.to_str() {
                return Ok(path_str.to_string());
            }
        }
    }
    
    // 3. try system path
    if Command::new("yt-dlp").arg("--version").output().is_ok() {
        return Ok("yt-dlp".to_string());
    }
    
    // 4. try common installation locations
    #[cfg(target_os = "windows")]
    let possible_paths = vec![
        r"C:\Program Files\yt-dlp\yt-dlp.exe",
    ];
    
    #[cfg(not(target_os = "windows"))]
    let possible_paths = vec![
        "/usr/local/bin/yt-dlp",
        "/usr/bin/yt-dlp",
    ];
    
    for path in possible_paths {
        if Command::new(path).arg("--version").output().is_ok() {
            return Ok(path.to_string());
        }
    }
    
    Err("yt-dlp not found. Please install yt-dlp.".to_string())
}

fn find_ffmpeg(app_handle: &tauri::AppHandle) -> Option<String> {
    // try bundled ffmpeg first
    if let Ok(resource_path) = app_handle.path().resource_dir() {
        #[cfg(target_os = "windows")]
        let binary_name = "ffmpeg.exe";
        
        #[cfg(not(target_os = "windows"))]
        let binary_name = "ffmpeg";
        
        let bundled_path = resource_path.join("binaries").join(binary_name);
        if bundled_path.exists() {
            if let Some(path_str) = bundled_path.to_str() {
                return Some(path_str.to_string());
            }
        }
    }
    
    // try system path
    if Command::new("ffmpeg").arg("-version").output().is_ok() {
        return Some("ffmpeg".to_string());
    }
    
    // try common installation locations
    #[cfg(target_os = "windows")]
    let possible_paths = vec![
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\ProgramData\chocolatey\bin\ffmpeg.exe",
    ];
    
    #[cfg(not(target_os = "windows"))]
    let possible_paths = vec![
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        "/opt/homebrew/bin/ffmpeg",
    ];
    
    for path in possible_paths {
        if Command::new(path).arg("-version").output().is_ok() {
            return Some(path.to_string());
        }
    }
    
    None
}

// ---- deno: JS runtime yt-dlp needs to solve YouTube challenges ----

#[cfg(target_os = "windows")]
const DENO_BINARY: &str = "deno.exe";
#[cfg(not(target_os = "windows"))]
const DENO_BINARY: &str = "deno";

fn deno_asset() -> Result<&'static str, String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Ok("deno-x86_64-pc-windows-msvc.zip"),
        ("windows", "aarch64") => Ok("deno-aarch64-pc-windows-msvc.zip"),
        ("macos", "aarch64") => Ok("deno-aarch64-apple-darwin.zip"),
        ("macos", "x86_64") => Ok("deno-x86_64-apple-darwin.zip"),
        ("linux", "x86_64") => Ok("deno-x86_64-unknown-linux-gnu.zip"),
        ("linux", "aarch64") => Ok("deno-aarch64-unknown-linux-gnu.zip"),
        (os, arch) => Err(format!("No deno build for {} {}", os, arch)),
    }
}

// app-managed deno, kept next to the updatable yt-dlp
fn managed_deno_path(app_handle: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app_handle.path().app_data_dir().ok().map(|d| d.join("binaries").join(DENO_BINARY))
}

fn existing_deno(app_handle: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    managed_deno_path(app_handle).filter(|p| p.exists())
}

fn quiet_command(path: &std::path::Path) -> Command {
    let mut cmd = Command::new(path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn deno_version_of(path: &std::path::Path) -> Option<String> {
    let output = quiet_command(path).arg("--version").output().ok()?;
    // first line: "deno 2.9.9 (stable, ...)"
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .map(str::to_string)
}

#[derive(serde::Serialize)]
struct DenoStatus {
    version: String,
    installed: bool, // freshly downloaded
    updated: bool,
}

#[command]
async fn deno_version(app_handle: tauri::AppHandle) -> Option<String> {
    let path = existing_deno(&app_handle)?;
    tokio::task::spawn_blocking(move || deno_version_of(&path)).await.ok().flatten()
}

#[command]
async fn ensure_deno(app_handle: tauri::AppHandle) -> Result<DenoStatus, String> {
    let path = managed_deno_path(&app_handle).ok_or("Failed to get app data directory")?;

    if path.exists() {
        // deno updates itself from its github releases
        let p = path.clone();
        return tokio::task::spawn_blocking(move || {
            let output = quiet_command(&p)
                .arg("upgrade")
                .env("NO_COLOR", "1")
                .output()
                .map_err(|e| format!("Failed to run deno upgrade: {}", e))?;
            let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
            if !output.status.success() {
                return Err(text.trim().to_string());
            }
            Ok(DenoStatus {
                version: deno_version_of(&p).unwrap_or_default(),
                installed: false,
                updated: text.contains("Upgraded successfully"),
            })
        })
        .await
        .map_err(|e| format!("Task failed: {}", e))?;
    }

    // first run: download the official release zip from github
    let url = format!("https://github.com/denoland/deno/releases/latest/download/{}", deno_asset()?);
    let bytes = tauri_plugin_http::reqwest::get(&url)
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Failed to download deno: {}", e))?
        .bytes()
        .await
        .map_err(|e| format!("Failed to download deno: {}", e))?;

    tokio::task::spawn_blocking(move || {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create binaries directory: {}", e))?;
        }
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
            .map_err(|e| format!("Bad deno archive: {}", e))?;
        let mut entry = archive.by_name(DENO_BINARY).map_err(|e| format!("Bad deno archive: {}", e))?;
        // write to a temp file first so a half-download never looks like a real deno
        let tmp = path.with_extension("download");
        let mut out = std::fs::File::create(&tmp).map_err(|e| format!("Failed to write deno: {}", e))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| format!("Failed to write deno: {}", e))?;
        drop(out);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))
                .map_err(|e| format!("Failed to make deno executable: {}", e))?;
        }
        std::fs::rename(&tmp, &path).map_err(|e| format!("Failed to install deno: {}", e))?;
        Ok(DenoStatus { version: deno_version_of(&path).unwrap_or_default(), installed: true, updated: false })
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[command]
async fn download_video(
    app_handle: tauri::AppHandle,
    id: String,
    url: String, 
    format: String, 
    download_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
    file_type: Option<String>,
    video_only: Option<bool>
) -> Result<String, String> {
    let yt_dlp_path = find_yt_dlp(&app_handle)?;
    let ffmpeg_path = find_ffmpeg(&app_handle);
    let deno_path = existing_deno(&app_handle);

    // allowlist: this value is passed straight to yt-dlp
    const VIDEO_TYPES: [&str; 3] = ["mp4", "mkv", "webm"];
    const AUDIO_TYPES: [&str; 5] = ["mp3", "m4a", "opus", "flac", "wav"];
    let requested = file_type.unwrap_or_default();
    let audio_type = if AUDIO_TYPES.contains(&requested.as_str()) { requested.clone() } else { "mp3".to_string() };
    let video_type = if VIDEO_TYPES.contains(&requested.as_str()) { requested } else { "mp4".to_string() };
    
    let output_template = if let Some(path) = download_path {
        format!("{}/%(title)s.%(ext)s", path)
    } else {
        "~/Downloads/%(title)s.%(ext)s".to_string()
    };
    
    // returns (output, final file path, was cancelled)
    let result = tokio::task::spawn_blocking(move || -> Result<(std::process::Output, String, bool), String> {
        let mut cmd = Command::new(&yt_dlp_path);
        
        // hide annoying console window on windows
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        
        // redirect output
        // --print after_move:filepath puts the final path on its own line at the end;
        // --print implies --quiet, so --progress keeps the progress lines coming
        cmd.stdout(Stdio::piped())
           .stderr(Stdio::piped())
           .arg("--newline")
           .arg("--progress")
           .arg("--print").arg("after_move:filepath")
           // without this, windows prints the path in the old console code page: accents/emoji/"：" come out
           // garbled and the saved path points at a file that doesn't exist
           .arg("--encoding").arg("utf-8")
           // any site is allowed, so never expand a pasted playlist/profile
           .arg("--playlist-items").arg("1");
        if let Some(ref deno) = deno_path {
            cmd.arg("--js-runtimes").arg(format!("deno:{}", deno.display()));
        }
        
        if format.starts_with("audio") {
            cmd.arg("-x")
               .arg("--audio-format").arg(&audio_type);
            
            if format.contains('-') {
                if let Some(quality) = format.split('-').nth(1) {
                    cmd.arg("--audio-quality").arg(quality.to_uppercase());
                }
            }

            // Add ffmpeg location if found
            if let Some(ref ffmpeg) = ffmpeg_path {
                cmd.arg("--ffmpeg-location").arg(ffmpeg);
            }

            if let Some(ref path) = cookies_file {
                if !path.is_empty() {
                    cmd.arg("--cookies").arg(path);
                }
            } else if let Some(ref browser) = cookies_browser {
                if !browser.is_empty() && browser != "none" {
                    cmd.arg("--cookies-from-browser").arg(browser);
                }
            }

            cmd.arg("-o").arg(&output_template)
               .arg(&url);
        } else {
            let has_format_id = format != "video" && !format.is_empty();

            if video_only.unwrap_or(false) {
                // single video stream, no merge; remux into the chosen container
                let spec = if has_format_id {
                    format.clone()
                } else {
                    match video_type.as_str() {
                        "mp4" => "bestvideo[ext=mp4]/bestvideo".to_string(),
                        "webm" => "bestvideo[ext=webm]/bestvideo".to_string(),
                        _ => "bestvideo".to_string(),
                    }
                };
                cmd.arg("-f").arg(spec)
                   .arg("--remux-video").arg(&video_type);
            } else {
                if has_format_id {
                    cmd.arg("-f").arg(format!("{}+bestaudio/{}", format, format));
                } else if video_type == "mp4" {
                    cmd.arg("-f").arg("bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best");
                } else if video_type == "webm" {
                    cmd.arg("-f").arg("bestvideo[ext=webm]+bestaudio/bestvideo+bestaudio/best");
                } else {
                    cmd.arg("-f").arg("bestvideo+bestaudio/best");
                }
                cmd.arg("--merge-output-format").arg(&video_type);

                // re-encode audio to a codec the container accepts (mkv takes anything)
                match video_type.as_str() {
                    "mp4" => { cmd.arg("--postprocessor-args").arg("Merger:-c:a aac"); }
                    "webm" => { cmd.arg("--postprocessor-args").arg("Merger:-c:a libopus"); }
                    _ => {}
                }
            }
            
            // add ffmpeg location if found
            if let Some(ffmpeg) = ffmpeg_path {
                cmd.arg("--ffmpeg-location").arg(&ffmpeg);
            }
            
            if let Some(ref path) = cookies_file {
                if !path.is_empty() {
                    cmd.arg("--cookies").arg(path);
                }
            } else if let Some(ref browser) = cookies_browser {
                if !browser.is_empty() && browser != "none" {
                    cmd.arg("--cookies-from-browser").arg(browser);
                }
            }
            
            cmd.arg("-o").arg(&output_template)
               .arg(&url);
        }
        
        let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn yt-dlp: {}", e))?;
        let downloads = app_handle.state::<Downloads>();
        if let Ok(mut pids) = downloads.pids.lock() {
            pids.insert(id.clone(), child.id());
        }
        let mut file_path = String::new();
        
        if let Some(stdout) = child.stdout.take() {
            let reader = std::io::BufReader::new(stdout);
            use std::io::BufRead;
            for line_res in reader.lines() {
                if let Ok(line) = line_res {
                    if !line.starts_with('[') && !line.trim().is_empty() {
                        file_path = line.trim().to_string();
                    }
                    if line.starts_with("[download]") {
                        if let Some(percent_idx) = line.find('%') {
                            let start_idx = "[download]".len();
                            let percent_str = &line[start_idx..percent_idx].trim();
                            if let Ok(percent) = percent_str.parse::<f32>() {
                                let speed = if let Some(at_idx) = line.find(" at ") {
                                    if let Some(eta_idx) = line.find(" ETA ") {
                                        line[at_idx + 4..eta_idx].trim().to_string()
                                    } else {
                                        "".to_string()
                                    }
                                } else {
                                    "".to_string()
                                };

                                let eta = if let Some(eta_idx) = line.find(" ETA ") {
                                    line[eta_idx + 5..].trim().to_string()
                                } else {
                                    "".to_string()
                                };

                                app_handle.emit("download-progress", ProgressPayload {
                                    id: id.clone(),
                                    progress: percent,
                                    eta,
                                    speed,
                                }).ok();
                            }
                        }
                    }
                }
            }
        }
        
        let output = child.wait_with_output().map_err(|e| format!("Failed to wait for yt-dlp: {}", e));
        if let Ok(mut pids) = downloads.pids.lock() {
            pids.remove(&id);
        }
        let cancelled = downloads.cancelled.lock().map(|mut c| c.remove(&id)).unwrap_or(false);
        Ok((output?, file_path, cancelled))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?;

    match result {
        Ok((_, _, true)) => Err("cancelled".to_string()),
        Ok((output, file_path, false)) => {
            if output.status.success() {
                Ok(file_path)
            } else {
                let error = String::from_utf8_lossy(&output.stderr).to_string();
                if error.contains("ffmpeg") || error.contains("Postprocessing") {
                    Err("FFmpeg not found. Please install FFmpeg to merge video/audio streams.".to_string())
                } else {
                    Err(error)
                }
            }
        }
        Err(e) => Err(format!("Failed to execute yt-dlp: {}", e)),
    }
}

#[derive(serde::Serialize)]
struct YtDlpUpdate {
    version: String,
    updated: bool,
}

fn ytdlp_version_of(path: &str) -> Option<String> {
    let mut cmd = Command::new(path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.arg("--version").output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[command]
async fn ytdlp_version(app_handle: tauri::AppHandle) -> Result<String, String> {
    let path = find_yt_dlp(&app_handle)?;
    tokio::task::spawn_blocking(move || ytdlp_version_of(&path))
        .await
        .map_err(|e| format!("Task failed: {}", e))?
        .ok_or_else(|| "Failed to read yt-dlp version".to_string())
}

#[command]
async fn update_ytdlp(app_handle: tauri::AppHandle, channel: Option<String>) -> Result<YtDlpUpdate, String> 
{
    #[cfg(target_os = "windows")]
    let binary_name = "yt-dlp.exe";
    #[cfg(not(target_os = "windows"))]
    let binary_name = "yt-dlp";

    // get path for data directory
    let app_data_path = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?;
    let binaries_dir = app_data_path.join("binaries");
    let target_path = binaries_dir.join(binary_name);

    // if not in data, it's in bundle
    if !target_path.exists() {
        // binary dir exists
        std::fs::create_dir_all(&binaries_dir)
            .map_err(|e| format!("Failed to create binaries directory: {}", e))?;

        // find the current executable (bundled or system) to copy
        let current_path_str = find_yt_dlp(&app_handle)?;
        let current_path = std::path::Path::new(&current_path_str);

        if current_path.exists() {
            std::fs::copy(current_path, &target_path)
                .map_err(|e| format!("Failed to copy yt-dlp to app data directory: {}", e))?;
        } else {
            // ff find_yt_dlp returned "yt-dlp" (system command) or similar, look specifically for the bundled one
            let mut copied = false;
            if let Ok(resource_path) = app_handle.path().resource_dir() {
                let bundled_path = resource_path.join("binaries").join(binary_name);
                if bundled_path.exists() {
                    std::fs::copy(&bundled_path, &target_path)
                        .map_err(|e| format!("Failed to copy bundled yt-dlp to app data directory: {}", e))?;
                    copied = true;
                }
            }
            if !copied {
                return Err("No local yt-dlp binary found to update. System-wide installations must be updated manually.".to_string());
            }
        }
    }

    // allowlist: "stable" or "nightly" (default; YouTube fixes land there first)
    let channel = if channel.as_deref() == Some("stable") { "stable" } else { "nightly" };

    // now run the update command on the binary in the app data directory
    let result = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&target_path);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd.arg("--update-to").arg(channel).output();
        let version = target_path.to_str().and_then(ytdlp_version_of);
        (output, version)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?;

    match result {
        (Ok(output), version) => {
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).to_string();

            if output.status.success() {
                Ok(YtDlpUpdate {
                    version: version.unwrap_or_default(),
                    updated: stdout.contains("Updated yt-dlp to"),
                })
            } else {
                let err_msg = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else if !stdout.trim().is_empty() {
                    stdout.trim().to_string()
                } else {
                    "Unknown error occurred during update".to_string()
                };
                Err(err_msg)
            }
        }
        (Err(e), _) => Err(format!("Failed to update yt-dlp: {}", e)),
    }
}

#[command]
async fn get_video_info(
    app_handle: tauri::AppHandle, 
    url: String,
    cookies_browser: Option<String>,
    cookies_file: Option<String>
) -> Result<String, String> {
    let yt_dlp_path = find_yt_dlp(&app_handle)?;
    let deno_path = existing_deno(&app_handle);
    
    let result = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&yt_dlp_path);
        
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        if let Some(ref deno) = deno_path {
            cmd.arg("--js-runtimes").arg(format!("deno:{}", deno.display()));
        }
        
        if let Some(ref path) = cookies_file {
            if !path.is_empty() {
                cmd.arg("--cookies").arg(path);
            }
        } else if let Some(ref browser) = cookies_browser {
            if !browser.is_empty() && browser != "none" {
                cmd.arg("--cookies-from-browser").arg(browser);
            }
        }
        
        cmd.arg("-j")
           .arg("--playlist-items").arg("1")
           .arg(&url)
           .output()
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?;

    match result {
        Ok(output) => {
            if output.status.success() {
                Ok(String::from_utf8_lossy(&output.stdout).to_string())
            } else {
                Err(String::from_utf8_lossy(&output.stderr).to_string())
            }
        }
        Err(e) => Err(format!("Failed to execute yt-dlp: {}", e)),
    }
}

#[command]
async fn play_sound(
    audio_state: tauri::State<'_, AudioState>,
    sound_path: Option<String>,
    volume: Option<f32>
) -> Result<(), String> {
    let inner = audio_state.inner();
    let stream_handle = match &inner.stream_handle {
        Some(h) => h.clone(),
        None => return Err("No audio output device available".to_string()),
    };

    // Stop any currently playing sound first
    if let Ok(mut guard) = inner.sink.lock() {
        if let Some(sink) = guard.take() {
            sink.stop();
        }
    }

    let result = tokio::task::spawn_blocking(move || -> Result<rodio::Sink, String> {
        let sink = match rodio::Sink::try_new(&stream_handle) {
            Ok(val) => val,
            Err(e) => return Err(format!("Failed to create audio sink: {}", e)),
        };

        if let Some(vol) = volume {
            sink.set_volume(vol);
        } else {
            sink.set_volume(0.5);
        }

        if let Some(path) = sound_path {
            if !path.is_empty() && path != "default" {
                let file = std::fs::File::open(&path)
                    .map_err(|e| format!("Failed to open custom sound file: {}", e))?;
                let source = rodio::Decoder::new(std::io::BufReader::new(file))
                    .map_err(|e| format!("Failed to decode custom sound file: {}", e))?;
                sink.append(source);
                return Ok(sink);
            }
        }

        // Default sound: embed the mp3 file
        let default_sound_bytes = include_bytes!("../../src/assets/downloadComplete.mp3");
        let cursor = std::io::Cursor::new(default_sound_bytes);
        let source = rodio::Decoder::new(cursor)
            .map_err(|e| format!("Failed to decode default sound file: {}", e))?;
        sink.append(source);
        Ok(sink)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?;

    match result {
        Ok(sink) => {
            if let Ok(mut guard) = inner.sink.lock() {
                *guard = Some(sink);
            }
            Ok(())
        }
        Err(e) => Err(e),
    }
}

#[command]
fn stop_sound(audio_state: tauri::State<'_, AudioState>) {
    let inner = audio_state.inner();
    if let Ok(mut guard) = inner.sink.lock() {
        if let Some(sink) = guard.take() {
            sink.stop();
        }
    }
}

#[command]
async fn check_update(app: tauri::AppHandle, pending: tauri::State<'_, update::Pending>) -> Result<Option<update::UpdateInfo>, String> {
    update::check(&app, &pending).await
}

#[command]
async fn install_update(app: tauri::AppHandle, pending: tauri::State<'_, update::Pending>) -> Result<(), String> {
    update::install(&app, &pending).await
}

// ---- audio editor: hand a file to the webview (it decodes/plays/analyzes), and cut + re-level it with ffmpeg ----

const EDITABLE_AUDIO: [&str; 7] = ["mp3", "m4a", "aac", "opus", "ogg", "flac", "wav"];
// shortcut: the webview decodes the whole file into memory (~10x the file size); fine for sfx and songs, not hour-long mixes
const MAX_AUDIO_BYTES: u64 = 200 * 1024 * 1024;

fn audio_ext(path: &std::path::Path) -> Result<String, String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if EDITABLE_AUDIO.contains(&ext.as_str()) { Ok(ext) } else { Err(format!("Not an audio file the editor supports: .{}", ext)) }
}

// "name (edit).mp3", then "name (edit) (2).mp3", ... next to the input, never overwriting anything (suffix may be empty)
fn unique_output(input: &std::path::Path, suffix: &str, ext: &str) -> Result<std::path::PathBuf, String> {
    let dir = input.parent().ok_or("Invalid file path.")?;
    let stem = input.file_stem().and_then(|s| s.to_str()).ok_or("Invalid file name.")?;
    let base = if suffix.is_empty() { stem.to_string() } else { format!("{} {}", stem, suffix) };
    let mut output = dir.join(format!("{}.{}", base, ext));
    let mut n = 2;
    while output.exists() {
        output = dir.join(format!("{} ({}).{}", base, n, ext));
        n += 1;
    }
    Ok(output)
}

#[command]
async fn read_audio_file(path: String) -> Result<tauri::ipc::Response, String> {
    let path = std::path::PathBuf::from(path);
    audio_ext(&path)?;
    let size = std::fs::metadata(&path).map_err(|e| format!("Can't open file: {}", e))?.len();
    if size > MAX_AUDIO_BYTES {
        return Err("That file is too big for the editor (over 200 MB).".to_string());
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| format!("Can't read file: {}", e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[command]
async fn export_audio(
    app_handle: tauri::AppHandle,
    input: String,
    start: f64,
    end: f64,
    gain_db: f64,
    suffix: String,
) -> Result<String, String> {
    let input = std::path::PathBuf::from(input);
    let ext = audio_ext(&input)?;
    if !(start.is_finite() && end.is_finite() && gain_db.is_finite()) || start < 0.0 || end <= start {
        return Err("Invalid selection.".to_string());
    }
    if suffix.is_empty() || suffix.contains(['/', '\\', ':']) || suffix.contains("..") {
        return Err("Invalid file name.".to_string());
    }
    let ffmpeg = find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    let out = unique_output(&input, &suffix, &ext)?;
    tokio::task::spawn_blocking(move || {
        let mut cmd = quiet_command(std::path::Path::new(&ffmpeg));
        cmd.arg("-n")
            .arg("-ss").arg(format!("{:.3}", start))
            .arg("-to").arg(format!("{:.3}", end))
            .arg("-i").arg(&input)
            .arg("-vn")
            .arg("-af").arg(format!("volume={:.2}dB", gain_db));
        // keep quality high when re-encoding lossy formats
        match ext.as_str() {
            "mp3" => { cmd.args(["-c:a", "libmp3lame", "-b:a", "320k"]); }
            "m4a" | "aac" => { cmd.args(["-c:a", "aac", "-b:a", "256k"]); }
            "opus" => { cmd.args(["-c:a", "libopus", "-b:a", "192k"]); }
            "ogg" => { cmd.args(["-c:a", "libvorbis", "-q:a", "6"]); }
            _ => {} // flac / wav: lossless defaults
        }
        let result = cmd.arg(&out).output().map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
        if result.status.success() {
            Ok(out.to_string_lossy().to_string())
        } else {
            let err = String::from_utf8_lossy(&result.stderr);
            Err(err.lines().last().unwrap_or("ffmpeg failed").to_string())
        }
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

// ---- video editor: the webview streams the file itself (asset protocol), ffmpeg cuts out the chosen part ----

const EDITABLE_VIDEO: [&str; 4] = ["mp4", "mkv", "webm", "mov"];

fn video_path(path: &str) -> Result<std::path::PathBuf, String> {
    let path = std::path::PathBuf::from(path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if EDITABLE_VIDEO.contains(&ext.as_str()) { Ok(path) } else { Err(format!("Not a video file the editor supports: .{}", ext)) }
}

// lets the webview read just this one file, rather than giving the asset protocol the whole disk
#[command]
fn open_video(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = video_path(&path)?;
    if !path.is_file() {
        return Err("Can't find that file. It may have been moved or deleted.".to_string());
    }
    app_handle.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())
}

// small snapshots of the video's keyframes, shown while scrubbing: an exact seek has to decode from the last keyframe,
// too slow to keep up with a drag. Only keyframes are decoded, so this takes seconds even for long videos.
// Returns (time, image path) pairs, sorted by time.
#[command]
async fn video_previews(app_handle: tauri::AppHandle, path: String) -> Result<Vec<(f64, String)>, String> {
    let input = video_path(&path)?;
    let ffmpeg = find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    // one folder per call; the previous video's snapshots go (best effort: files ffmpeg still has open stay until next time)
    let root = std::env::temp_dir().join("critterDownloader-previews");
    if let Ok(old) = std::fs::read_dir(&root) {
        for entry in old.flatten() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = root.join(stamp.to_string());
    std::fs::create_dir_all(&dir).map_err(|e| format!("Can't make a temp folder: {}", e))?;
    app_handle.asset_protocol_scope().allow_directory(&dir, false).map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        let result = quiet_command(std::path::Path::new(&ffmpeg))
            .args(["-hide_banner", "-nostats", "-skip_frame", "nokey", "-discard", "nokey"])
            .arg("-i").arg(&input)
            // keyframes at least 2s apart, 320px wide; showinfo logs each one's time, in output order
            .args(["-an", "-sn", "-vf", r"select=key*(isnan(prev_selected_t)+gte(t-prev_selected_t\,2)),scale=320:-2,showinfo"])
            .args(["-fps_mode", "vfr", "-q:v", "6"])
            .arg(dir.join("%d.jpg"))
            .output()
            .map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
        if !result.status.success() {
            return Err("Couldn't make scrubbing previews.".to_string());
        }
        let log = String::from_utf8_lossy(&result.stderr);
        Ok(log
            .lines()
            .filter_map(|l| l.split("pts_time:").nth(1)?.split_whitespace().next()?.parse::<f64>().ok())
            .enumerate()
            .map(|(i, t)| (t, dir.join(format!("{}.jpg", i + 1)).to_string_lossy().to_string()))
            .filter(|(_, p)| std::path::Path::new(p).is_file())
            .collect())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[command]
async fn export_video(
    app_handle: tauri::AppHandle,
    input: String,
    start: f64,
    end: f64,
    format: String,
    suffix: String,
) -> Result<String, String> {
    let input = video_path(&input)?;
    if !(start.is_finite() && end.is_finite()) || start < 0.0 || end <= start {
        return Err("Invalid selection.".to_string());
    }
    if suffix.contains(['/', '\\', ':']) || suffix.contains("..") {
        return Err("Invalid file name.".to_string());
    }
    let codecs: &[&str] = match format.as_str() {
        "mp4" => &["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
        // for websites: AV1 + Opus came out at 40-65% of a good mp4's size with no visible loss in testing, and
        // encodes faster than VP9. Plays in Chrome, Edge and Firefox; Safari only on newer Apple hardware.
        "webm" => &["-c:v", "libsvtav1", "-preset", "6", "-crf", "38", "-c:a", "libopus", "-b:a", "128k"],
        _ => return Err("Unknown format.".to_string()),
    };
    let ffmpeg = find_ffmpeg(&app_handle).ok_or("FFmpeg not found.")?;
    let out = unique_output(&input, &suffix, &format)?;

    tokio::task::spawn_blocking(move || {
        use std::io::BufRead;
        // re-encoded rather than stream-copied, so the cut lands on the exact frame instead of the nearest keyframe
        let mut child = quiet_command(std::path::Path::new(&ffmpeg))
            .env("SVT_LOG", "1") // the AV1 encoder prints a banner to stderr otherwise, burying ffmpeg's error
            .args(["-n", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1"])
            .arg("-ss").arg(format!("{:.3}", start))
            .arg("-to").arg(format!("{:.3}", end))
            .arg("-i").arg(&input)
            .args(["-map", "0:v:0", "-map", "0:a:0?"]) // first video + audio if any (video-only downloads have none)
            .args(codecs)
            .args(["-pix_fmt", "yuv420p"]) // 8-bit, which every player handles
            .arg(&out)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
        let length = end - start;
        for line in std::io::BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
                let _ = app_handle.emit("video-export-progress", (us / 1e6 / length).clamp(0.0, 1.0));
            }
        }
        let result = child.wait_with_output().map_err(|e| format!("Failed to run ffmpeg: {}", e))?;
        if result.status.success() {
            Ok(out.to_string_lossy().to_string())
        } else {
            let _ = std::fs::remove_file(&out); // don't leave a half-written clip behind
            let err = String::from_utf8_lossy(&result.stderr);
            Err(err.lines().last().unwrap_or("ffmpeg failed").to_string())
        }
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let (stream, stream_handle) = match rodio::OutputStream::try_default() {
        Ok((s, h)) => (Some(s), Some(h)),
        Err(_) => (None, None),
    };

    let audio_state = AudioState {
        sink: Mutex::new(None),
        stream_handle,
    };

    tauri::Builder::default()
        // saves/restores window position, size and maximized state between launches
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(audio_state)
        .manage(Downloads::default())
        .manage(update::Pending::default())
        .invoke_handler(tauri::generate_handler![check_update, install_update, read_audio_file, export_audio, open_video, video_previews, export_video, photos::convert_photos, photos::photo_preview, photos::photo_info, download_video, cancel_download, update_ytdlp, ytdlp_version, deno_version, ensure_deno, get_video_info, play_sound, stop_sound])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");

    // Explicitly drop stream on exit to keep it alive for the duration of run()
    drop(stream);
}