# Publicación de Orbyn

## Repositorio

Este checkout ya tiene rama `main` y `origin=https://github.com/Karsl-co/launcher.git`.
GitHub CLI no está instalado en el entorno de preparación. Para publicar el nuevo
repositorio sin perder la referencia anterior:

```powershell
gh auth login
git remote rename origin launcher-origin
gh repo create Orbyn --public --source=. --remote=origin --push
```

Alternativa tras crear un repositorio vacío `Orbyn` en GitHub:

```powershell
git remote rename origin launcher-origin
git remote add origin https://github.com/TU_USUARIO/Orbyn.git
git push -u origin main
```

## Firma del auto-updater (una vez)

Genera el par de claves fuera del repositorio, conserva una copia segura y usa
el mismo par para todas las versiones:

```powershell
npx tauri signer generate -w "$HOME/orbyn-updater.key"
gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content "$HOME/orbyn-updater.key" -Raw)
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
gh variable set TAURI_SIGNING_PUBLIC_KEY --body (Get-Content "$HOME/orbyn-updater.key.pub" -Raw)
```

La contraseña del secreto debe coincidir con la elegida al generar las claves
(vacía si no se cifró la clave). El workflow exige una clave pública real y la
inyecta en el ejecutable junto con el endpoint del repositorio donde se ejecuta.
La configuración de desarrollo conserva la clave placeholder anterior; no sirve
para distribuir actualizaciones. Para builds de distribución locales, usa también
una configuración con la clave pública y el endpoint correctos.

Configura `ORBYN_MSA_CLIENT_ID` y `ORBYN_CURSEFORGE_API_KEY` como Secrets del repo
para habilitar las integraciones correspondientes en las compilaciones de CI.

## Versión

Actualiza juntos `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`,
`src-tauri/Cargo.lock` y `src-tauri/tauri.conf.json`. Luego:

```powershell
git tag v1.0.0
git push origin main
git push origin v1.0.0
```

`release.yml` crea un borrador, compila Windows, Linux y ambas arquitecturas de
macOS, sube instaladores firmados para el updater y combina `latest.json`.
Publica el release solo después de que todas las plataformas terminen bien.
La firma del updater no sustituye certificados de Authenticode/notarización Apple.
