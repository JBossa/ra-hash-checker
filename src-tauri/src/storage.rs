//! Ubicación de los datos de la app: modo estándar (carpetas del usuario) o modo portable
//! (carpeta `data/` junto al ejecutable cuando existe `portable.txt`).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// Archivo marcador junto al ejecutable que activa el modo portable.
pub const PORTABLE_MARKER: &str = "portable.txt";
/// Carpeta junto al ejecutable donde se guardan caché, configuración y datos de WebView2 en modo portable.
const PORTABLE_DATA_DIR: &str = "data";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Storage {
    exe_dir: Option<PathBuf>,
    portable_root: Option<PathBuf>,
}

impl Storage {
    /// Detecta el modo a partir de la carpeta del ejecutable actual.
    pub fn detect() -> Storage {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf));
        Storage::from_exe_dir(exe_dir.as_deref())
    }

    /// Construye `Storage` para una carpeta de ejecutable concreta (determinista para pruebas).
    pub fn from_exe_dir(exe_dir: Option<&Path>) -> Storage {
        let exe_dir = exe_dir.map(Path::to_path_buf);
        let portable_root = exe_dir
            .as_deref()
            .filter(|dir| dir.join(PORTABLE_MARKER).is_file())
            .map(|dir| dir.join(PORTABLE_DATA_DIR));
        Storage { exe_dir, portable_root }
    }

    pub fn is_portable(&self) -> bool {
        self.portable_root.is_some()
    }

    /// Carpeta del ejecutable cuando está activo el modo portable (base para herramientas portables).
    pub fn portable_exe_dir(&self) -> Option<&Path> {
        self.is_portable().then_some(self.exe_dir.as_deref()).flatten()
    }

    /// Directorio de datos del WebView en modo portable (`<exe_dir>/data/webview2`).
    /// En modo estándar devuelve `None` para que Tauri use la ruta habitual del sistema.
    pub fn webview_dir(&self) -> Option<PathBuf> {
        self.portable_root.as_ref().map(|d| d.join("webview2"))
    }

    pub fn cache_dir(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let dir = match &self.portable_root {
            Some(root) => root.join("cache"),
            None => app.path().app_data_dir().map_err(|e| e.to_string())?.join("cache"),
        };
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir)
    }

    pub fn tools_file(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let dir = match &self.portable_root {
            Some(root) => root.clone(),
            None => app.path().app_config_dir().map_err(|e| e.to_string())?,
        };
        Ok(dir.join("tools.json"))
    }

    /// Carpeta de las imágenes temporales de las herramientas externas.
    pub fn tools_tmp(&self, app: &AppHandle) -> Result<PathBuf, String> {
        let dir = match &self.portable_root {
            Some(root) => root.clone(),
            None => app.path().app_cache_dir().map_err(|e| e.to_string())?,
        };
        Ok(dir.join("tmp"))
    }

    #[cfg(test)]
    fn resolve_with(&self, data: &Path, config: &Path, cache: &Path) -> (PathBuf, PathBuf, PathBuf) {
        match &self.portable_root {
            Some(root) => (root.join("cache"), root.join("tools.json"), root.join("tmp")),
            None => (data.join("cache"), config.join("tools.json"), cache.join("tmp")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_marker_uses_standard_paths() {
        let exe = tempfile::tempdir().unwrap();
        let s = Storage::from_exe_dir(Some(exe.path()));
        assert!(!s.is_portable());
        assert_eq!(s.portable_exe_dir(), None);
        assert_eq!(s.webview_dir(), None);
        let (cache, tools, tmp) = s.resolve_with(Path::new("/data"), Path::new("/cfg"), Path::new("/cache"));
        assert_eq!(cache, Path::new("/data").join("cache"));
        assert_eq!(tools, Path::new("/cfg").join("tools.json"));
        assert_eq!(tmp, Path::new("/cache").join("tmp"));
    }

    #[test]
    fn with_portable_txt_keeps_everything_in_data_next_to_exe() {
        let exe = tempfile::tempdir().unwrap();
        std::fs::write(exe.path().join(PORTABLE_MARKER), b"").unwrap();
        let s = Storage::from_exe_dir(Some(exe.path()));
        let root = exe.path().join("data");
        assert!(s.is_portable());
        assert_eq!(s.portable_exe_dir(), Some(exe.path()));
        assert_eq!(s.webview_dir(), Some(root.join("webview2")));
        let (cache, tools, tmp) = s.resolve_with(Path::new("/data"), Path::new("/cfg"), Path::new("/cache"));
        assert_eq!(cache, root.join("cache"));
        assert_eq!(tools, root.join("tools.json"));
        assert_eq!(tmp, root.join("tmp"));
    }

    #[test]
    fn a_directory_named_portable_txt_does_not_enable_portable_mode() {
        let exe = tempfile::tempdir().unwrap();
        std::fs::create_dir(exe.path().join(PORTABLE_MARKER)).unwrap();
        let s = Storage::from_exe_dir(Some(exe.path()));
        assert!(!s.is_portable());
        assert_eq!(s.webview_dir(), None);
    }

    #[test]
    fn missing_exe_dir_falls_back_to_standard_mode() {
        let s = Storage::from_exe_dir(None);
        assert!(!s.is_portable());
        assert_eq!(s.portable_exe_dir(), None);
        assert_eq!(s.webview_dir(), None);
    }
}
