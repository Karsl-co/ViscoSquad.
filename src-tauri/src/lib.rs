pub mod appearance;
pub mod auth;
pub mod catalog;
pub mod content;
pub mod curseforge;
pub mod discord;
pub mod downloader;
pub mod friends;
pub mod instances;
pub mod java;
pub mod launcher;
pub mod migration;
pub mod models;
pub mod mods_manager;
pub mod performance;
pub mod screenshots;
pub mod security;
pub mod servers;
pub mod skins;
pub mod storage;
pub mod updater;
pub mod webview_memory;

use sysinfo::System;

#[tauri::command]
async fn set_webview_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
    window.set_zoom(scale.clamp(0.85, 1.3)).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn get_system_memory_gb() -> u32 {
    let mut sys = System::new();
    sys.refresh_memory();
    let total_gb = (sys.total_memory() as f64 / (1024.0 * 1024.0 * 1024.0)).floor() as u32;
    total_gb.clamp(2, 128)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let discord_state = discord::DiscordState::new();
    let discord_worker_state = discord_state.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(auth::AuthState::default())
        .manage(instances::InstanceState::default())
        .manage(launcher::LauncherState::default())
        .manage(content::ContentState::default())
        .manage(catalog::CatalogState::default())
        .manage(updater::UpdaterState::default())
        .manage(discord_state)
        .setup(move |_app| {
            discord_worker_state.spawn_worker();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            set_webview_zoom,
            content::sharing::pack_action,
            catalog::fetch_community_catalog,
            catalog::install_community_pack,
            // Apariencia remota compartida (tema, fuente, color) publicada en el catálogo
            appearance::fetch_remote_appearance,
            appearance::publish_remote_appearance,
            appearance::has_appearance_sync_token,
            appearance::save_appearance_sync_token,
            appearance::delete_appearance_sync_token,
            get_system_memory_gb,
            // Actualizaciones firmadas de ViscoSquad
            updater::check_launcher_update,
            updater::download_and_install_update,
            // Autenticación y cuentas
            auth::list_accounts,
            auth::get_active_account,
            auth::set_active_account,
            auth::create_offline_account,
            auth::remove_account,
            auth::login_microsoft_webview,
            auth::start_microsoft_device_login,
            auth::complete_microsoft_device_login,
            auth::cancel_microsoft_device_login,
            auth::refresh_account_session,
            // Gestión de instancias, iconos y portadas personalizadas (imagen / GIF / video)
            instances::list_instances,
            instances::get_instance,
            instances::create_instance,
            instances::set_instance_custom_icon,
            instances::set_instance_custom_cover,
            instances::clear_instance_custom_cover,
            instances::list_home_backgrounds,
            instances::add_home_background,
            instances::delete_home_background,
            instances::update_instance,
            instances::delete_instance,
            instances::open_instance_folder,
            // Gestor individual de mods por instancia (.jar / .jar.disabled)
            mods_manager::list_instance_mods,
            mods_manager::toggle_instance_mod,
            mods_manager::delete_instance_mod,
            mods_manager::import_local_mods,
            mods_manager::open_instance_mods_folder,
            // Contenido instalado completo por instancia (mods, texturas, shaders y data packs)
            mods_manager::list_instance_content,
            mods_manager::toggle_instance_content,
            mods_manager::delete_instance_content,
            // Perfiles de rendimiento con 1 clic y Boost de FPS
            performance::get_performance_overview,
            performance::apply_performance_profile,
            performance::clear_performance_profile,
            performance::install_fps_boost_pack,
            // Descarga verificada SHA-1 y cargadores de mods
            downloader::fetch_minecraft_versions,
            downloader::fetch_loader_versions,
            downloader::install_minecraft_instance,
            // Detección e instalación automática de Java (Eclipse Temurin)
            java::detect_java_installations,
            java::install_managed_java,
            // Rich Presence de Discord: tarjeta con logo, instancia y tiempo jugado
            discord::set_discord_presence_enabled,
            discord::get_discord_presence_enabled,
            // Ejecución de Java, logs en vivo y diagnóstico de crashes
            launcher::launch_minecraft_instance,
            launcher::stop_minecraft_instance,
            launcher::get_running_instances,
            // Gestión y subida segura de skins
            skins::import_local_skin,
            skins::import_skin_by_username,
            skins::download_default_skin,
            skins::list_saved_skins,
            skins::delete_saved_skin,
            skins::apply_skin,
            skins::get_account_local_skin,
            skins::get_account_skin,
            webview_memory::trim_webview_memory,
            // Catálogo Modrinth, selector de versión, modpacks y upgrades de loader
            content::search_modrinth,
            content::list_modrinth_versions,
            content::inspect_modrinth_project,
            content::install_modrinth_modpack,
            content::import_local_mrpack,
            content::emsp::import_emsp_modpack,
            content::install_mod_with_loader_upgrade,
            content::create_compatible_instance_and_install_mod,
            content::install_modrinth_content,
            content::hydrate_instance_covers,
            // Catálogo CurseForge, API Key en keyring, selector de versión y modpacks
            curseforge::has_curseforge_api_key,
            curseforge::save_curseforge_api_key,
            curseforge::delete_curseforge_api_key,
            curseforge::search_curseforge,
            curseforge::list_curseforge_versions,
            curseforge::inspect_curseforge_project,
            curseforge::install_curseforge_modpack,
            curseforge::install_curseforge_content,
            curseforge::install_cf_mod_with_loader_upgrade,
            curseforge::create_compatible_instance_and_install_cf_mod,
            // Ping TCP SLP y unión directa a servidores (servers.dat)
            servers::ping_minecraft_server,
            servers::add_server_to_instance,
            // Galería de capturas de pantalla por instancia
            screenshots::list_screenshots,
            screenshots::get_screenshot_full,
            screenshots::delete_screenshot,
            screenshots::open_screenshot_folder,
            screenshots::open_screenshot_file,
            screenshots::export_screenshot,
            // Análisis y limpieza real de almacenamiento en disco
            storage::get_storage_overview,
            storage::open_storage_folder,
            storage::delete_storage_items,
            // Consulta de perfiles reales de Minecraft (avatares y verificación Mojang) para Amigos
            friends::lookup_minecraft_player,
        ])
        .run(tauri::generate_context!())
        .expect("Error al iniciar ViscoSquad");
}
