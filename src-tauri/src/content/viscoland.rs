use super::*;
use crate::curseforge;
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{self, Ed25519KeyPair, KeyPair};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const PUBLIC: &str = "7e8e386e18f6b76280f15ebc71cd3d45adc8cd47d047655a2b0f184cc839c8cd";
const RAW:&str="https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/viscoland-live.json";
const API:&str="https://api.github.com/repos/Posho07208/RustCraft-Catalog/contents/catalog/viscoland-live.json";
pub(super) const STATE: &str = "visco-community.json";
const HOSTS: &[&str] = &[
    "cdn.modrinth.com",
    "edge.forgecdn.net",
    "mediafilez.forgecdn.net",
    "media.forgecdn.net",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Release {
    pack: String,
    revision: u64,
    mods: Mods,
}
#[derive(Serialize, Deserialize)]
struct Signed {
    data: String,
    signature: String,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Link {
    id: String,
    owner: bool,
    pub(super) auto: bool,
    release: Release,
    updated: i64,
    personal: HashSet<String>,
}

fn personal(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["essential", "enchantingplus", "enchanting-plus"]
        .iter()
        .any(|prefix| {
            lower
                .strip_prefix(prefix)
                .is_some_and(|s| s == ".jar" || s.starts_with(['-', '_', ' ']))
        })
}

// CurseForge uses MurmurHash2 with seed 1 after stripping whitespace.
fn fingerprint(bytes: &[u8]) -> u32 {
    let clean: Vec<_> = bytes
        .iter()
        .copied()
        .filter(|b| !matches!(b, 9 | 10 | 13 | 32))
        .collect();
    let m = 0x5bd1e995u32;
    let mut h = 1 ^ clean.len() as u32;
    let mut chunks = clean.chunks_exact(4);
    for chunk in &mut chunks {
        let k = u32::from_le_bytes(chunk.try_into().unwrap()).wrapping_mul(m);
        h = h.wrapping_mul(m) ^ (k ^ (k >> 24)).wrapping_mul(m);
    }
    for (i, &b) in chunks.remainder().iter().enumerate() {
        h ^= (b as u32) << (i * 8);
    }
    if !chunks.remainder().is_empty() {
        h = h.wrapping_mul(m);
    }
    h = (h ^ (h >> 13)).wrapping_mul(m);
    h ^ (h >> 15)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Artifact {
    hash: String,
    url: String,
}
type Mods = BTreeMap<String, Artifact>;

fn valid_name(name: &str) -> Result<(), String> {
    if !name.to_ascii_lowercase().ends_with(".jar")
        || name.contains(['/', '\\', ':'])
        || name.trim() != name
        || name.len() > 220
    {
        return Err(format!("Nombre de mod inválido: {name}"));
    }
    safe_relative_path(name)?;
    Ok(())
}

async fn scan(dir: &Path, previous: &Mods) -> Result<Mods, String> {
    let mut mods = Mods::new();
    let mut unknown = Vec::new();
    let folder = dir.join("mods");
    check_link(&folder)?;
    let mut entries = fs::read_dir(folder).await.map_err(|e| e.to_string())?;
    while let Some(e) = entries.next_entry().await.map_err(|e| e.to_string())? {
        let name = e
            .file_name()
            .into_string()
            .map_err(|_| "Nombre de mod inválido")?;
        if !name.to_ascii_lowercase().ends_with(".jar") || personal(&name) {
            continue;
        }
        valid_name(&name)?;
        check_link(&e.path())?;
        let meta = e.metadata().await.map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES as u64 {
            return Err(format!("Mod inválido: {name}"));
        }
        let bytes = fs::read(e.path()).await.map_err(|e| e.to_string())?;
        let hash = sha256_hex(&bytes);
        if let Some(old) = previous.values().find(|v| v.hash == hash) {
            mods.insert(name, old.clone());
        } else {
            unknown.push((
                name,
                hash,
                hex::encode(sha1::Sha1::digest(&bytes)),
                fingerprint(&bytes),
            ));
        }
    }
    if !unknown.is_empty() {
        let client = hardened_http_client(60)?;
        let urls = curseforge::match_viscoland_mods(&client, unknown.iter().map(|u| u.3).collect())
            .await
            .unwrap_or_default();
        for (name, hash, sha1, _) in unknown {
            let url = if let Some(url) = urls.get(&sha1) {
                url.clone()
            } else {
                let response = fetch_bytes_limited(
                    &client,
                    &format!("{MODRINTH_API}/version_file/{sha1}?algorithm=sha1"),
                    &["api.modrinth.com"],
                    MAX_JSON_BYTES,
                )
                .await
                .map_err(|e| {
                    format!("No se pudo identificar {name}: {e}. Publicación cancelada.")
                })?;
                let v: Value = serde_json::from_slice(&response)
                    .map_err(|_| format!("No se pudo identificar {name}"))?;
                v["files"]
                    .as_array()
                    .and_then(|files| files.iter().find(|f| f["hashes"]["sha1"] == sha1))
                    .and_then(|f| f["url"].as_str())
                    .ok_or_else(|| {
                        format!("Sin descarga verificada para {name}. No se publicó ningún cambio.")
                    })?
                    .to_owned()
            };
            mods.insert(name, Artifact { hash, url });
        }
    }
    if mods.is_empty() {
        return Err("No se puede publicar una carpeta de mods vacía".into());
    }
    Ok(mods)
}

fn check_link(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if sharing::linked(&meta) {
        return Err("Enlace no permitido en Viscoland".into());
    }
    Ok(())
}

fn validate(r: &Release) -> Result<(), String> {
    if r.pack != "visco-2" || r.revision == 0 || r.mods.is_empty() || r.mods.len() > 1000 {
        return Err("Versión de Viscoland inválida".into());
    }
    let mut names = HashSet::new();
    for (name, file) in &r.mods {
        valid_name(name)?;
        if personal(name)
            || !names.insert(name.to_ascii_lowercase())
            || file.hash.len() != 64
            || hex::decode(&file.hash).is_err()
        {
            return Err(format!("Mod inválido: {name}"));
        }
        validate_https_url(&file.url, HOSTS)?;
    }
    Ok(())
}

fn verify(bytes: &[u8]) -> Result<Release, String> {
    let signed: Signed =
        serde_json::from_slice(bytes).map_err(|_| "Manifiesto de Viscoland inválido")?;
    signature::UnparsedPublicKey::new(&signature::ED25519, hex::decode(PUBLIC).unwrap())
        .verify(
            signed.data.as_bytes(),
            &hex::decode(signed.signature).map_err(|_| "Firma inválida")?,
        )
        .map_err(|_| "Firma de Viscoland incorrecta")?;
    let r = serde_json::from_str(&signed.data).map_err(|_| "Versión ilegible")?;
    validate(&r)?;
    Ok(r)
}

fn sign(release: &Release) -> Result<Vec<u8>, String> {
    validate(release)?;
    let key = keyring::Entry::new("com.viscosquad.launcher", "viscoland-owner-v1")
        .map_err(|e| e.to_string())?
        .get_password()
        .map_err(|_| "Falta la clave de publicación de Viscoland")?;
    let pair = Ed25519KeyPair::from_pkcs8(&hex::decode(key).map_err(|_| "Clave inválida")?)
        .map_err(|_| "Clave inválida")?;
    if hex::encode(pair.public_key()) != PUBLIC {
        return Err("Equipo no autorizado".into());
    }
    let data = serde_json::to_string(release).map_err(|e| e.to_string())?;
    let signature = hex::encode(pair.sign(data.as_bytes()));
    serde_json::to_vec(&Signed { data, signature }).map_err(|e| e.to_string())
}

async fn download(client: &reqwest::Client, file: &Artifact) -> Result<Vec<u8>, String> {
    let url = validate_https_url(&file.url, HOSTS)?;
    let bytes = if url.host_str() == Some("cdn.modrinth.com") {
        fetch_bytes_limited(client, &file.url, HOSTS, MAX_FILE_BYTES).await?
    } else {
        curseforge::download_cf_cdn_bytes(client, &file.url).await?
    };
    if sha256_hex(&bytes) != file.hash {
        return Err("SHA-256 incorrecto".into());
    }
    Ok(bytes)
}

async fn transfer(mods: &Mods, folder: Option<&Path>) -> Result<(), String> {
    use futures_util::{stream, StreamExt, TryStreamExt};
    let client = hardened_http_client(120)?;
    let folder = folder.map(Path::to_path_buf);
    stream::iter(mods.clone().into_iter().map(move |(name, file)| {
        let client = client.clone();
        let folder = folder.clone();
        async move {
            let bytes = download(&client, &file)
                .await
                .map_err(|e| format!("{name}: {e}"))?;
            if let Some(dir) = folder {
                atomic_write_bytes(&dir.join(name), &bytes).await?;
            }
            Ok::<_, String>(())
        }
    }))
    .buffer_unordered(5)
    .try_collect::<Vec<_>>()
    .await?;
    Ok(())
}

fn base() -> Result<Release, String> {
    verify(include_bytes!("viscoland-base.json"))
}

impl Link {
    fn new(id: &str, owner: bool, release: Release) -> Self {
        Self {
            id: id.to_owned(),
            owner,
            auto: true,
            release,
            updated: Utc::now().timestamp_millis(),
            personal: HashSet::new(),
        }
    }
    pub(super) fn status(&self) -> Value {
        json!({"community":true,"owner":self.owner,"source":"Viscoland · ViscoSquad","publisher":null,
            "auto":self.auto,"updated":self.updated,"revision":self.release.revision})
    }
    async fn save(&self, dir: &Path) -> Result<(), String> {
        atomic_write_bytes(
            &dir.join(STATE),
            &serde_json::to_vec(self).map_err(|e| e.to_string())?,
        )
        .await
    }
}

pub(super) async fn read_link(dir: &Path, id: &str) -> Result<Option<Link>, String> {
    let bytes = match fs::read(dir.join(STATE)).await {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let link: Link = serde_json::from_slice(&bytes).map_err(|_| "Vínculo de Viscoland dañado")?;
    if link.id != id {
        return Err("Vínculo de Viscoland de otra instancia".into());
    }
    validate(&link.release)?;
    Ok(Some(link))
}

async fn latest() -> Result<Release, String> {
    let bytes = fetch_bytes_limited(
        &hardened_http_client(25)?,
        RAW,
        &["raw.githubusercontent.com"],
        1024 * 1024,
    )
    .await?;
    verify(&bytes)
}

// Only the designated Windows account and instance can sign or publish.
fn owner_id() -> Result<keyring::Entry, String> {
    keyring::Entry::new("com.viscosquad.launcher", "viscoland-instance-v1")
        .map_err(|e| e.to_string())
}

fn github_token() -> Result<String, String> {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let mut cmd = Command::new(r"C:\Program Files\Git\cmd\git.exe");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .args(["credential", "fill"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"protocol=https\nhost=github.com\nusername=Posho07208\n\n")
        .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|s| s.strip_prefix("password="))
        .map(str::to_owned)
        .ok_or_else(|| "Inicia sesión en GitHub con Git Credential Manager".into())
}

async fn upload(previous: Option<&Release>, next: &Release) -> Result<(), String> {
    let signed = sign(next)?;
    let token = tokio::task::spawn_blocking(github_token)
        .await
        .map_err(|e| e.to_string())??;
    let client = hardened_http_client(40)?;
    let res = client
        .get(API)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let mut body = json!({"message":format!("Viscoland: revisión {}",next.revision),"branch":"main","content":STANDARD.encode(signed)});
    if res.status().is_success() {
        let data: Value = res.json().await.map_err(|e| e.to_string())?;
        let bytes = STANDARD
            .decode(
                data["content"]
                    .as_str()
                    .ok_or("Falta contenido")?
                    .replace('\n', ""),
            )
            .map_err(|e| e.to_string())?;
        let current = verify(&bytes)?;
        if &current == next {
            return Ok(());
        }
        if previous != Some(&current) {
            return Err("Viscoland ya cambió en GitHub. Publicación cancelada.".into());
        }
        body["sha"] = data["sha"].clone();
    } else if previous.is_some() || res.status().as_u16() != 404 {
        return Err(format!("GitHub: {}", res.status()));
    }
    let result = client
        .put(API)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !result.status().is_success() {
        return Err(format!(
            "No se pudo publicar Viscoland: {}",
            result.status()
        ));
    }
    Ok(())
}

async fn publish(dir: &Path, mut link: Link) -> Result<bool, String> {
    if owner_id()?.get_password().ok().as_deref() != Some(&link.id) {
        return Err("Instancia no autorizada para publicar".into());
    }
    let mods = scan(dir, &link.release.mods).await?;
    if mods == link.release.mods {
        return Ok(false);
    }
    let next = Release {
        pack: "visco-2".into(),
        revision: link.release.revision + 1,
        mods,
    };
    validate(&next)?;
    let changed = next
        .mods
        .iter()
        .filter(|(n, f)| link.release.mods.get(*n) != Some(*f))
        .map(|(n, f)| (n.clone(), f.clone()))
        .collect();
    transfer(&changed, None).await?;
    if scan(dir, &next.mods).await? != next.mods {
        return Err("Los mods cambiaron durante la verificación. Se reintentará.".into());
    }
    upload(Some(&link.release), &next).await?;
    link.release = next;
    link.updated = Utc::now().timestamp_millis();
    link.save(dir).await?;
    Ok(true)
}

fn local_hash(path: &Path) -> Result<Option<String>, String> {
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    check_link(path)?;
    sharing::file_hash(path)
        .map(Some)
        .map_err(|e| e.to_string())
}

async fn apply(dir: &Path, mut link: Link, next: Release, first: bool) -> Result<bool, String> {
    validate(&next)?;
    if next.revision < link.release.revision {
        return Err("Revisión de Viscoland anterior a la instalada".into());
    }
    if !first && next == link.release {
        return Ok(false);
    }
    if !first && next.revision == link.release.revision {
        return Err("Conflicto de revisión de Viscoland".into());
    }
    let folder = dir.join("mods");
    check_link(&folder)?;
    let mut remove = Vec::new();
    let mut incoming = Mods::new();
    let mut expected = Vec::new();
    for (name, old) in &link.release.mods {
        if next.mods.get(name) == Some(old) || link.personal.contains(name) {
            continue;
        }
        for candidate in [name.clone(), format!("{name}.disabled")] {
            let path = folder.join(&candidate);
            if local_hash(&path)?.as_ref() == Some(&old.hash) {
                remove.push(format!("mods/{candidate}"));
                expected.push((path, old.hash.clone()));
            }
        }
    }
    for (name, new) in &next.mods {
        if !first && link.release.mods.get(name) == Some(new) {
            continue;
        }
        let path = folder.join(name);
        if let Some(hash) = local_hash(&path)? {
            if hash == new.hash {
                if !link.release.mods.contains_key(name) {
                    link.personal.insert(name.clone());
                }
                continue;
            }
            if !remove.contains(&format!("mods/{name}")) {
                return Err(format!("Conflicto con mod local: {name}"));
            }
        }
        if first
            && link.release.mods.get(name) == Some(new)
            && local_hash(&folder.join(format!("{name}.disabled")))?.as_ref() == Some(&new.hash)
        {
            continue;
        }
        incoming.insert(name.clone(), new.clone());
    }
    let stage = dir.join(format!(".viscoland-{}", Uuid::new_v4()));
    fs::create_dir(&stage).await.map_err(|e| e.to_string())?;
    let result = async {
        fs::create_dir(stage.join("mods"))
            .await
            .map_err(|e| e.to_string())?;
        transfer(&incoming, Some(&stage.join("mods"))).await?;
        link.personal.retain(|name| next.mods.contains_key(name));
        link.release = next;
        link.updated = Utc::now().timestamp_millis();
        link.save(&stage).await?;
        for (path, hash) in expected {
            if local_hash(&path)? != Some(hash) {
                return Err("Un mod cambió durante la descarga".into());
            }
        }
        let add: Vec<_> = incoming.keys().map(|n| format!("mods/{n}")).collect();
        sharing::commit_files(dir, &stage, &remove, &add, &[STATE]).map_err(|e| e.to_string())?;
        Ok(!remove.is_empty() || !add.is_empty())
    }
    .await;
    let _ = fs::remove_dir_all(stage).await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_base_and_exclusions() {
        let release = base().unwrap();
        assert_eq!(release.mods.len(), 57);
        assert!(personal("Essential_1-5-3_forge_1-20-1.jar"));
        assert!(personal("EnchantingPlus-1.20.1-1.3.0.jar"));
        let mut tampered: Signed =
            serde_json::from_slice(include_bytes!("viscoland-base.json")).unwrap();
        tampered.data.push(' ');
        assert!(verify(&serde_json::to_vec(&tampered).unwrap()).is_err());
        assert!(valid_name("../evil.jar").is_err());
    }

    #[tokio::test]
    #[ignore = "Verifica el catálogo publicado y las descargas reales"]
    async fn live_add_remove_and_conflict() {
        let actual = latest().await.unwrap();
        assert!(actual.revision >= 1);
        let actual = base().unwrap();
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let mods = dir.join("mods");
        std::fs::create_dir_all(&mods).unwrap();
        std::fs::create_dir_all(dir.join("saves")).unwrap();
        std::fs::write(dir.join("saves/world"), "private").unwrap();
        std::fs::write(mods.join("personal.jar"), "keep").unwrap();
        let mut old = actual.clone();
        old.mods.retain(|n, _| n.starts_with("Aquaculture-"));
        assert_eq!(old.mods.len(), 1);
        let link = Link::new("test", false, old.clone());
        assert!(apply(&dir, link, old.clone(), true).await.unwrap());
        let mut next = actual.clone();
        next.revision = 2;
        next.mods.retain(|n, _| n.starts_with("appleskin-"));
        assert_eq!(next.mods.len(), 1);
        let target = mods.join(next.mods.keys().next().unwrap());
        std::fs::write(&target, "local").unwrap();
        assert!(apply(
            &dir,
            read_link(&dir, "test").await.unwrap().unwrap(),
            next.clone(),
            false
        )
        .await
        .is_err());
        assert_eq!(local_hash(&target).unwrap().unwrap(), sha256_hex(b"local"));
        let original = mods.join(old.mods.keys().next().unwrap());
        assert!(original.exists());
        std::fs::remove_file(&target).unwrap();
        assert!(apply(
            &dir,
            read_link(&dir, "test").await.unwrap().unwrap(),
            next.clone(),
            false
        )
        .await
        .unwrap());
        assert!(!original.exists());
        assert_eq!(
            local_hash(&target).unwrap().unwrap(),
            next.mods.values().next().unwrap().hash
        );
        assert!(mods.join("personal.jar").exists());
        assert!(dir.join("saves/world").exists());
        let link = read_link(&dir, "test").await.unwrap().unwrap();
        assert_eq!(link.release, next);
        assert!(apply(&dir, link, old, false).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

pub(super) async fn run(
    dir: &Path,
    inst: &Instance,
    link: Option<Link>,
    action: &str,
) -> Result<bool, String> {
    if inst.version != "1.20.1"
        || inst.loader != ModLoader::Forge
        || inst.loader_version.as_deref() != Some("47.4.28")
    {
        return Err("Viscoland requiere Minecraft 1.20.1 y Forge 47.4.28".into());
    }
    let first = link.is_none();
    let mut link = match link {
        Some(l) => l,
        None if action == "viscoland" => Link::new(&inst.id, false, base()?),
        _ => return Err("Sin seguimiento de Viscoland".into()),
    };
    if action == "toggle" {
        link.auto = !link.auto;
        link.save(dir).await?;
        return Ok(false);
    }
    if action != "sync" && !link.auto {
        return Ok(false);
    }
    if link.owner {
        return publish(dir, link).await;
    }
    apply(dir, link, latest().await?, first).await
}

pub(crate) async fn install(
    app: &AppHandle,
    instances_state: &InstanceState,
    content: &ContentState,
) -> Result<ModpackInstallResult, String> {
    let revision = latest().await?;
    let count = revision.mods.len();
    let inst = instances::create_instance_internal(
        app,
        instances_state,
        CreateInstancePayload {
            name: "Viscoland".into(),
            icon: Some(pick_icon_for_loader(ModLoader::Forge).into()),
            custom_icon_path: None,
            version: "1.20.1".into(),
            loader: ModLoader::Forge,
            loader_version: Some("47.4.28".into()),
            memory_mb: None,
            java_path: None,
            jvm_args: None,
            performance_profile: None,
        },
    )
    .await?;
    let dir = instances::instance_dir(app, &inst.id)?;
    content.active_installs.lock().await.insert(inst.id.clone());
    let _ = app.emit("instances-changed", ());
    emit_modpack_progress(app, &inst.id, "installing", "Viscoland", 5, "", None);
    let result = async {
        apply(
            &dir,
            Link::new(&inst.id, false, revision.clone()),
            revision,
            true,
        )
        .await?;
        downloader::install_instance_internal(
            app,
            &inst.id,
            &inst.version,
            inst.loader.as_str(),
            inst.loader_version.as_deref(),
            None,
        )
        .await?;
        Ok::<_, String>(ModpackInstallResult {
            instance: instances::read_instance_file(&dir).await?,
            files_installed: count,
            message: "Viscoland".into(),
        })
    }
    .await;
    if let Err(e) = &result {
        let _ = fs::remove_dir_all(&dir).await;
        emit_modpack_progress(app, &inst.id, "error", "Viscoland", 0, "", Some(e.clone()));
    }
    content.active_installs.lock().await.remove(&inst.id);
    let _ = app.emit("instances-changed", ());
    result
}
