fn main() {
    println!("cargo:rerun-if-env-changed=ORBYN_CATALOG_URL");
    println!("cargo:rerun-if-env-changed=ORBYN_ENABLE_UPDATER");
    let windows = tauri_build::WindowsAttributes::new().window_icon_path("icons/icon.ico");
    let attrs = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attrs).expect("Error al compilar los recursos de Tauri");
}
