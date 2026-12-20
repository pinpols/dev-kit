# DevKit 分发、包管理器与可选商业代码签名说明

每次推送 `v*` 标签（例如 `git tag v0.1.0 && git push origin v0.1.0`）时，[`.github/workflows/release.yml`](../.github/workflows/release.yml) 会自动产出：

- 三平台单文件二进制：`devctl-macos-arm64`、`devctl-linux-x64`、`devctl-windows-x64.exe`
- 对应的 `.sha256` 校验文件与 GitHub SLSA Build Provenance 溯源证明
- 自动填充对应版本与真实 SHA-256 的 **Homebrew Formula（`devkit.rb`）** 与 **Scoop Manifest（`devkit.json`）**

## 1. Homebrew（macOS arm64 / Linux x64）

可将 Release 附件中的 `devkit.rb` 放入自定义 Tap 仓库（例如 `pinpols/homebrew-tap` 的 `Formula/devkit.rb`），随后用户即可直接安装（macOS 下不会触发 Gatekeeper 隔离弹窗）：

```sh
brew install pinpols/tap/devkit
```

## 2. Scoop（Windows x64）

可将 Release 附件中的 `devkit.json` 放入 Scoop Bucket 或直接按 URL 安装：

```powershell
scoop install https://github.com/pinpols/dev-kit/releases/latest/download/devkit.json
```

## 3. 启用可选商业代码签名与公证

`release.yml` 已预埋条件式签名步骤；未配置 Secrets 时自动跳过并维持 `.sha256` + SLSA 校验。未来获取商业证书后，只需在 GitHub 仓库 **Settings → Secrets and variables → Actions** 中配置以下 Secrets，无需改动代码即可在下次发版自动生效：

| 平台 | Secret 名称 | 说明 |
|---|---|---|
| macOS 签名 | `APPLE_CERT_P12` | Base64 编码的 Developer ID Application `.p12` 证书 |
| macOS 签名 | `APPLE_CERT_PASSWORD` | `.p12` 导入密码 |
| macOS 签名 | `APPLE_SIGN_IDENTITY` | 签名身份名称（如 `Developer ID Application: ...`） |
| macOS 公证（可选） | `APPLE_ID` / `APPLE_TEAM_ID` / `APPLE_APP_PASSWORD` | Apple ID、Team ID 与 App-Specific Password |
| Windows 签名 | `WINDOWS_SIGN_CERT_PFX` | Base64 编码的 Authenticode `.pfx` 证书 |
| Windows 签名 | `WINDOWS_SIGN_CERT_PASSWORD` | `.pfx` 密码 |
