# Androider · Android AI 测试工作台

Androider 是面向 Windows x64 的桌面测试工作台，基于 Electron、React、TypeScript 与 Midscene Android SDK。安装程序内置 Node、Python、ADB 与 Kea2 运行环境；MuMu 模拟器、被测 APK、模型服务和可选 PostgreSQL 由使用者自行准备。

仓库地址：https://github.com/szmingoo/Androider

## 功能总览

| 模块 | 主要能力 |
| --- | --- |
| 项目设置 | 统一管理模型、模拟器、数据库、MinIO、MobSF、Figma 和扫描服务连接。模型支持 LM Studio、GPT、DeepSeek、通义千问、智谱、豆包和自定义 OpenAI 兼容地址，API Key 加密保存。 |
| 模拟器配置 | 自动发现本机 MuMu 实例，支持多开、启动/关闭、手工 ADB 连接、并发数 1–16、实例截图和运行日志。 |
| 测试用例 | 导入 TXT / Markdown / DOCX / 文字 PDF 生成用例；手工新增、编辑、搜索、批量选择；单条、选中和全部执行；实时进度与 Midscene HTML 报告。 |
| 录制回放 | 通过 MinIO 保存 YAML 脚本；可视化点击、长按、拖动、滚动和文字输入录制；脚本回放、编辑、更名与上传重试。 |
| 探索测试 | 用 Kea2 探索指定应用，支持可选自动登录和探索结果查看。 |
| 稳定性测试 | Kea2 / Fastbot 探索与录制脚本回放；可选自动登录、应用内约束规则、崩溃 / ANR / 退出证据、CPU / PSS / RSS 采样与离线 HTML 报告。 |
| 页面对比 | 读取 Figma 画板与设备截图、控件树；按比例对齐后计算差异率和 SSIM，输出按严重程度分类的问题清单与离线报告。 |
| 安全扫描 | 调用本机或外部 MobSF 服务分析已安装 APK；扫描历史、HTML / PDF / JSON 报告与风险筛选。 |
| 代码扫描 | 代码审查、代码安全检查、代码性能检查；异步任务执行，报告支持 Markdown 美化与代码块展示，并可导出 Word。 |
| 性能监控 | 独立采集指定应用的 CPU、内存占用率、PSS、RSS、USS 与波动曲线，按应用进程变化自动重建基线。 |
| 版本差异 | 比较两版 APK 的 DEX 方法、Smali、原生库与包内文件；支持签名/版本过滤和离线 HTML 报告。 |
| 安装升级 | 从本地选择 APK，在多台 MuMu 实例分别预检已装版本，安装后读回目标包名和版本。支持在页面查看和下载 HTML 报告。 |
| 卸载应用 | 批量卸载指定包，逐台检查 Android 用户下的包记录和应用数据目录，支持在页面查看和下载 HTML 报告。 |
| 弱网测试 | 选择 MuMu 实例、应用、自动化用例和弱网环境。报告记录用例结果、各实例的限流和网络恢复状态，可下载 HTML。 |
| 数据与报告 | 本地文件模式或 PostgreSQL 15+ 工作空间；每条用例与批量运行保留最近报告，旧附件自动清理。 |

## 安装包下载

所有安装包与测试资源都放在仓库的 `release/` 目录。由于安装包体积较大，文件通过 **Git LFS** 存储；直接网页下载或在克隆后执行 `git lfs pull` 均可获得真实文件。

- 仓库：`https://github.com/szmingoo/Androider`
- Windows x64 安装包：`release/Androider-1.0.54-Setup-x64.exe`
- 网页路径：`https://github.com/szmingoo/Androider/blob/main/release/Androider-1.0.54-Setup-x64.exe`
- TestLab 测试 APK：`release/Androider-TestLab-1.0.1.apk`、`1.0.2.apk`、`1.0.3.apk`
- 数据库初始化副本：`release/数据库初始化.sql`

命令行获取：

```powershell
git lfs install
git clone https://github.com/szmingoo/Androider.git
cd Androider
git lfs pull
```

安装步骤：

1. 先启动 Windows 10/11 x64 上的 MuMu 模拟器，并登录测试账号。
2. 双击 `release/Androider-1.0.54-Setup-x64.exe` 完成安装，从开始菜单打开 Androider。
3. 在“项目设置 → 模拟器配置”勾选已启动实例；在“模型配置”填写模型地址和名称。
4. 按需配置数据库、MobSF、MinIO 与 Figma，然后进入测试用例或其他测试模块。

## 一键部署本机 Docker 服务

