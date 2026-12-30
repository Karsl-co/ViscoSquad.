use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountKind {
    Offline,
    Microsoft,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub username: String,
    pub kind: AccountKind,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountsStore {
    pub active_account_id: Option<String>,
    pub accounts: Vec<Account>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodeResponse {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
    pub message: String,
}

/// Almacenado exclusivamente en el llavero cifrado del sistema (`keyring`).
/// Nunca se expone al frontend ni se serializa en archivos JSON en disco.
#[derive(Clone, Serialize, Deserialize)]
pub struct MicrosoftTokens {
    pub ms_access_token: String,
    pub ms_refresh_token: String,
    pub mc_access_token: String,
    pub expires_at: i64,
    pub client_id: String,
    #[serde(default)]
    pub auth_flow: String,
}

impl std::fmt::Debug for MicrosoftTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MicrosoftTokens")
            .field("ms_access_token", &"[REDACTED]")
            .field("ms_refresh_token", &"[REDACTED]")
            .field("mc_access_token", &"[REDACTED]")
            .field("expires_at", &self.expires_at)
            .field("auth_flow", &self.auth_flow)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ModLoader {
    Vanilla,
    Fabric,
    Forge,
    NeoForge,
    Quilt,
}

impl ModLoader {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModLoader::Vanilla => "Vanilla",
            ModLoader::Fabric => "Fabric",
            ModLoader::Forge => "Forge",
            ModLoader::NeoForge => "NeoForge",
            ModLoader::Quilt => "Quilt",
        }
    }

    pub fn modrinth_slug(&self) -> Option<&'static str> {
        match self {
            ModLoader::Vanilla => None,
            ModLoader::Fabric => Some("fabric"),
            ModLoader::Forge => Some("forge"),
            ModLoader::NeoForge => Some("neoforge"),
            ModLoader::Quilt => Some("quilt"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PerformanceProfile {
    Light,
    Competitive,
    Ultra,
}

impl PerformanceProfile {
    pub fn label(&self) -> &'static str {
        match self {
            PerformanceProfile::Light => "Modo Ligero",
            PerformanceProfile::Competitive => "Competitivo FPS",
            PerformanceProfile::Ultra => "Ultra / Shaders y Modpacks",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Instance {
    pub id: String,
    pub name: String,
    pub icon: String,
    #[serde(default)]
    pub icon_data_url: Option<String>,
    #[serde(default)]
    pub cover_path: Option<String>,
    #[serde(default)]
    pub cover_media_type: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub gallery_urls: Vec<String>,
    #[serde(default)]
    pub gallery_cover_path: Option<String>,
    #[serde(default)]
    pub cover_revision: u64,
    pub version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    pub created_at: i64,
    pub last_played: Option<i64>,
    pub memory_mb: Option<u32>,
    pub java_path: Option<String>,
    #[serde(default)]
    pub jvm_args: Option<String>,
    #[serde(default)]
    pub performance_profile: Option<PerformanceProfile>,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeBackgroundItem {
    pub id: String,
    pub name: String,
    pub file_name: String,
    pub file_path: String,
    pub media_type: String,
    pub size_bytes: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInstancePayload {
    pub name: String,
    pub icon: Option<String>,
    #[serde(default)]
    pub custom_icon_path: Option<String>,
    pub version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    pub memory_mb: Option<u32>,
    pub java_path: Option<String>,
    #[serde(default)]
    pub jvm_args: Option<String>,
    #[serde(default)]
    pub performance_profile: Option<PerformanceProfile>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstancePayload {
    pub id: String,
    pub name: Option<String>,
    pub icon: Option<String>,
    pub version: Option<String>,
    pub loader: Option<ModLoader>,
    pub loader_version: Option<String>,
    pub memory_mb: Option<u32>,
    #[serde(default)]
    pub clear_memory_mb: Option<bool>,
    pub java_path: Option<String>,
    #[serde(default)]
    pub clear_java_path: Option<bool>,
    #[serde(default)]
    pub jvm_args: Option<String>,
    #[serde(default)]
    pub clear_jvm_args: Option<bool>,
    #[serde(default)]
    pub performance_profile: Option<PerformanceProfile>,
    #[serde(default)]
    pub clear_performance_profile: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressEvent {
    pub instance_id: String,
    pub status: String,
    pub phase: String,
    pub percent: u8,
    pub current_file: String,
    pub error: Option<String>,
}
