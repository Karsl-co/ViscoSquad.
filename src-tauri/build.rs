use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=ORBYN_CATALOG_URL");
    let windows = tauri_build::WindowsAttributes::new().window_icon_path("icons/icon.ico");
    let attrs = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attrs).expect("Error al compilar los recursos de Tauri");

    // `tauri-build` incrusta el manifiesto (Common Controls v6) solo en los
    // binarios. El binario de tests unitarios de la librería también enlaza
    // código de Tauri y sin manifiesto ni siquiera arranca
    // (STATUS_ENTRYPOINT_NOT_FOUND). Añadimos un recurso ligero solo con el
    // manifiesto, en idioma neutro, para todos los objetivos. Al tener un
    // idioma distinto al recurso de la app, el binario final no duplica
    // recursos.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR no definido"));
        let rc_path = out_dir.join("test-manifest.rc");
        let manifest = concat!(
            r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">"#,
            r#"<dependency><dependentAssembly>"#,
            r#"<assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" "#,
            r#"version="6.0.0.0" processorArchitecture="*" "#,
            r#"publicKeyToken="6595b64144ccf1df" language="*" />"#,
            r#"</dependentAssembly></dependency></assembly>"#
        );
        let rc = format!(
            "#pragma code_page(65001)\nLANGUAGE 0, 0\n1 24\n{{\n\"{}\"\n}}\n",
            manifest.replace('"', "\"\"")
        );
        std::fs::write(&rc_path, rc).expect("No se pudo escribir el recurso de manifiesto de tests");
        embed_resource::compile_for_everything(&rc_path, embed_resource::NONE)
            .manifest_required()
            .expect("No se pudo compilar el recurso de manifiesto de tests");
    }
}
