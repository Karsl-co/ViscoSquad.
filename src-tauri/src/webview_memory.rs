use tauri::AppHandle;
#[cfg(target_os = "windows")]
use tauri::Manager;

/// One-shot, best-effort cleanup. Only this launcher's WebView descendants are
/// trimmed; never Minecraft, other Edge windows, credentials or persistent data.
#[tauri::command]
pub async fn trim_webview_memory(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.with_webview(|webview| unsafe {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                use windows::core::w;
                if let Ok(core) = webview.controller().CoreWebView2() {
                    for method in [w!("Network.clearBrowserCache"), w!("HeapProfiler.collectGarbage")] {
                        let handler = CallDevToolsProtocolMethodCompletedHandler::create(
                            Box::new(|_, _| Ok(())),
                        );
                        let _ = core.CallDevToolsProtocolMethod(method, w!("{}"), &handler);
                    }
                }
            });
        }
        tokio::task::spawn_blocking(trim_owned_webviews).await.map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app; // Frontend releases decoders/WebGL on all platforms.
    Ok(())
}

#[cfg(target_os = "windows")]
fn trim_owned_webviews() {
    use std::collections::HashSet;
    use sysinfo::{Pid, ProcessesToUpdate, System};
    use windows::Win32::{
        Foundation::CloseHandle,
        System::{
            ProcessStatus::EmptyWorkingSet,
            Threading::{OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA},
        },
    };
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    let own = Pid::from_u32(std::process::id());
    let mut descendants = HashSet::from([own]);
    loop {
        let before = descendants.len();
        for (pid, process) in system.processes() {
            if process.parent().is_some_and(|p| descendants.contains(&p)) {
                descendants.insert(*pid);
            }
        }
        if descendants.len() == before { break; }
    }
    for pid in descendants {
        let Some(process) = system.process(pid) else { continue };
        if !process.name().to_string_lossy().eq_ignore_ascii_case("msedgewebview2.exe") { continue; }
        // SAFETY: handle is owned locally and always closed. Windows may decline
        // sandboxed processes; that is harmless and must not prevent launching.
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, false, pid.as_u32()) {
                let _ = EmptyWorkingSet(handle);
                let _ = CloseHandle(handle);
            }
        }
    }
}
