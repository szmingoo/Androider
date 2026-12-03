# 计划测试台 APK

用于 Androider / Midscene 自动化测试的原生 Android 应用。1.0.3 通过 FastAPI 执行登录、计划、日记和退出，服务使用 SQLite 保存数据。

- 新版安装包 `../release/Androider-TestLab-1.0.3.apk`，与 1.0.2 使用相同包名和签名，可覆盖安装。
- 应用名称：计划测试台
- 包名：`com.androider.testlab`
- 启动 Activity：`com.androider.testlab/.MainActivity`
- 初始账号：`test`
- 初始密码：`123456`
- 最低 Android：6.0（API 23），已在 MuMu Android 15 上实测。

## Docker 部署 FastAPI

在仓库根目录用 Docker Compose 构建并启动 FastAPI。服务只绑定本机回环地址，SQLite 数据保存在独立 Docker volume 中：

```powershell
docker compose -f docker-compose.testlab.yml up -d --build
docker compose -f docker-compose.testlab.yml ps
```

本机服务为 `http://127.0.0.1:8765`，接口说明位于 `/docs`，健康检查位于 `/health`。首次启动的测试账号是 `test`，初始密码为 `123456`。如需自定义初始密码，可在启动前设置 `TESTLAB_INITIAL_PASSWORD`；首次建库后，密码和数据均保存在 Docker volume `androider-testlab-data` 中。

使用测试 APK 时保持 `androider-testlab` 容器运行。停止服务的命令如下，SQLite 数据继续保存在 Docker volume 中。

Compose 将服务设为 `restart: unless-stopped`。电脑重启后，Docker Desktop 引擎启动时会自动恢复此前运行的 TestLab、MobSF 和 PostgreSQL 容器；如果希望 Docker Desktop 随 Windows 登录自动打开，请在 Docker Desktop 的 **Settings → General** 启用 **Start Docker Desktop when you sign in to your computer**。手动执行 `docker compose stop` 的服务不会自动恢复，需用下方命令重新启动。

```powershell
docker compose -f docker-compose.testlab.yml stop
```

重新启动：

```powershell
docker compose -f docker-compose.testlab.yml up -d
```

在另一个终端中为要测试的 MuMu 实例建立端口转发。把示例里的设备 ID 换成 `adb devices -l` 列出的对应实例。

```powershell
tools/platform-tools/adb.exe -s 127.0.0.1:16384 reverse tcp:8765 tcp:8765
tools/platform-tools/adb.exe -s 127.0.0.1:16384 install -r release/Androider-TestLab-1.0.3.apk
```

在 APK 登录页使用默认地址和测试账号即可。默认服务地址使用 HTTP；若使用远程 FastAPI 服务，点「服务地址」填写它的 HTTPS 地址。网络版升级后需要重新登录，旧版离线数据仍留在原设备的数据库中，新版列表显示服务端数据。

## 功能

登录后，底部有“计划”“日记”和“我的”。

“计划”支持新建、编辑和删除，字段为标题、内容和日期。标题必填，最多 50 个字符。内容选填，最多 500 个字符。日期可选过去或未来。计划保存在服务端 SQLite 中，重新启动应用后仍保留。删除和放弃未保存修改都需要确认。

“日记”支持新建、编辑和删除。正文必填，最多 10,000 个字符，完整正文保存在服务端。列表按新到旧显示每篇的前 30 个字符。

“我的”显示账号和计划数量，支持修改头像、修改密码、退出登录。头像可选择五种内置头像，也可以通过 Android 文件选择器选择相册图片。图片会复制到应用内部存储，删除原图不会影响已保存头像。

修改密码需要正确的原密码；新密码长度为 6–20 个字符，不能全为空格，不能与原密码相同，两次输入必须一致。修改成功后需要重新登录，旧密码立即失效。

“我的”中的“恢复初始测试数据”会在确认后清空当前服务器上此测试账号的计划和日记，恢复服务配置的初始密码和本机默认头像，并注销该账号的所有会话。

本应用是自动化测试目标，使用开发签名并保留调试能力。

## 接入之前的 EXE

1. 在 MuMu 中安装 APK。需要多机型测试时，在每个目标实例中分别安装。
2. 在 EXE 的“模拟器配置”中勾选实例，将“应用包名”填写为 `com.androider.testlab`，保存执行设置。
3. 在“测试用例 → AI 生成用例”导入本目录的 `需求文档.md`。
4. 选择已适配 Midscene 的视觉模型，再单条执行或运行全部。

使用同一个后端和账号的 MuMu 实例共享计划和日记，各实例的头像保存在本机。桌面 EXE 的用例和执行结果仍按其数据库配置保存。

## 重新构建

构建只使用 Google Android SDK 官方的 AAPT2、D8、zipalign、apksigner，以及本机 Java 编译器，不需要 Android Studio 或 Gradle。

在仓库根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File test-apk/prepare-tools.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File test-apk/build.ps1
```

当前电脑复用已有的 `D:\software\DataGrip 2026.3\jbr`。其他电脑可以指定带有 `java`、`javac`、`keytool` 的 JDK 17+：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File test-apk/build.ps1 -JdkPath 'C:\path\to\jdk'
```

SDK 缓存在 `../tools/android-build` 中，下载脚本会检查 Google 仓库公布的校验值；脚本不更改系统环境变量。开发签名密钥为本目录首次构建时创建的 `debug.keystore`，之后保留它以便覆盖安装。密钥与构建缓存已从 Git 中排除。

## 安装与回归

```powershell
tools/platform-tools/adb.exe -s 127.0.0.1:16384 shell am start -n com.androider.testlab/.MainActivity
python test-apk/smoke_test.py
```

回归脚本操作真实 MuMu，覆盖登录、计划增删改、持久化、内置头像、密码校验、退出登录和数据重置。运行前请启动使用独立测试数据库的服务并配置端口转发。脚本应在初始账号和空数据库上运行，结束时会恢复初始状态。截图和结果保存到 `test-apk/test-results`。

头像相册路径另有 `gallery_test.py` 实机检查。完整需求说明见 `需求文档.md`，可直接用于生成测试用例。