安装 Docker Desktop 后，双击仓库根目录的 `deploy-docker.cmd`，或在 PowerShell 中运行以下命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy-docker.ps1
```

脚本启动 Docker Desktop 的 Linux 引擎，部署缺少的容器，沿用已有的同项目容器、凭据和数据卷。首次运行会下载 PostgreSQL、MobSF 和 MinIO 镜像，并构建扫描服务和 TestLab API。新建容器的端口绑定在宿主机的 `127.0.0.1`。重复运行可启动已停止的容器。加上 `-CheckOnly` 可检查现有服务。

| 服务 | Androider 连接信息 | 凭据 |
| --- | --- | --- |
| PostgreSQL 16 | `127.0.0.1:15432`，数据库和用户名为 `appauto`，本机 SSL 关闭 | `APPAUTO_DB_PASSWORD` |
| MobSF 4.6.4 | `http://127.0.0.1:18000` | `APPAUTO_MOBSF_API_KEY`，网页初始账号和密码均为 `mobsf` |
| MinIO | `http://127.0.0.1:19092`，Access Key 和桶为 `appauto`，前缀为 `regression` | `APPAUTO_MINIO_SECRET` |
| 扫描服务 | `http://127.0.0.1:8090` | `SCAN_SERVICE_TOKEN` |
| TestLab API | `http://127.0.0.1:8765`，初始用户名为 `test` | `TESTLAB_INITIAL_PASSWORD`，默认 `123456` |

凭据存放在本地的 `.workbuddy/docker-local/credentials.json`，已被 Git 忽略。首次使用 MinIO 存储录制脚本时，Androider 会创建所配置的桶。已有 TestLab 数据库保留用户后来设置的密码。扫描服务中的代码审查还需要在 Androider 配置可访问的文本模型。

TestLab API 启动后，在 Androider 刷新已安装测试 APK 的本机 MuMu 实例。工作台会为该实例配置 ADB 反向端口转发，TestLab 登录页的服务地址填 `http://127.0.0.1:8765`。

## 快速开始

1. 在“测试用例”导入需求并生成用例，或手工添加用例。
2. 每行“执行”会弹出目标选择框，选择实例和已安装应用；“运行全部”按已勾选实例和保存的包名批量执行。
3. 点击“查看进度”查看当前动作、阶段和实时日志；执行完成后在“查看报告”打开 Midscene 原生 HTML 报告。
4. 在“探索测试”或“稳定性测试”选择 Kea2 探索、实例、包名和时长。需要在探索前自动登录时，同时填写账号和密码。两项留空即可直接探索。
5. 需要静态安全分析时，在“MobSF 连接配置”部署或填写服务，再到“安全扫描”选择应用开始扫描。
6. 需要源码级检查时，进入“代码审查 / 安全检查 / 性能检查”，任务会在本机扫描服务中异步执行并生成报告。

## 安装、卸载和弱网报告

### 安装升级

选择目标 MuMu 实例和本地 APK。预检逐台显示已装版本与目标版本，并标出首次安装、覆盖升级、同版本覆盖或降级。降级目标会跳过。

点击“安装升级”后，Androider 用 ADB 安装，并按目标包名读回 Android 的实际版本。报告显示每台实例的安装前版本、目标版本、安装后版本和结果，无法确认结果时显示“待核实”。可以在页面点击“下载报告”保存 HTML。

### 卸载应用

在左侧“卸载应用”选择实例和应用，确认后执行卸载。报告逐台显示 ADB 执行结果、各 Android 用户下的安装状态和包记录，以及卸载前后的应用私有、设备加密和共享存储专属目录状态。路径权限不足或不可访问时显示“无法核实”。可以在页面下载 HTML 报告。

### 弱网测试

在 MuMu 的实例设置中启用 Root 并重启实例。在“弱网测试”选择实例、应用和已有自动化用例，再选择弱网环境并启动。

| 弱网环境 | 下载 | 上传 | 双向随机丢包 |
| --- | ---: | ---: | ---: |
| 带宽受限 | 2048 kbps | 512 kbps | 0% |
| 限速与丢包 | 1024 kbps | 256 kbps | 3% |
| 极弱网络 | 256 kbps | 128 kbps | 8% |

Androider 对实例默认网卡的 IPv4 和 IPv6 流量应用配置。可点击“停止并恢复网络”提前结束。报告列出限流是否生效、网络恢复是否已核实和每条用例的结果，并支持下载 HTML。

## 运行数据

- 安装版数据目录：`%APPDATA%\Androider`
- 便携版数据目录：EXE 同目录的 `Androider-data`，不可写时回退到 `%APPDATA%\Androider`
- 模型配置：`settings.json`；数据库配置：`database.json`；MobSF 配置：`security/config.json`；Figma 配置：`figma.json`
- 稳定性记录：`stability/`；性能曲线：`performance/`；安全扫描：`security/scans/`
- API Key、数据库密码使用 Windows 凭据加密；旧凭据无法解密时会提示重新填写并保留备份。

## 源码构建

```powershell
npm install
node node_modules/electron/install.js
npm run prepare:adb
npm run prepare:kea2
npm run build
npm start
```

测试：

```powershell
npm run typecheck
npm test
npm run test:ui
npm run test:stability
npm run test:stability:recovery
```

生成安装包：

```powershell
npm run pack
```

产物为 `release/Androider-<版本号>-Setup-x64.exe`。

## 说明

- Kea2 / Fastbot 派生模块保留原许可，限定内部使用；本仓库的 MIT 声明不替代第三方依赖许可。
- MobSF 作为外部服务通过 API 集成，安装包不内嵌其服务端或镜像。
- 扫描报告和下载 Word 中的代码块会以等宽字体、底纹和保留缩进的方式展示。
