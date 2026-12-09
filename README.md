# Androider · Android AI 测试工作台

Androider 是面向 Windows x64 的桌面测试工作台，基于 Electron、React、TypeScript 与 Midscene Android SDK。安装程序内置 Node、Python、ADB 与 Kea2 运行环境；MuMu 模拟器、被测 APK、模型服务和可选 PostgreSQL 由使用者自行准备。

仓库地址：https://github.com/szmingoo/Androider

## 功能总览

| 模块 | 主要能力 |
| --- | --- |
| 项目设置 | 统一管理模型、模拟器、数据库、MobSF、Figma 连接。模型支持 OpenAI 兼容服务，包括 LM Studio、GPT、DeepSeek、通义千问、智谱、豆包和自定义地址；API Key 加密保存。 |
| 模拟器配置 | 自动发现本机 MuMu 实例，支持多开、启动/关闭、手工 ADB 连接、并发数 1–16、实例截图和运行日志。 |
| 测试用例 | 导入 TXT / Markdown / DOCX / 文字 PDF 生成用例；手工新增、编辑、搜索、批量选择；单条、选中和全部执行；实时进度与 Midscene HTML 报告。 |
| 录制回放 | 通过 MinIO 保存 YAML 脚本；可视化点击、长按、拖动、滚动和文字输入录制；脚本回放、编辑、更名与上传重试。 |
| 稳定性测试 | Kea2 / Fastbot 探索与录制脚本回放；自动登录、必填凭据不交给随机事件；应用内约束规则、崩溃 / ANR / 退出证据、CPU / PSS / RSS 采样与离线 HTML 报告。 |
| 页面对比 | 读取 Figma 画板与设备截图、控件树；按比例对齐后计算差异率和 SSIM，输出按严重程度分类的问题清单与离线报告。 |
| 安全扫描 | 调用本机或外部 MobSF 服务分析已安装 APK；扫描历史、HTML / PDF / JSON 报告与风险筛选。 |
| 代码扫描 | 代码审查、代码安全检查、代码性能检查；异步任务执行，报告支持 Markdown 美化与代码块展示，并可导出 Word。 |
| 性能监控 | 独立采集指定应用的 CPU、内存占用率、PSS、RSS、USS 与波动曲线，按应用进程变化自动重建基线。 |
| 版本差异 | 比较两版 APK 的 DEX 方法、Smali、原生库与包内文件；支持签名/版本过滤和离线 HTML 报告。 |
| 安装升级 | 多台 MuMu 实例批量安装、覆盖升级和卸载；按包名合并结果，覆盖升级保留应用数据。 |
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

## 快速开始

1. 在“测试用例”导入需求并生成用例，或手工添加用例。
2. 每行“执行”会弹出目标选择框，选择实例和已安装应用；“运行全部”按已勾选实例和保存的包名批量执行。
3. 点击“查看进度”查看当前动作、阶段和实时日志；执行完成后在“查看报告”打开 Midscene 原生 HTML 报告。
4. 需要探索稳定性时，进入“稳定性测试”，选择实例、包名、时长和规则，填写自动登录账号密码后开始。
5. 需要静态安全分析时，在“MobSF 连接配置”部署或填写服务，再到“安全扫描”选择应用开始扫描。
6. 需要源码级检查时，进入“代码审查 / 安全检查 / 性能检查”，任务会在本机扫描服务中异步执行并生成报告。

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
