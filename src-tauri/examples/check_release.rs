//! Read-only smoke test: exercise the installed updater without launching any installer.
use std::time::Duration;
use tauri_plugin_updater::UpdaterExt;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let current = env!("CARGO_PKG_VERSION");
    tauri::async_runtime::block_on(async {
        let normal = app.updater_builder().timeout(Duration::from_secs(30)).build()?;
        assert!(normal.check().await?.is_none(), "Unexpected newer release");
        let updater = app.updater_builder()
            .timeout(Duration::from_secs(30))
            .version_comparator(|_, release| release.version > "1.0.1".parse().unwrap())
            .build()?;
        let mut update = updater.check().await?.expect("Expected a release newer than 1.0.1");
        assert_eq!(update.version, current);
        update.timeout = Some(Duration::from_secs(120));
        let mut bytes = update.download(|_, _| {}, || {}).await?;
        update.verify(&bytes)?;
        bytes[0] ^= 1;
        assert!(update.verify(&bytes).is_err());
        println!("ViscoSquad {current}: no self-update; older version sees release; Tauri verified {} bytes and rejected changed data.", bytes.len());
        Ok::<(), Box<dyn std::error::Error>>(())
    })
}
